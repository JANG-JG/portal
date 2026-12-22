/**
 * ✨ JG 포털 - 실시간 이슈 키워드 로컬 AI 일괄 다듬기 (trendingKeywordPolisher.service.js)
 * - 뉴스 헤드라인에서 기계적으로 잘린 키워드와 긴 경기명을 자연스러운 2~3어절 한국어 이슈 구로 정제
 * - '지예은', '이영지' 등 짧은 구글 트렌드 키워드는 원본 유지
 * - 대표 기사 제목 기준 2시간 증분 캐시: 10분 갱신 시 새로 등장한 기사만 1회 일괄 호출
 */

const axios = require('axios');
const { OLLAMA_HOST, getChatModel, getBalancedModel } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { decodeHtmlEntities, extractCleanDisplayTitle, extractCleanIssueKeyword } = require('./trendingCollector.service');

const POLISH_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const POLISH_FAIL_TTL_MS = 10 * 60 * 1000;
const OLLAMA_TAGS_TTL_MS = 5 * 60 * 1000;
const MAX_POLISH_CACHE = 300;
const CHUNK_SIZE = 5;
const MAX_BATCH_SIZE = 24;
const POLISH_TIMEOUT_MS = 18000;

let installedModelsCache = { names: [], expiresAt: 0 };

async function resolveInstalledOllamaModel(forceReload = false) {
    const preferred = [
        typeof getBalancedModel === 'function' ? getBalancedModel() : '',
        typeof getChatModel === 'function' ? getChatModel() : '',
        'gemma4:e2b-it-qat'
    ].map((m) => String(m || '').trim()).filter((m, i, arr) => m && !/-vl|e4b/i.test(m) && arr.indexOf(m) === i);

    const now = Date.now();
    if (forceReload || installedModelsCache.expiresAt <= now) {
        try {
            const tagsRes = await axios.get(`${OLLAMA_HOST}/api/tags`, { timeout: 2500 });
            const names = (tagsRes?.data?.models || [])
                .map((m) => String(m?.name || m?.model || '').trim())
                .filter((n) => n && !/embed|bge-m3|paraphrase-multilingual|-vl|e4b/i.test(n));
            if (names.length > 0) {
                installedModelsCache = { names, expiresAt: now + OLLAMA_TAGS_TTL_MS };
            }
        } catch (_) {}
    }

    const installed = installedModelsCache.names;
    if (installed.length > 0) {
        const norm = (s) => s.replace(/:latest$/i, '');
        for (const cand of preferred) {
            const hit = installed.find((n) => n === cand || norm(n) === norm(cand));
            if (hit) return hit;
        }
        return installed[0];
    }
    return preferred[0] || 'gemma4:e2b-it-qat';
}

function resetInstalledModelsCache() {
    installedModelsCache = { names: [], expiresAt: 0 };
}

const LONG_TREND_MATCH_RE = /\s+(대|vs\.?|versus)\s+/i;
const TRAILING_PARTICLE_RE = /(에서는|으로는|에서도|로부터|부터|까지|에서|으로|에게|처럼|보다|은|는|이|가|을|를|의|에|도|로|와|과)$/;
const BAD_ENDING_RE = /(했다|한다|됐다|된다|이다|맞아|해야|없다|있다|였다|라며|라고|에서|으로|부터)$/;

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

function setCachedPolish(key, entry, ttlMs = POLISH_CACHE_TTL_MS) {
    if (polishCache.size >= MAX_POLISH_CACHE) {
        const oldest = polishCache.keys().next().value;
        if (oldest !== undefined) polishCache.delete(oldest);
    }
    polishCache.set(key, {
        displayTitle: entry?.displayTitle || '',
        searchQuery: entry?.searchQuery || '',
        expiresAt: Date.now() + ttlMs
    });
}

function needsKeywordPolish(item) {
    if (!item || !item.keyword) return false;
    const headline = String(item.articles?.[0]?.title || item.headline || '').trim();
    if (headline.length < 8) return false;

    const kw = String(item.searchQuery || item.keyword).trim();
    if (item.source === 'trends') {
        return kw.length > 14 || LONG_TREND_MATCH_RE.test(kw);
    }
    return true;
}

const POLISH_ECHO_RE = /^(짧은\s*헤드라인|핵심\s*검색어|수도권\s*지하철\s*요금|지하철\s*요금\s*인상|프로야구\s*개막전(\s*예매.*)?)$/;

