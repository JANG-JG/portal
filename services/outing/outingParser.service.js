/**
 * 🧠 나들이·맛집 링크/텍스트 AI 자동 정리 + 카카오 로컬 좌표 매칭 + HP17 오프라인 무중단 폴백
 * - SSRF 방어: 사설/루프백/링크로컬 IP 차단, http/https 제한, 리다이렉트 매 홉 재검증
 * - HP17 로컬 LLM(OLLAMA_HOST) 오프라인 시 OpenGraph + 카카오 로컬 API + 규칙 기반 태그로 즉시 폴백
 */
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');
const { safeHttpAgent, safeHttpsAgent } = require('../search/webBotFetcher.service');
const {
    OLLAMA_HOST,
    getBalancedModel,
    getChatModel,
    ensureModelSlot,
    isOllamaCircuitOpen,
    isOllamaFallbackForced
} = require('../aiModelRouter.service');
const { writeOutingLog } = require('./outingDb.service');

const VALID_CATEGORIES = ['맛집', '카페', '나들이', '키즈', '숙소', '여행'];
const VALID_INDOOR = ['indoor', 'outdoor', 'both'];
const VALID_TAGS = ['주차 편함', '키즈존', '아기의자', '유모차 가능', '예약 추천', '당일치기', '근교 드라이브', '반나절 코스'];

const KAKAO_KEYWORD_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';
const MAX_FETCH_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

function isPrivateIp(ip) {
    if (!ip) return true;
    let addr = String(ip).trim().toLowerCase();
    if (addr.startsWith('::ffff:')) {
        addr = addr.slice(7);
    }
    if (net.isIPv4(addr)) {
        const parts = addr.split('.').map(Number);
        if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return true;
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // Multicast/Reserved
        return false;
    }
    if (net.isIPv6(addr)) {
        if (addr === '::' || addr === '::1') return true;
        if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) {
            return true;
        }
        return false;
    }
    return true;
}

async function assertSafeExternalUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch (_) {
        throw new Error('올바른 URL 형식이 아닙니다.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('http 또는 https 주소만 지원합니다.');
    }
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
        throw new Error('허용되지 않은 포트입니다 (80, 443만 허용).');
    }
    const host = (parsed.hostname || '').toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
        throw new Error('내부 네트워크 주소는 조회할 수 없습니다.');
    }
    if (net.isIP(host)) {
        if (isPrivateIp(host)) throw new Error('사설 IP 주소는 조회할 수 없습니다.');
        return parsed.href;
    }
    const resolved = await dns.lookup(host, { all: true });
    if (!resolved || resolved.length === 0) {
        throw new Error('도메인을 찾을 수 없습니다.');
    }
    for (const rec of resolved) {
        if (isPrivateIp(rec.address)) {
            throw new Error('내부 네트워크로 연결되는 주소는 차단됩니다.');
        }
    }
    return parsed.href;
}

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

function extractMetaFromHtml(html) {
    const getMeta = (prop) => {
        const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i');
        const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i');
        const m = html.match(re1) || html.match(re2);
        return m ? decodeHtmlEntities(m[1]) : '';
    };
    const titleMatch = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
    const ogTitle = getMeta('og:title');
    const title = ogTitle || (titleMatch ? decodeHtmlEntities(titleMatch[1]) : '');
    const description = getMeta('og:description') || getMeta('description');
    return { title: title.slice(0, 150), description: description.slice(0, 350) };
}

async function fetchSafeWebMeta(rawUrl) {
    let currentUrl = await assertSafeExternalUrl(rawUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await axios.get(currentUrl, {
            maxRedirects: 0,
            timeout: 6000,
            responseType: 'text',
            maxContentLength: MAX_FETCH_BYTES,
            httpAgent: safeHttpAgent,
            httpsAgent: safeHttpsAgent,
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; JGPortalOutingBot/1.0)',
                'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
                'Accept-Language': 'ko-KR,ko;q=0.9'
            },
            validateStatus: () => true
        });
        if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
            const nextUrl = new URL(res.headers.location, currentUrl).href;
            currentUrl = await assertSafeExternalUrl(nextUrl);
            continue;
        }
        if (res.status < 200 || res.status >= 300) {
            return { url: currentUrl, title: '', description: '' };
        }
        const html = (typeof res.data === 'string' ? res.data : '').slice(0, MAX_FETCH_BYTES);
        const meta = extractMetaFromHtml(html);
        return { url: currentUrl, ...meta };
    }
    return { url: currentUrl, title: '', description: '' };
}

