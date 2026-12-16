/**
 * 🧠 로컬 Ollama 시맨틱 임베딩 클라이언트 (semanticEmbeddingClient.service.js)
 * - 4GB VRAM 상주 모델(gemma4:e2b) 무간섭을 위해 CPU 전용(num_gpu: 0)으로 임베딩 수행
 * - 설치된 다국어/한국어 임베딩 모델 자동 감지 (OLLAMA_EMBED_MODEL 우선)
 * - Ollama 오프라인·미설치 시 null 반환으로 기존 FTS5/SQLite 검색 무중단 폴백
 * - [규칙 3] 500줄 이하 모듈화
 */

const { OLLAMA_HOST } = require('../aiModelRouter.service');

const PREFERRED_EMBED_MODELS = [
    'snowflake-arctic-embed2',
    'embeddinggemma',
    'qwen3-embedding',
    'bge-m3',
    'nomic-embed-text',
    'mxbai-embed-large',
    'paraphrase-multilingual'
];

const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_INPUT_CHARS = 1600;

let cachedModel = null;
let cachedAt = 0;

function normalizeL2(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const vec = new Float32Array(arr.length);
    let normSq = 0;
    for (let i = 0; i < arr.length; i += 1) {
        const v = Number(arr[i]) || 0;
        vec[i] = v;
        normSq += v * v;
    }
    const norm = Math.sqrt(normSq);
    if (!Number.isFinite(norm) || norm <= 1e-12) return null;
    for (let i = 0; i < vec.length; i += 1) {
        vec[i] /= norm;
    }
    return vec;
}

function formatInputForModel(modelName, text, isQuery = false) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_INPUT_CHARS);
    if (!clean) return '';
    const lower = String(modelName || '').toLowerCase();
    // Snowflake Arctic Embed 2 공식 검색 쿼리 프리픽스
    if (isQuery && lower.includes('snowflake-arctic-embed')) {
        return `query: ${clean}`;
    }
    if (isQuery && lower.includes('nomic-embed')) {
        return `search_query: ${clean}`;
    }
    if (!isQuery && lower.includes('nomic-embed')) {
        return `search_document: ${clean}`;
    }
    return clean;
}

async function resolveEmbedModel(forceRefresh = false) {
    const envModel = (process.env.OLLAMA_EMBED_MODEL || '').trim();
    if (envModel) return envModel;

    const now = Date.now();
    if (!forceRefresh && cachedModel !== null && now - cachedAt < MODEL_CACHE_TTL_MS) {
        return cachedModel || null;
    }

    if (!OLLAMA_HOST || typeof fetch !== 'function') {
        cachedModel = '';
        cachedAt = now;
        return null;
    }

    try {
        const res = await fetch(new URL('/api/tags', OLLAMA_HOST), {
            signal: AbortSignal.timeout(2500)
        });
        if (!res.ok) throw new Error(`HTTP_${res.status}`);
        const data = await res.json();
        const names = (data.models || []).map((m) => String(m.name || m.model || '')).filter(Boolean);

        let found = '';
        for (const pref of PREFERRED_EMBED_MODELS) {
            const match = names.find((n) => {
                const base = n.toLowerCase();
                return base === pref || base.startsWith(`${pref}:`);
            });
            if (match) {
                found = match;
                break;
            }
        }
        cachedModel = found;
        cachedAt = now;
        return found || null;
    } catch (_) {
        cachedAt = now;
        return cachedModel || null;
    }
}

/**
 * 🔢 단일 텍스트 임베딩 생성 (L2 정규화된 Float32Array 반환)
 */
async function embedText(text, { isQuery = false, timeoutMs = 4500, model = null } = {}) {
    const targetModel = model || await resolveEmbedModel();
    if (!targetModel) return null;

    const formatted = formatInputForModel(targetModel, text, isQuery);
    if (!formatted) return null;

    try {
        const res = await fetch(new URL('/api/embed', OLLAMA_HOST), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: targetModel,
                input: formatted,
                keep_alive: '15m',
                options: { num_gpu: 0 }
            }),
            signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) return null;
        const data = await res.json();
        const rawVec = Array.isArray(data.embeddings) ? data.embeddings[0] : data.embedding;
        const vector = normalizeL2(rawVec);
        if (!vector) return null;
        return { model: targetModel, vector, dims: vector.length };
    } catch (_) {
        return null;
    }
}

function getCachedEmbedModelName() {
    return (process.env.OLLAMA_EMBED_MODEL || '').trim() || cachedModel || null;
}

function clearEmbedModelCache() {
    cachedModel = null;
    cachedAt = 0;
}

function vectorToBlob(vec) {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function dotProductBlob(queryVec, blob, dims) {
    if (!blob || blob.byteLength < dims * 4 || queryVec.length !== dims) return -1;
    const view = new Float32Array(blob.buffer, blob.byteOffset, dims);
    let sum = 0;
    for (let i = 0; i < dims; i += 1) {
        sum += queryVec[i] * view[i];
    }
    return sum;
}

function stripMarkup(str) {
    return String(str || '').replace(/<[^>]+>/g, ' ').replace(/[#*`>|]/g, ' ').replace(/\s+/g, ' ').trim();
}

function mergeSemanticIntoInternalResults(semanticHits, { memos, savedClips, wiki, hasWiki }) {
    let semanticAdded = 0;
    if (!Array.isArray(semanticHits) || semanticHits.length === 0) return 0;
    const memoIds = new Set(memos.map((m) => String(m.id)));
    const clipIds = new Set(savedClips.map((c) => String(c.id)));
    const wikiKeys = new Set(wiki.map((w) => String(w.slug || w.id || w.title)));

    for (const hit of semanticHits) {
        if (hit.sourceType === 'memo' && !memoIds.has(String(hit.id)) && memos.length < 10) {
            memoIds.add(String(hit.id));
            memos.push({
                id: hit.id, title: hit.title, content: hit.content || hit.snippet,
                category: hit.category || '일반', is_pinned: hit.is_pinned || 0,
                updated_at: hit.updated_at, url: hit.url, semanticMatch: true, similarity: hit.similarity
            });
            semanticAdded += 1;
        } else if (hit.sourceType === 'clip' && !clipIds.has(String(hit.id)) && savedClips.length < 10) {
            clipIds.add(String(hit.id));
            savedClips.push({
                id: hit.id, title: hit.title, snippet: hit.snippet, url: hit.url,
                site_name: hit.site_name || '', thumbnail_url: hit.thumbnail_url || null,
                ai_category: hit.ai_category || '기타', ai_tags: hit.ai_tags || [],
                created_at: hit.created_at, semanticMatch: true, similarity: hit.similarity
            });
            semanticAdded += 1;
        } else if (hit.sourceType === 'wiki' && hasWiki) {
            const wk = String(hit.slug || hit.id || hit.title);
            if (!wikiKeys.has(wk) && wiki.length < 10) {
                wikiKeys.add(wk);
                wiki.push({
                    id: hit.id, slug: hit.slug, title: hit.title, excerpt: hit.snippet,
                    category: hit.category || '생활', url: hit.url, semanticMatch: true, similarity: hit.similarity
                });
                semanticAdded += 1;
            }
        }
    }
    return semanticAdded;
}

module.exports = {
    PREFERRED_EMBED_MODELS,
    resolveEmbedModel,
    embedText,
    normalizeL2,
    getCachedEmbedModelName,
    clearEmbedModelCache,
    vectorToBlob,
    dotProductBlob,
    stripMarkup,
    mergeSemanticIntoInternalResults
};
