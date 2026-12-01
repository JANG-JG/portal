/**
 * 🧠 JG 통합 검색 - AI 지식 패널 카드 서비스 (smartKnowledgeCard.service.js)
 * - 인물 · TV/영화/책 · 레시피 · 비교표 · 의약품/건강 상식 · 백과 지식 카드 생성
 * - 공개 검색 컨텍스트 재사용 + 로컬 Ollama(JSON 모드) -> Gemini(공개 전용) 폴백
 * - 규칙 11-3: 실제 AI 호출·폴백·오류만 선별적 감사 로그 기록 (캐시 히트·비대상 제외)
 */

const https = require('https');
const { getCachedSearchContext, buildPublicContextText, resolveGeminiKey, maskSensitiveInfo } = require('./searchAiBriefing.service');
const { searchExternal, isEngineEnabled, incrementUsage } = require('./externalSearch.service');
const { OLLAMA_HOST, getBalancedModel, getChatModel } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');

const ipv4HttpsAgent = new https.Agent({ family: 4 });
const CARD_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ITEMS = 80;
const knowledgeCache = new Map();

const SKIP_WIDGET_TYPES = new Set([
    'weather', 'exchange', 'calculator', 'unit', 'market', 'stockQuote', 'cryptoQuote',
    'worldTime', 'dateCalc', 'colorCode', 'lotto', 'dictionary', 'regionComposite', 'map',
    'personalHealth', 'personalSchedule', 'personalMemo'
]);
const PRIVATE_QUERY_RE = /(내\s*(메모|일정|혈압|약|복약|자산|계좌|앨범)|우리\s*(집|가족|위키|병원)|가족\s*일정)/i;
const GEMINI_CARD_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'];

const CATEGORY_META = {
    person: { badge: '👤 인물 정보', icon: '👤', factHint: '직업/신분, 출생·재위, 소속/왕조, 대표 업적·작품 중 확인된 4~5개' },
    media: { badge: '🎬 작품 · 프로그램 정보', icon: '🎬', factHint: '구분(드라마/예능/영화/도서), 방송사/플랫폼, 방영/개봉, 장르, 주요 출연진/저자 중 4~5개' },
    recipe: { badge: '🍳 레시피 카드', icon: '🍳', factHint: '조리시간, 난이도, 기준 분량, 핵심 재료 요약 등 3~4개 (bullets에 조리 순서 4~5단계)' },
    compare: { badge: '⚖️ 한눈에 비교', icon: '⚖️', factHint: '비교 대상별 핵심 차이(가격대, 성능, 특징, 추천 대상) 4~5개' },
    medicine: { badge: '💊 의약품 · 건강 상식', icon: '💊', factHint: '분류, 주요 성분/원인, 효능·증상, 복용/대처 팁 등 4개' },
    concept: { badge: '📚 지식 카드', icon: '📚', factHint: '분류, 핵심 정의, 주요 특징, 관련 키워드 등 3~4개' }
};

function setBoundedCache(key, value) {
    if (knowledgeCache.size >= MAX_CACHE_ITEMS) {
        const oldest = knowledgeCache.keys().next().value;
        if (oldest !== undefined) knowledgeCache.delete(oldest);
    }
    knowledgeCache.set(key, value);
}

function detectKnowledgeCategory(query, external) {
    const q = String(query || '').trim();
    if (!q || q.length < 2 || q.length > 60 || PRIVATE_QUERY_RE.test(q)) return null;

    if (/(vs|VS|비교|차이|차이점|뭐가\s*나아)/.test(q)) return 'compare';
    if (/(레시피|만드는\s*법|만들기|요리법|끓이는\s*법|볶는\s*법|황금레시피)/.test(q)) return 'recipe';
    if (/(효능|부작용|성분|복용법|증상|원인|치료법|타이레놀|이부프로펜|아세트아미노펜|감기약|해열제|진통제|항생제)/.test(q)) return 'medicine';
    if (/(드라마|예능|영화|애니|웹툰|방송|프로그램|출연진|몇부작|방영|줄거리|결말|도서|책\s*추천|소설)/.test(q)) return 'media';
    if (/(프로필|나이|출생|배우|가수|감독|작가|선수|정치인|인물|키|학력|소속사|대왕|왕|황제|장군|위인|선생|대통령)/.test(q)) return 'person';

    // 위키백과 요약이나 네이버 백과가 뚜렷할 때 자동 감지
    const wikiText = `${external?.wikipedia?.title || ''} ${external?.wikipedia?.extract || ''}`;
    if (wikiText.length > 40) {
        if (/(출생|태어났|배우|가수|감독|선수|정치인|작가|기업인|코미디언|방송인|재위|국왕|대왕|황제|장군|독립운동가|학자|철학자|과학자|왕조)/.test(wikiText)) return 'person';
        if (/(텔레비전|드라마|예능|영화|방영|개봉|감독|출연|연재|소설|만화)/.test(wikiText)) return 'media';
        if (/(의약품|진통제|해열제|질환|질병|증상|바이러스)/.test(wikiText)) return 'medicine';
        return 'concept';
    }
    if ((external?.naver?.encyc || []).length > 0) return 'concept';

    return null;
}

