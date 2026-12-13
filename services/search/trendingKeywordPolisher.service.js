/**
 * ✨ JG 포털 - 실시간 이슈 키워드 로컬 AI 일괄 다듬기 (trendingKeywordPolisher.service.js)
 * - 뉴스 헤드라인에서 기계적으로 잘린 키워드와 긴 경기명을 자연스러운 2~3어절 한국어 이슈 구로 정제
 * - '지예은', '이영지' 등 짧은 구글 트렌드 키워드는 원본 유지
 * - 대표 기사 제목 기준 2시간 증분 캐시: 10분 갱신 시 새로 등장한 기사만 1회 일괄 호출
 */

const axios = require('axios');
const { OLLAMA_HOST } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { decodeHtmlEntities } = require('./trendingCollector.service');

const POLISH_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const POLISH_FAIL_TTL_MS = 10 * 60 * 1000;
const MAX_POLISH_CACHE = 300;
const MAX_BATCH_SIZE = 24;
const POLISH_TIMEOUT_MS = 24000;

const LONG_TREND_MATCH_RE = /\s+(대|vs\.?|versus)\s+/i;
const TRAILING_PARTICLE_RE = /(에서는|으로는|에서도|로부터|부터|까지|에서|으로|에게|처럼|보다|은|는|이|가|을|를|의|에|도|로|와|과)$/;
const BAD_ENDING_RE = /(했다|한다|됐다|된다|이다|맞아|해야|없다|있다|였다|됐다|라며|라고|에서|으로|부터)$/;

const polishCache = new Map();
let polishStats = {
    lastAt: '',
    lastModel: '',
    lastLatencyMs: 0,
    lastBatchSize: 0,
    lastAppliedCount: 0,
    lastError: ''
};

function maskSensitive(text) {
    return String(text || '')
        .replace(/\b\d{6}-?[1-4]\d{6}\b/g, '[마스킹]')
        .replace(/\b01[016789]-?\d{3,4}-?\d{4}\b/g, '[마스킹]')
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[마스킹]');
}

function makeHeadlineKey(headline) {
    return decodeHtmlEntities(headline || '')
        .toLowerCase()
        .replace(/[^\w가-힣]/g, '')
        .slice(0, 56);
}

function getCachedPolish(key) {
    const hit = polishCache.get(key);
    if (!hit) return null;
    if (Date.now() >= hit.expiresAt) {
        polishCache.delete(key);
        return null;
    }
    return hit;
}

function setCachedPolish(key, keyword, ttlMs = POLISH_CACHE_TTL_MS) {
    if (polishCache.size >= MAX_POLISH_CACHE) {
        const oldest = polishCache.keys().next().value;
        if (oldest !== undefined) polishCache.delete(oldest);
    }
    polishCache.set(key, { keyword, expiresAt: Date.now() + ttlMs });
}

function needsKeywordPolish(item) {
    if (!item || !item.keyword) return false;
    const headline = String(item.articles?.[0]?.title || item.headline || '').trim();
    if (headline.length < 8) return false;

    const kw = String(item.keyword).trim();
    if (item.source === 'trends') {
        return kw.length > 14 || LONG_TREND_MATCH_RE.test(kw);
    }
    return true;
}

function sanitizePolishedKeyword(raw, isExcludedFn) {
    let text = decodeHtmlEntities(String(raw || ''))
        .replace(/\[.*?\]|\(.*?\)|【.*?】/g, ' ')
        .replace(/["'‘’“”`·…!?—–•*#,:;~]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!text) return '';

    const parts = text.split(' ').filter(Boolean);
    if (parts.length > 4) text = parts.slice(0, 3).join(' ');

    if (text.length >= 5 && TRAILING_PARTICLE_RE.test(text)) {
        const trimmed = text.replace(TRAILING_PARTICLE_RE, '').trim();
        if (trimmed.length >= 3) text = trimmed;
    }

    if (text.length < 3 || text.length > 20) return '';
    if (BAD_ENDING_RE.test(text)) return '';
    if (!/[가-힣A-Za-z]{2,}/.test(text)) return '';
    if (typeof isExcludedFn === 'function' && isExcludedFn(text)) return '';

    return text;
}

function parsePolishJsonResponse(rawContent) {
    const cleaned = String(rawContent || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```json\s*/gi, '')
        .replace(/```/g, '')
        .trim();
    if (!cleaned) return [];

    let parsed = null;
    try {
        parsed = JSON.parse(cleaned);
    } catch (_) {
        const match = cleaned.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
        if (!match) return [];
        try {
            parsed = JSON.parse(match[0]);
        } catch (__) {
            return [];
        }
    }

    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    if (parsed && Array.isArray(parsed.keywords)) return parsed.keywords;
    if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed).map(([id, k]) => ({ id: Number(id), k }));
    }
    return [];
}

