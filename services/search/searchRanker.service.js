/**
 * 🎯 JG 통합 검색 - 정확도 재랭킹 & 경량 SNS 판별 엔진 (searchRanker.service.js)
 * - RRF(Reciprocal Rank Fusion) + 제목/본문 검색어 일치도 + 다중 엔진 합의 보너스
 * - 광고·체험단·키워드 반복 스팸 감점 + 시사/최신 의도일 때만 최신성 가점
 * - 무크롤링 경량 SNS 도메인 판별 및 SNS 온디맨드 쿼리 구성
 */

function normalizeCanonicalUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
        const u = new URL(rawUrl.trim());
        let host = u.hostname.replace(/^www\./i, '').toLowerCase();
        if (host === 'm.blog.naver.com') host = 'blog.naver.com';
        if (host === 'm.cafe.naver.com') host = 'cafe.naver.com';
        if (host === 'm.cafe.daum.net') host = 'cafe.daum.net';
        const pathname = u.pathname.replace(/\/+$/, '') || '/';
        if (host === 'blog.naver.com' && u.searchParams.get('blogId') && u.searchParams.get('logNo')) {
            return `${host}/${u.searchParams.get('blogId')}/${u.searchParams.get('logNo')}`;
        }
        const cleanParams = [];
        for (const [k, v] of u.searchParams.entries()) {
            if (/^(utm_|fbclid|gclid|NaPm|from|where|sm|ssc)/i.test(k)) continue;
            cleanParams.push(`${k}=${v}`);
        }
        cleanParams.sort();
        return `${host}${pathname}${cleanParams.length ? '?' + cleanParams.join('&') : ''}`;
    } catch (_) {
        return rawUrl.trim().toLowerCase().replace(/\/+$/, '');
    }
}

const STOP_TOKENS = new Set([
    '의', '가', '이', '은', '는', '을', '를', '에', '에서', '으로', '로', '와', '과', '도', '만',
    '및', '등', '수', '것', '더', '잘', '좀', '왜', '어떻게', '무엇', '추천', '정리', '방법',
    'the', 'a', 'an', 'of', 'in', 'on', 'to', 'for', 'and', 'or', 'is', 'are'
]);

const FRESH_INTENT_PATTERN = /(최신|오늘|어제|이번주|최근|속보|뉴스|이슈|사건|논란|발표|출시|개봉|일정|예매|가격|시세|주가|환율|날씨|결과|순위|경기|스코어|업데이트|패치|정책|지원금|202[4-9]|203\d)/i;

const SPAM_AD_PATTERN = /(쿠팡\s*파트너스|소정의\s*수수료|내돈내산\s*아닌|협찬을?\s*받아|제공\s*받아\s*작성|원고료를?\s*지원|체험단으로\s*선정|파트너스\s*활동의\s*일환|광고\s*포함|최저가\s*바로가기|무료\s*상담\s*신청|카톡\s*문의|텔레그램\s*문의)/i;

const TRUSTED_HOST_PATTERN = /(\.(go\.kr|or\.kr|ac\.kr|re\.kr|gov|edu)$|(^|\.)(wikipedia\.org|namu\.wiki|terms\.naver\.com|kosis\.kr|law\.go\.kr|mois\.go\.kr|mohw\.go\.kr|kdca\.go\.kr|korea\.kr)$)/i;

const SNS_PLATFORMS = [
    { id: 'youtube', label: '유튜브', icon: '▶️', tone: 'sns-yt', hostPattern: /(^|\.)(youtube\.com|youtu\.be)$/i },
    { id: 'instagram', label: '인스타', icon: '📷', tone: 'sns-ig', hostPattern: /(^|\.)instagram\.com$/i },
    { id: 'x', label: 'X', icon: '𝕏', tone: 'sns-x', hostPattern: /(^|\.)(x\.com|twitter\.com)$/i },
    { id: 'threads', label: '스레드', icon: '🧵', tone: 'sns-th', hostPattern: /(^|\.)threads\.net$/i },
    { id: 'reddit', label: '레딧', icon: '🗣️', tone: 'sns-rd', hostPattern: /(^|\.)reddit\.com$/i },
    { id: 'tiktok', label: '틱톡', icon: '🎵', tone: 'sns-tt', hostPattern: /(^|\.)tiktok\.com$/i },
    { id: 'community', label: '커뮤니티', icon: '💬', tone: 'sns-cm', hostPattern: /(^|\.)(dcinside\.com|fmkorea\.com|clien\.net|ruliweb\.com|ppomppu\.co\.kr|theqoo\.net|inven\.co\.kr|bobaedream\.co\.kr|teamblind\.com|blind\.com)$/i }
];

function extractHost(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
        return new URL(rawUrl).hostname.replace(/^(www|m|mobile)\./i, '').toLowerCase();
    } catch (_) {
        return '';
    }
}

function detectSnsSource(rawUrl) {
    const host = extractHost(rawUrl);
    if (!host) return null;
    for (const p of SNS_PLATFORMS) {
        if (p.hostPattern.test(host)) {
            return { id: p.id, label: p.label, icon: p.icon, tone: p.tone };
        }
    }
    return null;
}