function pickThumbnail(external) {
    if (external?.wikipedia?.thumbnail) return external.wikipedia.thumbnail;
    const encycThumb = (external?.naver?.encyc || []).find((e) => e.thumbnail)?.thumbnail;
    if (encycThumb) return encycThumb;
    const imgThumb = (external?.naver?.image || []).find((i) => i.thumbnail || i.link);
    if (imgThumb) return imgThumb.thumbnail || imgThumb.link;
    return null;
}

function buildKnowledgePrompt(query, category, contextText) {
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const systemPrompt = [
        '당신은 JG 통합 검색의 지식 패널 정리 엔진입니다.',
        '반드시 제공된 검색 자료만을 근거로 자연스러운 한국어 JSON 객체 1개만 출력하세요.',
        '없는 사실이나 수치를 지어내지 말고, 자료에 없는 항목은 생략하세요.',
        'facts의 label과 value를 포함한 모든 텍스트는 반드시 자연스러운 한국어로 작성하세요(영문 키 금지).',
        '출력 JSON 스키마: {"title":"제목","subtitle":"짧은 분류/부제","summary":"2~3줄 핵심 요약","facts":[{"label":"한국어 항목명","value":"값"}],"bullets":["핵심 포인트 또는 단계"]}'
    ].join(' ');
    const userPrompt = [
        `검색어: "${query}"`,
        `카드 유형: ${meta.badge}`,
        `facts 작성 지침: ${meta.factHint}`,
        '',
        '[공개 검색 자료]',
        contextText,
        '',
        '위 자료를 바탕으로 JSON 객체만 반환하세요.'
    ].join('\n');
    return { systemPrompt, userPrompt };
}

function parseJsonSafe(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return null;
    const cleaned = txt.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        return JSON.parse(cleaned.slice(start, end + 1));
    } catch (_) {
        return null;
    }
}

function sanitizeCardPayload(parsed, query, category, thumbnail, modelLabel) {
    if (!parsed || typeof parsed !== 'object') return null;
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const title = String(parsed.title || query).trim().slice(0, 60);
    const subtitle = String(parsed.subtitle || '').trim().slice(0, 80);
    const summary = String(parsed.summary || '').trim().slice(0, 420);
    const facts = Array.isArray(parsed.facts)
        ? parsed.facts
            .filter((f) => f && f.label && f.value)
            .slice(0, 6)
            .map((f) => ({
                label: String(f.label).trim().slice(0, 24),
                value: String(f.value).trim().slice(0, 90)
            }))
        : [];
    const bullets = Array.isArray(parsed.bullets)
        ? parsed.bullets
            .map((b) => String(b || '').trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 6)
        : [];

    if (!summary && facts.length === 0) return null;

    return {
        category,
        badge: meta.badge,
        title,
        subtitle,
        summary,
        facts,
        bullets,
        thumbnail: thumbnail || null,
        caution: category === 'medicine'
            ? '※ 이 정보는 검색 자료를 정리한 참고용이며, 정확한 진단·복용은 의사·약사와 상담하세요.'
            : null,
        model: modelLabel
    };
}

async function callOllamaJson(systemPrompt, userPrompt) {
    const model = getBalancedModel() || getChatModel() || 'qwen2.5:3b';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22000);
    try {
        const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                model,
                stream: false,
                format: 'json',
                keep_alive: '24h',
                options: { temperature: 0.2, num_ctx: 4096, num_predict: 420 },
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            })
        });
        if (!res.ok) {
            console.warn(`[KnowledgeCard Ollama] ${model} HTTP ${res.status}`);
            return { ok: false, model };
        }
        const data = await res.json();
        const text = data?.message?.content || '';
        const parsed = parseJsonSafe(text);
        return { ok: Boolean(parsed), parsed, model };
    } catch (err) {
        console.warn(`[KnowledgeCard Ollama] ${model} 실패 (폴백 전환):`, err.message);
        return { ok: false, model };
    } finally {
        clearTimeout(timer);
    }
}

