/**
 * ✨ JG 포털 - 실시간 이슈 키워드 로컬 AI 일괄 다듬기 (trendingKeywordPolisher.service.js)
 * - 뉴스 헤드라인에서 기계적으로 잘린 키워드와 긴 경기명을 자연스러운 2~3어절 한국어 이슈 구로 정제
 * - '지예은', '이영지' 등 짧은 구글 트렌드 키워드는 원본 유지
 * - 대표 기사 제목 기준 2시간 증분 캐시: 10분 갱신 시 새로 등장한 기사만 1회 일괄 호출
 */

const axios = require('axios');
const { OLLAMA_HOST, getChatModel, getBalancedModel } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { decodeHtmlEntities } = require('./trendingCollector.service');

const POLISH_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const POLISH_FAIL_TTL_MS = 10 * 60 * 1000;
const OLLAMA_TAGS_TTL_MS = 5 * 60 * 1000;
const MAX_POLISH_CACHE = 300;
const CHUNK_SIZE = 8;
const MAX_BATCH_SIZE = 24;
const POLISH_TIMEOUT_MS = 18000;

let installedModelsCache = { names: [], expiresAt: 0 };

async function resolveInstalledOllamaModel(forceReload = false) {
    const preferred = [
        typeof getBalancedModel === 'function' ? getBalancedModel() : '',
        typeof getChatModel === 'function' ? getChatModel() : '',
        'gemma4:e2b-it-qat',
        'gemma4:e4b-it-qat',
        'qwen3-vl:2b-instruct'
    ].map((m) => String(m || '').trim()).filter((m, i, arr) => m && arr.indexOf(m) === i);

    const now = Date.now();
    if (forceReload || installedModelsCache.expiresAt <= now) {
        try {
            const tagsRes = await axios.get(`${OLLAMA_HOST}/api/tags`, { timeout: 2500 });
            const names = (tagsRes?.data?.models || [])
                .map((m) => String(m?.name || m?.model || '').trim())
                .filter((n) => n && !/embed|bge-m3|paraphrase-multilingual/i.test(n));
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

async function callOllamaPolishChunk(chunk, model) {
    const lines = chunk.map((entry, idx) => (
        `${idx + 1}. ${entry.headline.slice(0, 85)}`
    )).join('\n');

    const exampleObj = chunk.map((_, idx) => `"${idx + 1}":"키워드"`).join(',');
    const prompt = maskSensitive(
        `아래 한국어 뉴스 제목 ${chunk.length}개를 각각 포털 실시간 이슈 키워드(2~3어절 한국어 명사구, 공백 포함 6~16자)로 바꿔 JSON으로 답하세요.\n` +
        `필수 규칙:\n` +
        `- 제목의 핵심 고유명사(인물·지역·기관·제품·팀명)와 사건을 함께 담기\n` +
        `- 조사(은/는/이/가/을/를/의/에/에서/부터)나 서술어(~다/~했다)로 끝내지 말기\n` +
        `- 예시: "강원 산지에 무거운 습설 최대 30cm" -> "강원 산지 폭설", "GTA VI의 기록적인 판매 실적" -> "GTA VI 판매 실적"\n` +
        `- 1번부터 ${chunk.length}번까지 모두 빠짐없이 출력\n\n` +
        `${lines}\n\n` +
        `출력 형식: {${exampleObj}}`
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
                        content: '당신은 한국 포털 실시간 이슈 키워드 편집기입니다. 핵심 고유명사와 사건을 살린 2~3어절 명사구만 JSON으로 출력합니다.'
                    },
                    { role: 'user', content: prompt }
                ],
                options: { temperature: 0.15, num_predict: 360 }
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
                const clean = sanitizePolishedKeyword(row?.k || row?.keyword || '', isExcludedFn);
                if (!clean) continue;
                resolvedMap.set(chunk[idx].key, clean);
            }
        }
    }

    try {
        recordAiAuditLog({
            feature: 'trending_keyword_polish',
            model,
            latencyMs: totalLatencyMs,
            status: resolvedMap.size > 0 ? 'ok' : 'error',
            error: resolvedMap.size > 0 ? '' : (lastError || 'no_valid_keywords')
        });
    } catch (_) {}

    for (const entry of batch) {
        const polished = resolvedMap.get(entry.key) || '';
        if (polished) {
            setCachedPolish(entry.key, polished, POLISH_CACHE_TTL_MS);
        } else {
            setCachedPolish(entry.key, '', POLISH_FAIL_TTL_MS);
        }
    }

    let applied = 0;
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
    sanitizePolishedKeyword,
    polishTrendingKeywords,
    clearKeywordPolishCache,
    getKeywordPolishStats
};