function normalizeText(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/<[^>]*>/g, ' ')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function tokenizeQuery(query) {
    const norm = normalizeText(query);
    if (!norm) return [];
    const rawTokens = norm.split(' ').filter((t) => t.length >= 1);
    const meaningful = rawTokens.filter((t) => t.length >= 2 || (!STOP_TOKENS.has(t) && rawTokens.length <= 2));
    return Array.from(new Set(meaningful.length ? meaningful : rawTokens)).slice(0, 8);
}

function isNewsOrFreshIntent(query) {
    return FRESH_INTENT_PATTERN.test(String(query || ''));
}

function parseDateMs(rawDate) {
    if (!rawDate) return 0;
    const s = String(rawDate).trim();
    if (/^\d{8}$/.test(s)) {
        const ms = Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`);
        return Number.isFinite(ms) ? ms : 0;
    }
    const normalized = s.replace(/\./g, '-').replace(/\/+/g, '-');
    const match = normalized.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
        const ms = Date.parse(`${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}T00:00:00Z`);
        return Number.isFinite(ms) ? ms : 0;
    }
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : 0;
}

function computeFreshnessBonus(rawDate, freshIntent) {
    const ms = parseDateMs(rawDate);
    if (!ms) return 0;
    const ageDays = Math.max(0, (Date.now() - ms) / (1000 * 60 * 60 * 24));
    if (freshIntent) {
        if (ageDays <= 3) return 18;
        if (ageDays <= 14) return 12;
        if (ageDays <= 60) return 6;
        if (ageDays <= 365) return 2;
        if (ageDays > 1095) return -6;
        return 0;
    }
    if (ageDays <= 30) return 3;
    if (ageDays <= 365) return 1.5;
    if (ageDays > 1825) return -3;
    return 0;
}

function computeSpamPenalty(title, desc, host) {
    let penalty = 0;
    const combined = `${title || ''} ${desc || ''}`;
    if (SPAM_AD_PATTERN.test(combined)) {
        penalty += 18;
    }
    // 제목 내 동일 단어 3회 이상 반복 (키워드 스터핑)
    const words = normalizeText(title).split(' ').filter((w) => w.length >= 2);
    if (words.length >= 5) {
        const freq = new Map();
        for (const w of words) {
            const c = (freq.get(w) || 0) + 1;
            freq.set(w, c);
            if (c >= 3) {
                penalty += 12;
                break;
            }
        }
    }
    // 설명이 극도로 짧거나 없는 경우 소폭 감점
    if ((desc || '').trim().length < 18) {
        penalty += 4;
    }
    // 의미 없는 과다 하이픈/숫자 서브도메인 스팸 패턴
    if (host && (host.split('.').length >= 4 || (host.match(/-/g) || []).length >= 3)) {
        penalty += 6;
    }
    return penalty;
}

/**
 * 단일 검색 문서의 관련도 점수 산출 (0 ~ ~140 범위)
 */
function scoreDocument(query, item, options = {}) {
    const normQuery = normalizeText(query);
    const compactQuery = normQuery.replace(/\s+/g, '');
    const tokens = tokenizeQuery(query);
    const title = String(item.title || '');
    const desc = String(item.description || item.desc || '');
    const normTitle = normalizeText(title);
    const compactTitle = normTitle.replace(/\s+/g, '');
    const normDesc = normalizeText(desc);
    const host = extractHost(item.link || item.url || '');

    let score = 0;

    // 1) RRF(Reciprocal Rank Fusion) 기반 엔진 순위 점수
    const ranks = Array.isArray(options.ranks) ? options.ranks : [];
    for (const r of ranks) {
        if (Number.isFinite(r) && r >= 0) {
            score += 45 / (12 + r + 1);
        }
    }
    // 다중 엔진(네이버+다음 등) 동시 노출 합의 보너스
    if (options.engineCount >= 2) {
        score += 14;
    }

    // 2) 정확한 구문 일치 (제목 / 본문)
    if (compactQuery.length >= 2) {
        if (compactTitle === compactQuery) {
            score += 36;
        } else if (normTitle.includes(normQuery) || compactTitle.includes(compactQuery)) {
            score += 24;
            if (normTitle.startsWith(normQuery) || compactTitle.startsWith(compactQuery)) {
                score += 6;
            }
        }
        if (normDesc.includes(normQuery)) {
            score += 10;
        }
    }

    // 3) 토큰 커버리지 (제목 가중 > 본문 가중)
    if (tokens.length > 0) {
        let titleHits = 0;
        let descHits = 0;
        for (const t of tokens) {
            if (normTitle.includes(t)) titleHits += 1;
            if (normDesc.includes(t)) descHits += 1;
        }
        const titleRatio = titleHits / tokens.length;
        const descRatio = descHits / tokens.length;
        score += titleRatio * 28;
        score += descRatio * 12;
        if (titleHits === tokens.length && tokens.length >= 2) {
            score += 8;
        }
        if (titleHits === 0 && descHits === 0) {
            score -= 16;
        }
    }

    // 4) 신뢰 도메인 소폭 가점 & 품질(스팸/광고) 감점
    if (host && TRUSTED_HOST_PATTERN.test(host)) {
        score += 7;
    }
    score -= computeSpamPenalty(title, desc, host);

    // 5) 최신성 보정
    const freshIntent = options.freshIntent !== undefined ? options.freshIntent : isNewsOrFreshIntent(query);
    score += computeFreshnessBonus(item.date || item.postdate || '', freshIntent);

    return Math.round(score * 10) / 10;
}

/**
 * 네이버/다음 등 2개 엔진 결과를 URL 정규화 중복 제거 + RRF·일치도·품질 점수 기반 재정렬
 */
function rankMergedDocuments(query, primaryItems = [], secondaryItems = [], options = {}) {
    const maxCount = options.maxCount || 15;
    const sortMode = options.sort === 'date' ? 'date' : 'relevance';
    const freshIntent = isNewsOrFreshIntent(query);

    const map = new Map();

    const ingest = (item, rankIdx, sourceTag) => {
        if (!item || !item.link) return;
        const key = normalizeCanonicalUrl(item.link);
        if (!key) return;
        const existing = map.get(key);
        if (!existing) {
            const copy = { ...item };
            if (sourceTag === 'secondary' && !copy.provider) copy.provider = 'daum';
            const snsInfo = detectSnsSource(copy.link);
            if (snsInfo) copy.sns = snsInfo;
            map.set(key, {
                item: copy,
                ranks: [rankIdx],
                engines: new Set([sourceTag])
            });
        } else {
            existing.ranks.push(rankIdx);
            existing.engines.add(sourceTag);
            const target = existing.item;
            if (!target.thumbnail && item.thumbnail) target.thumbnail = item.thumbnail;
            if (!target.date && (item.date || item.postdate)) target.date = item.date || item.postdate;
            if (!target.postdate && item.postdate) target.postdate = item.postdate;
            if (!target.bloggername && item.bloggername) target.bloggername = item.bloggername;
            if ((item.description || '').length > (target.description || '').length + 25) {
                target.description = item.description;
            }
        }
    };

    primaryItems.forEach((it, idx) => ingest(it, idx, 'primary'));
    secondaryItems.forEach((it, idx) => ingest(it, idx, 'secondary'));

    const scored = [];
    for (const entry of map.values()) {
        const relScore = scoreDocument(query, entry.item, {
            ranks: entry.ranks,
            engineCount: entry.engines.size,
            freshIntent
        });
        const dateMs = parseDateMs(entry.item.date || entry.item.postdate || '');
        entry.item.relevanceScore = relScore;
        entry.item._dateMs = dateMs;
        scored.push(entry.item);
    }

    if (sortMode === 'date') {
        scored.sort((a, b) => {
            if ((b._dateMs || 0) !== (a._dateMs || 0)) return (b._dateMs || 0) - (a._dateMs || 0);
            return (b.relevanceScore || 0) - (a.relevanceScore || 0);
        });
    } else {
        scored.sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));
    }

    // 동일 호스트 연속/과다 도배 방지 (호스트당 최대 3건, 2연속 이상 시 후순위로 완화)
    const diversified = [];
    const hostCount = new Map();
    const deferred = [];
    const hostCap = options.hostCap || 3;

    for (const item of scored) {
        const host = extractHost(item.link) || 'unknown';
        const cnt = hostCount.get(host) || 0;
        if (cnt >= hostCap) continue;
        const prevHost = diversified.length > 0 ? (extractHost(diversified[diversified.length - 1].link) || '') : '';
        if (prevHost && prevHost === host && host !== 'unknown') {
            deferred.push(item);
            continue;
        }
        diversified.push(item);
        hostCount.set(host, cnt + 1);
        if (diversified.length >= maxCount) break;
    }

    for (const item of deferred) {
        if (diversified.length >= maxCount) break;
        const host = extractHost(item.link) || 'unknown';
        const cnt = hostCount.get(host) || 0;
        if (cnt >= hostCap) continue;
        diversified.push(item);
        hostCount.set(host, cnt + 1);
    }

    return diversified.map((it) => {
        const clean = { ...it };
        delete clean._dateMs;
        return clean;
    });
}

function attachSnsAndScore(query, items = [], options = {}) {
    const freshIntent = isNewsOrFreshIntent(query);
    return (items || []).map((it, idx) => {
        if (!it) return it;
        const copy = { ...it };
        const snsInfo = detectSnsSource(copy.link || copy.url || '');
        if (snsInfo) copy.sns = snsInfo;
        if (typeof copy.relevanceScore !== 'number') {
            copy.relevanceScore = scoreDocument(query, copy, {
                ranks: [idx],
                engineCount: 1,
                freshIntent
            });
        }
        return copy;
    });
}

module.exports = {
    detectSnsSource,
    isNewsOrFreshIntent,
    scoreDocument,
    rankMergedDocuments,
    attachSnsAndScore,
    parseDateMs
};
