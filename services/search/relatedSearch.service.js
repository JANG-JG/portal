/**
 * 🔎 JG 통합 검색 - 연관검색어 추천 서비스 (relatedSearch.service.js)
 * - 하이브리드 조합: 네이버·구글 자동완성(suggestExternal) + 내 검색 기록(searchHistory) + 캐시된 검색 결과 키워드
 * - 기존 관리자 '외부 실시간 추천어' On/Off 및 민감어 프라이버시 가드 자동 연동
 * - 5분 인메모리 캐시(최대 300건)로 노트 9 저부하 유지
 */

const { fetchExternalSuggestions } = require('./suggestExternal.service');
const { getHistory } = require('./searchHistory.service');
const { getCachedSearchContext } = require('./searchAiBriefing.service');

const RELATED_TTL_MS = 5 * 60 * 1000;
const RELATED_MAX_CACHE = 300;
const MAX_RELATED_ITEMS = 8;
const MAX_HISTORY_ITEMS = 2;

const relatedCache = new Map();

const RESULT_STOPWORDS = new Set([
    '공식', '홈페이지', '사이트', '블로그', '카페', '뉴스', '후기', '추천', '정리', '방법',
    '정보', '안내', '소개', '리뷰', '비교', '가격', '모음', '최신', '오늘', '내일', '이번',
    '있는', '하는', '대한', '위한', '통해', '에서', '으로', '까지', '부터', '관련', '모든',
    '위키백과', '나무위키', '네이버', '구글', '다음', '카카오', '유튜브', '검색', '바로가기',
    '지식백과', '백과사전', '온라인', '무료', '할인', '이벤트', '쿠폰', '예약', '구매',
    'http', 'https', 'www', 'com', 'kr', 'co', 'net', 'org', 'html', 'amp', 'quot'
]);

function normalizeKey(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '');
}

function cleanText(text) {
    return String(text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&[a-z#0-9]+;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getCache(key) {
    const hit = relatedCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.ts > RELATED_TTL_MS) {
        relatedCache.delete(key);
        return null;
    }
    return hit.items;
}

function setCache(key, items) {
    if (relatedCache.size >= RELATED_MAX_CACHE) {
        const oldest = relatedCache.keys().next().value;
        if (oldest) relatedCache.delete(oldest);
    }
    relatedCache.set(key, { ts: Date.now(), items });
}

function clearRelatedSearchCache() {
    const count = relatedCache.size;
    relatedCache.clear();
    return count;
}

/**
 * 1) 외부 자동완성(네이버/구글/위키) 기반 후보 추출
 */
async function collectExternalRelated(q, qNorm) {
    const raw = await fetchExternalSuggestions(q).catch(() => []);
    if (!Array.isArray(raw) || raw.length === 0) return [];

    const qLower = q.toLowerCase();
    const scoreMap = new Map();

    for (let i = 0; i < raw.length; i += 1) {
        const entry = raw[i];
        const text = cleanText(entry?.text);
        if (!text || text.length < 2 || text.length > 36) continue;

        const norm = normalizeKey(text);
        if (!norm || norm === qNorm) continue;

        const existing = scoreMap.get(norm);
        const type = entry?.type || 'external';
        const isPrefix = text.toLowerCase().startsWith(qLower);
        const baseScore = (type === 'naver' ? 28 : type === 'google' ? 26 : 16)
            + (isPrefix ? 12 : 0)
            + Math.max(0, 6 - (i % 6));

        if (existing) {
            existing.score += 18; // 네이버·구글 교차 일치 가산점
            if (type === 'naver') existing.query = text;
        } else {
            scoreMap.set(norm, {
                query: text,
                norm,
                source: 'external',
                score: baseScore
            });
        }
    }

    return [...scoreMap.values()].sort((a, b) => b.score - a.score);
}

/**
 * 2) 내 검색 기록 기반 후보 추출 (사용자 격리: userId 기준)
 */
async function collectHistoryRelated(userId, q, qNorm) {
    if (!userId) return [];
    const rows = await getHistory(userId, 40).catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) return [];

    const qTokens = q
        .toLowerCase()
        .split(/\s+/)
        .map((t) => normalizeKey(t))
        .filter((t) => t.length >= 2);

    const exactIndices = [];
    rows.forEach((row, idx) => {
        if (normalizeKey(row?.query) === qNorm) exactIndices.push(idx);
    });

    const candidates = [];
    const seen = new Set([qNorm]);

    for (let i = 0; i < rows.length; i += 1) {
        const text = cleanText(rows[i]?.query);
        if (!text || text.length < 2 || text.length > 36) continue;
        const norm = normalizeKey(text);
        if (!norm || seen.has(norm)) continue;

        let score = 0;
        if (norm.includes(qNorm) || qNorm.includes(norm)) {
            score += 30;
        } else if (qTokens.some((tok) => norm.includes(tok))) {
            score += 20;
        } else if (exactIndices.some((idx) => Math.abs(idx - i) === 1)) {
            // 직전·직후에 연속 검색한 기록
            score += 12;
        }

        if (score > 0) {
            seen.add(norm);
            candidates.push({
                query: text,
                norm,
                source: 'history',
                score
            });
        }
    }

    return candidates
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_HISTORY_ITEMS);
}