async function searchKakaoPlace(query) {
    const kakaoKey = (process.env.KAKAO_REST_API_KEY || '').trim();
    const q = String(query || '').trim();
    if (!kakaoKey || !q || q.length < 2) return null;

    try {
        const url = `${KAKAO_KEYWORD_URL}?query=${encodeURIComponent(q.slice(0, 60))}&size=3`;
        const res = await fetch(url, {
            headers: { Authorization: `KakaoAK ${kakaoKey}` },
            signal: AbortSignal.timeout(4500)
        });
        if (!res.ok) return null;
        const data = await res.json();
        const doc = data && Array.isArray(data.documents) && data.documents[0];
        if (!doc) return null;

        const address = doc.road_address_name || doc.address_name || '';
        const regionParts = address.split(/\s+/).filter(Boolean);
        const region = regionParts.slice(0, 2).join(' ');
        const lat = parseFloat(doc.y);
        const lng = parseFloat(doc.x);

        return {
            name: doc.place_name || q,
            address,
            region,
            lat: Number.isFinite(lat) ? lat : null,
            lng: Number.isFinite(lng) ? lng : null,
            categoryRaw: doc.category_name || ''
        };
    } catch (err) {
        writeOutingLog('kakao_lookup', 'warn', 'system', `카카오 로컬 조회 실패: ${err.message}`);
        return null;
    }
}