function sanitizeDisplayTitle(raw, isExcludedFn) {
    let text = decodeHtmlEntities(String(raw || ''))
        .replace(/\[.*?\]|\(.*?\)|【.*?】/g, ' ')
        .replace(/["'‘’“”`·…!?—–•*#:;~]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!text || POLISH_ECHO_RE.test(text)) return '';
    if (text.length > 28) {
        const words = text.split(' ');
        let out = '';
        for (const w of words) {
            const next = out ? `${out} ${w}` : w;
            if (next.length > 28) break;
            out = next;
        }
        text = out.length >= 6 ? out : text.slice(0, 28).trim();
    }

    if (text.length < 5 || text.length > 28) return '';
    if (!/[가-힣A-Za-z]{2,}/.test(text)) return '';
    if (typeof isExcludedFn === 'function' && isExcludedFn(text)) return '';
    return text;
}

function sanitizePolishedKeyword(raw, isExcludedFn) {
    let text = decodeHtmlEntities(String(raw || ''))
        .replace(/\[.*?\]|\(.*?\)|【.*?】/g, ' ')
        .replace(/["'‘’“”`·…!?—–•*#,:;~]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!text || POLISH_ECHO_RE.test(text)) return '';

    const parts = text.split(' ').filter(Boolean);
    if (parts.length > 3) text = parts.slice(0, 3).join(' ');

    if (text.length >= 5 && TRAILING_PARTICLE_RE.test(text)) {
        const trimmed = text.replace(TRAILING_PARTICLE_RE, '').trim();
        if (trimmed.length >= 3) text = trimmed;
    }

    if (text.length < 2 || text.length > 16) return '';
    if (BAD_ENDING_RE.test(text)) return '';
    if (!/[가-힣A-Za-z]{2,}/.test(text)) return '';
    if (typeof isExcludedFn === 'function' && isExcludedFn(text)) return '';

    return text;
}

function applyFallbackDisplayTitles({ topItems = [], categoryItems = {} }) {
    const allItems = [...topItems, ...Object.values(categoryItems || {}).flat()];
    for (const item of allItems) {
        if (!item) continue;
        if (!item.searchQuery) item.searchQuery = item.keyword;
        if (!needsKeywordPolish(item)) continue;
        const headline = String(item.articles?.[0]?.title || item.headline || '').trim();
        const key = makeHeadlineKey(headline);
        const cached = key ? getCachedPolish(key) : null;
        if (cached && cached.displayTitle) {
            item.keyword = cached.displayTitle;
            if (cached.searchQuery) item.searchQuery = cached.searchQuery;
            continue;
        }
        const fallbackTitle = extractCleanDisplayTitle(headline);
        if (fallbackTitle && fallbackTitle.length >= 6) {
            item.keyword = fallbackTitle;
        }
        const hlQuery = extractCleanIssueKeyword(headline);
        if (hlQuery && !headline.includes(String(item.searchQuery || '').split(' ')[0])) {
            item.searchQuery = hlQuery;
        }
    }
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

    const toRow = (id, val) => {
        if (val && typeof val === 'object') {
            return { id: Number(val.id || id), t: val.t || val.title || val.k || '', q: val.q || val.query || val.k || '' };
        }
        return { id: Number(id), t: String(val || ''), q: '' };
    };

    if (Array.isArray(parsed)) return parsed.map((v, i) => toRow(i + 1, v));
    if (parsed && Array.isArray(parsed.items)) return parsed.items.map((v, i) => toRow(i + 1, v));
    if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed).map(([id, val]) => toRow(id, val));
    }
    return [];
}

async function callOllamaPolishChunk(chunk, model) {
    const lines = chunk.map((entry, idx) => (
        `${idx + 1}. ${entry.headline.slice(0, 85)}`
    )).join('\n');

    const exampleObj = chunk.map((_, idx) => `"${idx + 1}":{"t":"짧은 헤드라인","q":"핵심 검색어"}`).join(',');
    const prompt = maskSensitive(
        `아래 한국어 뉴스 제목 ${chunk.length}개에 대해 각각 두 가지를 JSON으로 만들어 주세요.\n` +
        `- t (표시 문구): 포털 실시간 이슈에 보일 자연스러운 간결한 뉴스 헤드라인체 (공백 포함 10~20자, 핵심 인물·사건 완결, 따옴표·기호 금지)\n` +
        `- q (검색어): 통합검색에서 관련 기사가 잘 검색되는 핵심 키워드 (2~3어절, 공백 포함 4~12자)\n` +
        `- 예시: "[속보] 수도권 지하철 요금 다음 달부터 150원 인상" -> {"t":"수도권 지하철 요금 150원 인상","q":"지하철 요금 인상"}\n` +
        `- 예시: "[단독] 프로야구 개막전 예매 시작 5분 만에 매진" -> {"t":"프로야구 개막전 예매 5분 매진","q":"프로야구 개막전"}\n` +
        `- 1번부터 ${chunk.length}번까지 빠짐없이 출력\n\n` +
        `${lines}\n\n` +
        `출력 형식: {${exampleObj}}`
    );

    const isE2b = /e2b/i.test(String(model || ''));
    const startedAt = Date.now();
    try {
        const res = await axios.post(
            `${OLLAMA_HOST}/api/chat`,
            {
                model,
                stream: false,
                think: false,
                keep_alive: isE2b ? '24h' : '10m',
                format: 'json',
                messages: [
                    {
                        role: 'system',
                        content: '당신은 한국 포털 실시간 이슈 편집기입니다. 각 뉴스의 자연스러운 짧은 헤드라인(t)과 검색이 잘 되는 핵심 검색어(q)를 JSON으로만 출력합니다.'
                    },
                    { role: 'user', content: prompt }
                ],
                options: { temperature: 0.15, num_predict: 520, num_ctx: isE2b ? 8192 : 4096 }
            },
            { timeout: POLISH_TIMEOUT_MS }
        );

        const latencyMs = Date.now() - startedAt;
        const rows = parsePolishJsonResponse(res?.data?.message?.content || '');
        return { ok: rows.length > 0, rows, latencyMs, error: rows.length > 0 ? '' : 'empty_json_items' };
    } catch (err) {
        const latencyMs = Date.now() - startedAt;
        const errMsg = String(err?.code || err?.response?.status || err?.message || 'ollama_error').slice(0, 80);
        return { ok: false, rows: [], latencyMs, error: errMsg };
    }
}

async function polishTrendingKeywords({ topItems = [], categoryItems = {}, resolveModel, isExcludedFn }) {
    applyFallbackDisplayTitles({ topItems, categoryItems });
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
            if (cached.displayTitle) item.keyword = cached.displayTitle;
            if (cached.searchQuery) item.searchQuery = cached.searchQuery;
            continue;
        }
        if (!pendingMap.has(key) && pendingMap.size < MAX_BATCH_SIZE) {
            pendingMap.set(key, { key, headline, category: item.category || '이슈' });
        }
    }

    const batch = [...pendingMap.values()];
    if (batch.length === 0) return { applied: 0, batchSize: 0 };

    const model = typeof resolveModel === 'function' ? await resolveModel() : 'gemma4:e2b-it-qat';
    const resolvedMap = new Map();
    let totalLatencyMs = 0;
    let lastError = '';

    for (let offset = 0; offset < batch.length; offset += CHUNK_SIZE) {
        const chunk = batch.slice(offset, offset + CHUNK_SIZE);
        const result = await callOllamaPolishChunk(chunk, model);
        totalLatencyMs += result.latencyMs;
        if (!result.ok && result.error) lastError = result.error;
        if (result.ok) {
            for (const row of result.rows) {
                const idx = Number(row?.id) - 1;
                if (!Number.isInteger(idx) || idx < 0 || idx >= chunk.length) continue;
                const displayTitle = sanitizeDisplayTitle(row?.t || '', isExcludedFn);
                const searchQuery = sanitizePolishedKeyword(row?.q || '', isExcludedFn);
                if (!displayTitle && !searchQuery) continue;
                resolvedMap.set(chunk[idx].key, { displayTitle, searchQuery });
            }
        }
    }

    try {
        recordAiAuditLog({
            user: { username: 'system', role: 'admin' },
            requestType: 'trending_keyword_polish',
            routedMode: 'search_local',
            model,
            toolsUsed: ['trending_keyword_polish'],
            prompt: `이슈 키워드 정리 (${resolvedMap.size}/${batch.length}건${resolvedMap.size > 0 ? '' : `, ${lastError || 'no_valid_keywords'}`})`,
            durationMs: totalLatencyMs,
            status: resolvedMap.size > 0 ? 'SUCCESS' : 'ERROR'
        });
    } catch (_) {}

    for (const entry of batch) {
        const polished = resolvedMap.get(entry.key);
        if (polished && (polished.displayTitle || polished.searchQuery)) {
            setCachedPolish(entry.key, polished, POLISH_CACHE_TTL_MS);
        } else {
            setCachedPolish(entry.key, { displayTitle: '', searchQuery: '' }, POLISH_FAIL_TTL_MS);
        }
    }

    let applied = 0;
    for (const item of allItems) {
        if (!needsKeywordPolish(item)) continue;
        const key = makeHeadlineKey(item.articles?.[0]?.title || item.headline || '');
        const polished = resolvedMap.get(key);
        if (polished) {
            if (polished.displayTitle) item.keyword = polished.displayTitle;
            if (polished.searchQuery) item.searchQuery = polished.searchQuery;
            applied += 1;
        }
    }

    polishStats = {
        lastAt: new Date().toISOString(),
        lastModel: model,
        lastLatencyMs: totalLatencyMs,
        lastBatchSize: batch.length,
        lastAppliedCount: applied,
        lastError: resolvedMap.size > 0 ? '' : lastError
    };

    return { applied, batchSize: batch.length, model, latencyMs: totalLatencyMs };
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
    resolveInstalledOllamaModel,
    resetInstalledModelsCache,
    needsKeywordPolish,
    sanitizeDisplayTitle,
    sanitizePolishedKeyword,
    applyFallbackDisplayTitles,
    polishTrendingKeywords,
    clearKeywordPolishCache,
    getKeywordPolishStats
};