/**
 * 3) 캐시된 외부 검색 결과 제목에서 자주 함께 등장하는 연관 키워드 보조 추출
 */
function collectResultKeywordRelated(userId, q, qNorm) {
    const qWords = q.split(/\s+/).filter(Boolean);
    if (qWords.length > 2 || q.length > 14) return [];

    const ctx = getCachedSearchContext(userId, q);
    const ext = ctx?.external;
    if (!ext || typeof ext !== 'object') return [];

    const titles = [];
    const pushList = (list) => {
        if (!Array.isArray(list)) return;
        for (const item of list.slice(0, 8)) {
            if (item?.title) titles.push(cleanText(item.title));
        }
    };

    pushList(ext.naver?.web);
    pushList(ext.naver?.blog);
    pushList(ext.naver?.encyc);
    pushList(ext.naver?.local);
    pushList(ext.google);
    pushList(ext.daum?.web);

    if (titles.length < 2) return [];

    const qTokenSet = new Set(qWords.map((w) => normalizeKey(w)).filter(Boolean));
    const docFreq = new Map();

    for (const title of titles) {
        const words = title.match(/[가-힣]{2,8}|[A-Za-z][A-Za-z0-9]{2,10}/g) || [];
        const uniqueInDoc = new Set();
        for (const rawWord of words) {
            const lower = rawWord.toLowerCase();
            const norm = normalizeKey(lower);
            if (!norm || norm === qNorm || qTokenSet.has(norm)) continue;
            if (qNorm.includes(norm) || norm.includes(qNorm)) continue;
            if (RESULT_STOPWORDS.has(lower)) continue;
            if (/^\d+$/.test(norm)) continue;
            uniqueInDoc.add(rawWord);
        }
        for (const w of uniqueInDoc) {
            const key = w.toLowerCase();
            const prev = docFreq.get(key) || { word: w, count: 0 };
            prev.count += 1;
            docFreq.set(key, prev);
        }
    }

    return [...docFreq.values()]
        .filter((entry) => entry.count >= 2)
        .sort((a, b) => b.count - a.count)
        .slice(0, 4)
        .map((entry) => {
            const phrase = `${q} ${entry.word}`;
            return {
                query: phrase,
                norm: normalizeKey(phrase),
                source: 'result',
                score: 10 + entry.count * 2
            };
        });
}

/**
 * 연관검색어 통합 조회
 * @returns {Promise<Array<{ query: string, source: 'external'|'history'|'result' }>>}
 */
async function getRelatedSearches(user, rawQuery) {
    const q = cleanText(rawQuery).slice(0, 80);
    if (q.length < 2) return [];

    const qNorm = normalizeKey(q);
    if (!qNorm) return [];

    const userId = user?.username || 'admin';
    const cacheKey = `${userId}::${q.toLowerCase()}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const [extList, histList] = await Promise.all([
        collectExternalRelated(q, qNorm),
        collectHistoryRelated(userId, q, qNorm)
    ]);
    const resultList = collectResultKeywordRelated(userId, q, qNorm);

    const seen = new Set([qNorm]);
    const merged = [];

    const appendItem = (item) => {
        if (!item || !item.query || !item.norm) return false;
        if (seen.has(item.norm)) return false;
        seen.add(item.norm);
        merged.push({
            query: item.query,
            source: item.source
        });
        return merged.length >= MAX_RELATED_ITEMS;
    };

    // 1순위: 외부 자동완성 상위 6개
    for (const item of extList.slice(0, 6)) {
        if (appendItem(item)) break;
    }

    // 2순위: 내 검색 기록 최대 2개
    if (merged.length < MAX_RELATED_ITEMS) {
        for (const item of histList) {
            if (appendItem(item)) break;
        }
    }

    // 3순위: 남은 외부 자동완성
    if (merged.length < MAX_RELATED_ITEMS) {
        for (const item of extList.slice(6)) {
            if (appendItem(item)) break;
        }
    }

    // 4순위: 검색 결과 기반 연관 복합어
    if (merged.length < MAX_RELATED_ITEMS) {
        for (const item of resultList) {
            if (appendItem(item)) break;
        }
    }

    setCache(cacheKey, merged);
    return merged;
}

module.exports = {
    getRelatedSearches,
    clearRelatedSearchCache
};