async function callOllamaBatchPolish(batch, model) {
    const lines = batch.map((entry, idx) => (
        `${idx + 1}. [${entry.category || '이슈'}] ${entry.headline.slice(0, 90)}`
    )).join('\n');

    const prompt = maskSensitive(
        `아래 한국어 뉴스 헤드라인마다 포털 실시간 이슈 목록에 표시할 자연스러운 핵심 키워드 구를 1개씩 만들어 주세요.\n\n` +
        `규칙:\n` +
        `- 반드시 2~3어절 한국어 명사구(공백 포함 6~16자)로 작성\n` +
        `- 조사(은/는/이/가/을/를/의/에/에서/부터/로)나 서술어(~다/~했다/~맞아)로 끝나지 말 것\n` +
        `- 따옴표·기호·말줄임표 금지, 헤드라인 사실 외 내용 창작 금지\n` +
        `- 좋은 예: "약수역 인도 돌진", "제주 우박 피해", "강원 산지 폭설", "로마 망원경 관측", "GTA VI 판매 실적"\n\n` +
        `헤드라인 목록:\n${lines}\n\n` +
        `반드시 아래 JSON 형식으로만 답하세요:\n` +
        `{"items":[{"id":1,"k":"핵심 키워드"}]}`
    );

    const startedAt = Date.now();
    try {
        const res = await axios.post(
            `${OLLAMA_HOST}/api/chat`,
            {
                model,
                stream: false,
                think: false,
                keep_alive: '10m',
                format: 'json',
                messages: [
                    {
                        role: 'system',
                        content: '당신은 한국 포털 실시간 이슈 키워드 편집기입니다. 뉴스 제목을 2~3어절의 자연스러운 명사구 키워드로 정제해 JSON으로만 출력합니다.'
                    },
                    { role: 'user', content: prompt }
                ],
                options: { temperature: 0.15, num_predict: Math.min(720, Math.max(240, batch.length * 28)) }
            },
            { timeout: POLISH_TIMEOUT_MS }
        );

        const latencyMs = Date.now() - startedAt;
        const rows = parsePolishJsonResponse(res?.data?.message?.content || '');
        try {
            recordAiAuditLog({
                feature: 'trending_keyword_polish',
                model,
                latencyMs,
                status: rows.length > 0 ? 'ok' : 'error',
                error: rows.length > 0 ? '' : 'empty_json_items'
            });
        } catch (_) {}

        return { ok: rows.length > 0, rows, latencyMs, error: rows.length > 0 ? '' : 'empty_json_items' };
    } catch (err) {
        const latencyMs = Date.now() - startedAt;
        const errMsg = String(err?.code || err?.response?.status || err?.message || 'ollama_error').slice(0, 80);
        try {
            recordAiAuditLog({
                feature: 'trending_keyword_polish',
                model,
                latencyMs,
                status: 'error',
                error: errMsg
            });
        } catch (_) {}
        return { ok: false, rows: [], latencyMs, error: errMsg };
    }
}

async function polishTrendingKeywords({ topItems = [], categoryItems = {}, resolveModel, isExcludedFn }) {
    const allItems = [
        ...topItems,
        ...Object.values(categoryItems || {}).flat()
    ];

    const pendingMap = new Map();
    for (const item of allItems) {
        if (!needsKeywordPolish(item)) continue;
        const headline = String(item.articles?.[0]?.title || item.headline || '').trim();
        const key = makeHeadlineKey(headline);
        if (!key) continue;
        const cached = getCachedPolish(key);
        if (cached) {
            if (cached.keyword) item.keyword = cached.keyword;
            continue;
        }
        if (!pendingMap.has(key) && pendingMap.size < MAX_BATCH_SIZE) {
            pendingMap.set(key, { key, headline, category: item.category || '이슈' });
        }
    }

    const batch = [...pendingMap.values()];
    if (batch.length === 0) return { applied: 0, batchSize: 0 };

    const model = typeof resolveModel === 'function' ? await resolveModel() : 'gemma4:e2b-it-qat';
    const result = await callOllamaBatchPolish(batch, model);

    let applied = 0;
    const resolvedMap = new Map();
    if (result.ok) {
        for (const row of result.rows) {
            const idx = Number(row?.id) - 1;
            if (!Number.isInteger(idx) || idx < 0 || idx >= batch.length) continue;
            const clean = sanitizePolishedKeyword(row?.k || row?.keyword || '', isExcludedFn);
            if (!clean) continue;
            resolvedMap.set(batch[idx].key, clean);
        }
    }

    for (const entry of batch) {
        const polished = resolvedMap.get(entry.key) || '';
        if (polished) {
            setCachedPolish(entry.key, polished, POLISH_CACHE_TTL_MS);
        } else {
            setCachedPolish(entry.key, '', POLISH_FAIL_TTL_MS);
        }
    }

    for (const item of allItems) {
        if (!needsKeywordPolish(item)) continue;
        const key = makeHeadlineKey(item.articles?.[0]?.title || item.headline || '');
        const polished = resolvedMap.get(key);
        if (polished) {
            item.keyword = polished;
            applied += 1;
        }
    }

    polishStats = {
        lastAt: new Date().toISOString(),
        lastModel: model,
        lastLatencyMs: result.latencyMs,
        lastBatchSize: batch.length,
        lastAppliedCount: applied,
        lastError: result.error || ''
    };

    return { applied, batchSize: batch.length, model, latencyMs: result.latencyMs };
}

function clearKeywordPolishCache() {
    const count = polishCache.size;
    polishCache.clear();
    return count;
}

function getKeywordPolishStats() {
    return {
        ...polishStats,
        cacheSize: polishCache.size
    };
}

module.exports = {
    needsKeywordPolish,
    sanitizePolishedKeyword,
    polishTrendingKeywords,
    clearKeywordPolishCache,
    getKeywordPolishStats
};