async function searchKakaoRegionCandidates(region, { includeStay = false } = {}) {
    const kakaoKey = (process.env.KAKAO_REST_API_KEY || '').trim();
    const cleanRegion = String(region || '').trim().slice(0, 40);
    if (!kakaoKey || cleanRegion.length < 2) return [];

    const specs = [
        { query: `${cleanRegion} 관광명소`, code: 'AT4', category: '나들이', size: 6 },
        { query: `${cleanRegion} 맛집`, code: 'FD6', category: '맛집', size: 5 },
        { query: `${cleanRegion} 카페`, code: 'CE7', category: '카페', size: 4 }
    ];
    if (includeStay) {
        specs.push({ query: `${cleanRegion} 숙소`, code: 'AD5', category: '숙소', size: 3 });
    }

    const fetchOne = async (spec) => {
        try {
            const qs = new URLSearchParams({
                query: spec.query,
                category_group_code: spec.code,
                size: String(spec.size)
            });
            const res = await fetch(`${KAKAO_KEYWORD_URL}?${qs.toString()}`, {
                headers: { Authorization: `KakaoAK ${kakaoKey}` },
                signal: AbortSignal.timeout(4500)
            });
            if (!res.ok) return [];
            const data = await res.json();
            return (Array.isArray(data?.documents) ? data.documents : []).map((doc) => {
                const rawCat = String(doc.category_name || '');
                const subCat = rawCat.split('>').pop()?.trim() || spec.category;
                const addr = doc.road_address_name || doc.address_name || '';
                const phone = String(doc.phone || '').trim();
                let cat = spec.category;
                if (cat === '맛집' && /제과|베이커리|카페|디저트|커피|도넛|떡/i.test(rawCat)) {
                    cat = '카페';
                }
                return {
                    id: null,
                    name: String(doc.place_name || '').trim(),
                    category: cat,
                    region: cleanRegion,
                    indoor_outdoor: cat === '나들이' ? 'both' : 'indoor',
                    estimated_cost: cat === '맛집' ? 45000 : cat === '카페' ? 20000 : cat === '숙소' ? 150000 : 15000,
                    ai_summary: [subCat, addr, phone].filter(Boolean).join(' · '),
                    memo: addr,
                    source: 'kakao'
                };
            }).filter((p) => p.name);
        } catch (_) {
            return [];
        }
    };

    const chunks = await Promise.all(specs.map(fetchOne));
    const seen = new Set();
    const out = [];
    for (const item of chunks.flat()) {
        const key = item.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

function cleanPlaceTitle(rawTitle) {
    return String(rawTitle || '')
        .replace(/\s*[-:|]\s*(네이버\s*지도|네이버\s*블로그|카카오맵|카카오\s*맵|인스타그램|Instagram|티스토리|Tistory).*$/i, '')
        .replace(/^\s*\[[^\]]{1,20}\]\s*/, '')
        .trim()
        .slice(0, 60);
}

function inferByRules(text, kakaoCategory = '') {
    const combined = `${text || ''} ${kakaoCategory || ''}`;
    let category = '나들이';
    if (/카페|베이커리|커피|디저트|브런치/i.test(combined)) category = '카페';
    else if (/키즈|어린이|박물관|아쿠아|동물원|놀이공원|체험|과학관/i.test(combined)) category = '키즈';
    else if (/호텔|리조트|펜션|캠핑|글램핑|숙소|풀빌라/i.test(combined)) category = '숙소';
    else if (/맛집|식당|음식점|한식|중식|일식|양식|고기|국수|회|돈까스|피자|치킨|파스타/i.test(combined)) category = '맛집';
    else if (/여행|1박|2박|투어|섬|바다/i.test(combined)) category = '여행';

    let indoor_outdoor = 'both';
    if (/실내|박물관|미술관|아쿠아|키즈카페|몰|백화점|식당|카페|도서관|과학관/i.test(combined)) indoor_outdoor = 'indoor';
    else if (/공원|수목원|해수욕장|산|둘레길|계곡|유원지|캠핑|야외|동물원/i.test(combined)) indoor_outdoor = 'outdoor';

    const tags = [];
    if (/주차|파킹/i.test(combined)) tags.push('주차 편함');
    if (/키즈|어린이|아이|놀이방/i.test(combined)) tags.push('키즈존');
    if (/아기의자|유아의자/i.test(combined)) tags.push('아기의자');
    if (/유모차/i.test(combined)) tags.push('유모차 가능');
    if (/예약|웨이팅|캐치테이블/i.test(combined)) tags.push('예약 추천');
    if (/당일/i.test(combined)) tags.push('당일치기');
    if (/근교|드라이브/i.test(combined)) tags.push('근교 드라이브');

    return { category, indoor_outdoor, tags };
}

async function enrichWithLocalLlm(rawText, webMeta, kakaoInfo) {
    const model = getChatModel() || getBalancedModel();
    const prompt = [
        '당신은 한국 가족(어린 아이 동반)을 위한 나들이·맛집 정리 도우미입니다.',
        '아래 입력에서 장소 정보를 추출해 반드시 순수 JSON 객체만 출력하세요. 다른 설명은 쓰지 마세요.',
        `허용 category: ${JSON.stringify(VALID_CATEGORIES)}`,
        `허용 indoor_outdoor: ${JSON.stringify(VALID_INDOOR)}`,
        `허용 tags(최대 4개): ${JSON.stringify(VALID_TAGS)}`,
        '출력 JSON 스키마:',
        '{"name":"장소명","category":"맛집","region":"시/구 지역명","indoor_outdoor":"indoor","tags":["주차 편함"],"ai_summary":"아이 동반 관점 한줄 요약(60자 이내)","estimated_cost":0}',
        '',
        `[사용자 입력] ${String(rawText || '').slice(0, 400)}`,
        webMeta && webMeta.title ? `[웹 제목] ${webMeta.title}` : '',
        webMeta && webMeta.description ? `[웹 설명] ${webMeta.description}` : '',
        kakaoInfo ? `[카카오 매칭] ${kakaoInfo.name} / ${kakaoInfo.address} / ${kakaoInfo.categoryRaw}` : ''
    ].filter(Boolean).join('\n');

    if (isOllamaFallbackForced() || isOllamaCircuitOpen()) {
        throw new Error('로컬 AI 오프라인 또는 강제 폴백 모드');
    }
    const slot = await ensureModelSlot(model);
    if (slot && (slot.offline || slot.forcedFallback)) {
        throw new Error('로컬 AI 슬롯 준비 불가');
    }
    const isE2b = /e2b/i.test(String(model || ''));

    const res = await fetch(new URL('/api/chat', OLLAMA_HOST), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            think: false,
            stream: false,
            format: 'json',
            keep_alive: isE2b ? '24h' : '10m',
            options: { num_ctx: isE2b ? 8192 : 4096, temperature: 0.2, num_predict: 320 },
            messages: [
                { role: 'system', content: '한국어 JSON 객체만 출력하세요.' },
                { role: 'user', content: prompt }
            ]
        }),
        signal: AbortSignal.timeout(30000)
    });

    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = await res.json();
    const content = String((data && data.message && data.message.content) || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('JSON 응답 파싱 불가');
    const parsed = JSON.parse(jsonMatch[0]);

    return {
        name: String(parsed.name || '').trim().slice(0, 60),
        category: VALID_CATEGORIES.includes(parsed.category) ? parsed.category : null,
        region: String(parsed.region || '').trim().slice(0, 40),
        indoor_outdoor: VALID_INDOOR.includes(parsed.indoor_outdoor) ? parsed.indoor_outdoor : null,
        tags: Array.isArray(parsed.tags) ? parsed.tags.filter(t => VALID_TAGS.includes(t)).slice(0, 5) : [],
        ai_summary: String(parsed.ai_summary || '').trim().slice(0, 140),
        estimated_cost: Math.max(0, parseInt(parsed.estimated_cost, 10) || 0)
    };
}