function callGeminiJson(apiKey, modelName, systemPrompt, userPrompt) {
    return new Promise((resolve) => {
        const payload = JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
                temperature: 0.2,
                maxOutputTokens: 1024,
                responseMimeType: 'application/json'
            }
        });
        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
            method: 'POST',
            agent: ipv4HttpsAgent,
            timeout: 12000,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
                'Content-Length': Buffer.byteLength(payload)
            }
        }, (res) => {
            let body = '';
            res.on('data', (c) => { body += c.toString('utf8'); });
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    console.warn(`[KnowledgeCard Gemini] ${modelName} HTTP ${res.statusCode}`);
                    return resolve({ ok: false });
                }
                try {
                    const json = JSON.parse(body);
                    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                    const parsed = parseJsonSafe(text);
                    resolve({ ok: Boolean(parsed), parsed, model: modelName });
                } catch (_) {
                    resolve({ ok: false });
                }
            });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
        req.on('error', () => resolve({ ok: false }));
        req.write(payload);
        req.end();
    });
}

async function generateKnowledgeCard(user, rawQuery) {
    const q = String(rawQuery || '').trim().slice(0, 100);
    if (!q || q.length < 2) return { eligible: false };

    const enabled = await isEngineEnabled('smartKnowledge').catch(() => true);
    if (!enabled) return { eligible: false, disabled: true };

    const cacheKey = q.toLowerCase();
    const cached = knowledgeCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CARD_CACHE_TTL_MS) {
        return { eligible: true, cached: true, card: cached.card };
    }

    const userId = user?.username || 'admin';
    let ctx = getCachedSearchContext(userId, q);
    if (ctx?.smartWidget && SKIP_WIDGET_TYPES.has(ctx.smartWidget.type)) {
        return { eligible: false };
    }

    let external = ctx?.external || null;
    if (!external) {
        external = await searchExternal(q, 'all', 1).catch(() => null);
    }

    const category = detectKnowledgeCategory(q, external);
    if (!category) return { eligible: false };

    const contextText = maskSensitiveInfo(buildPublicContextText(null, external, 2000));
    if (!contextText || contextText.length < 35) return { eligible: false };

    const thumbnail = pickThumbnail(external);
    const { systemPrompt, userPrompt } = buildKnowledgePrompt(q, category, contextText);
    const startMs = Date.now();

    // 1) 로컬 Ollama 우선
    const localRes = await callOllamaJson(systemPrompt, userPrompt);
    if (localRes.ok) {
        const card = sanitizeCardPayload(localRes.parsed, q, category, thumbnail, `로컬 AI (${localRes.model})`);
        if (card) {
            setBoundedCache(cacheKey, { ts: Date.now(), card });
            incrementUsage('smartKnowledge', false).catch(() => {});
            recordAiAuditLog({
                user,
                requestType: 'search_knowledge',
                routedMode: 'search_local',
                model: localRes.model,
                toolsUsed: ['search_knowledge_card'],
                prompt: q,
                durationMs: Date.now() - startMs,
                status: 'SUCCESS'
            });
            return { eligible: true, card };
        }
    }

    // 2) 공개 자료 한정 Gemini 폴백
    const geminiAllowed = await isEngineEnabled('geminiSummary').catch(() => true);
    const apiKey = geminiAllowed ? resolveGeminiKey() : '';
    if (apiKey) {
        for (const mName of GEMINI_CARD_MODELS) {
            const gRes = await callGeminiJson(apiKey, mName, systemPrompt, userPrompt);
            if (gRes.ok) {
                const card = sanitizeCardPayload(gRes.parsed, q, category, thumbnail, `Gemini (${mName})`);
                if (card) {
                    setBoundedCache(cacheKey, { ts: Date.now(), card });
                    incrementUsage('smartKnowledge', false).catch(() => {});
                    recordAiAuditLog({
                        user,
                        requestType: 'search_knowledge',
                        routedMode: 'search_cloud',
                        model: mName,
                        toolsUsed: ['search_knowledge_card', 'gemini_fallback'],
                        prompt: q,
                        durationMs: Date.now() - startMs,
                        status: 'SUCCESS'
                    });
                    return { eligible: true, card };
                }
            }
        }
    }

    incrementUsage('smartKnowledge', true).catch(() => {});
    return { eligible: false };
}

module.exports = {
    generateKnowledgeCard
};