/**
 * 링크 또는 자유 텍스트를 분석해 장소 초안 생성 (HP17 오프라인 시 무중단 폴백)
 */
async function parseOutingInput(rawInput, actor = 'user') {
    const startedAt = Date.now();
    const text = String(rawInput || '').trim();
    if (!text) throw new Error('링크나 장소 메모를 입력해주세요.');

    const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
    const extractedUrl = urlMatch ? urlMatch[0] : '';
    const textWithoutUrl = text.replace(/https?:\/\/[^\s"'<>]+/ig, '').trim();

    let webMeta = { url: extractedUrl, title: '', description: '' };
    if (extractedUrl) {
        try {
            webMeta = await fetchSafeWebMeta(extractedUrl);
        } catch (err) {
            writeOutingLog('url_fetch', 'warn', actor, `URL 메타 조회 스킵: ${err.message}`, Date.now() - startedAt);
            if (/사설|내부|지원합니다/.test(err.message)) {
                throw err;
            }
        }
    }

    const candidateQuery = cleanPlaceTitle(textWithoutUrl || webMeta.title || '');
    const kakaoInfo = candidateQuery ? await searchKakaoPlace(candidateQuery) : null;
    const ruleResult = inferByRules(`${textWithoutUrl} ${webMeta.title} ${webMeta.description}`, kakaoInfo ? kakaoInfo.categoryRaw : '');

    let llmResult = null;
    let aiMode = 'fallback';
    try {
        llmResult = await enrichWithLocalLlm(text, webMeta, kakaoInfo);
        aiMode = 'hp17_llm';
        writeOutingLog('ai_parse', 'ok', actor, `HP17 AI 정리 완료: ${llmResult.name || candidateQuery}`, Date.now() - startedAt);
    } catch (err) {
        writeOutingLog('ai_parse_fallback', 'fallback', actor, `HP17 오프라인 폴백 적용 (${err.message})`, Date.now() - startedAt);
    }

    const finalName = (kakaoInfo && kakaoInfo.name) || (llmResult && llmResult.name) || candidateQuery || '새 장소';
    let finalKakao = kakaoInfo;
    if (!finalKakao && llmResult && llmResult.name && llmResult.name !== candidateQuery) {
        finalKakao = await searchKakaoPlace(llmResult.name);
    }

    const mergedTags = Array.from(new Set([...(llmResult ? llmResult.tags : []), ...ruleResult.tags])).slice(0, 5);

    return {
        name: (finalKakao && finalKakao.name) || finalName,
        category: (llmResult && llmResult.category) || ruleResult.category,
        region: (finalKakao && finalKakao.region) || (llmResult && llmResult.region) || '',
        address: (finalKakao && finalKakao.address) || '',
        lat: finalKakao ? finalKakao.lat : null,
        lng: finalKakao ? finalKakao.lng : null,
        indoor_outdoor: (llmResult && llmResult.indoor_outdoor) || ruleResult.indoor_outdoor,
        tags: mergedTags,
        source_url: webMeta.url || extractedUrl || '',
        ai_summary: (llmResult && llmResult.ai_summary) || (webMeta.description ? webMeta.description.slice(0, 120) : ''),
        estimated_cost: (llmResult && llmResult.estimated_cost) || 0,
        ai_enriched: aiMode === 'hp17_llm' ? 1 : 0,
        ai_mode: aiMode
    };
}

module.exports = {
    VALID_CATEGORIES,
    VALID_INDOOR,
    VALID_TAGS,
    assertSafeExternalUrl,
    searchKakaoPlace,
    searchKakaoRegionCandidates,
    parseOutingInput
};
