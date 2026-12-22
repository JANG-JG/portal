/**
 * 🔍 JG 통합 검색 - Meilisearch HTTP 클라이언트 (meiliClient.service.js)
 * - 보조 서버(HP15:7700) Meilisearch 연동, 500ms 초고속 타임아웃 & 무중단 페일오버
 * - 단일 통합 인덱스(jg_unified_v1) 관리 및 자동 수집 문서 10만 건 회전 상한 유지
 */

const INDEX_NAME = 'jg_unified_v1';
const SEARCH_TIMEOUT_MS = 500;
const WRITE_TIMEOUT_MS = 4000;
const HEALTH_TIMEOUT_MS = 1200;
const MAX_AUTO_DOCS_CAP = 100000;

let indexConfigured = false;
let lastHealthState = { online: false, checkedAt: 0, error: null };

function getConfig() {
    const rawUrl = String(process.env.MEILI_URL || 'http://192.168.50.75:7700').trim().replace(/\/+$/, '');
    const masterKey = String(process.env.MEILI_MASTER_KEY || '').trim();
    return { baseUrl: rawUrl, masterKey, configured: Boolean(rawUrl && masterKey) };
}

async function meiliRequest(path, options = {}, timeoutMs = WRITE_TIMEOUT_MS) {
    const { baseUrl, masterKey, configured } = getConfig();
    if (!configured) {
        return { ok: false, status: 0, offline: true, error: 'MEILI_MASTER_KEY 미설정' };
    }
    const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${masterKey}`,
        ...(options.headers || {})
    };
    try {
        const res = await fetch(`${baseUrl}${path}`, {
            method: options.method || 'GET',
            headers,
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
            signal: AbortSignal.timeout(timeoutMs)
        });
        let data = null;
        const text = await res.text();
        if (text) {
            try { data = JSON.parse(text); } catch (_) { data = { raw: text }; }
        }
        return { ok: res.ok, status: res.status, data, offline: false };
    } catch (err) {
        const msg = err && err.name === 'TimeoutError' ? 'timeout' : (err && err.message ? err.message : 'network_error');
        indexConfigured = false;
        return { ok: false, status: 0, offline: true, error: msg };
    }
}

async function checkHealth(force = false) {
    const now = Date.now();
    if (!force && now - lastHealthState.checkedAt < 5000) {
        return lastHealthState;
    }
    const res = await meiliRequest('/health', { method: 'GET' }, HEALTH_TIMEOUT_MS);
    const online = Boolean(res.ok && res.data && res.data.status === 'available');
    lastHealthState = {
        online,
        checkedAt: now,
        error: online ? null : (res.error || `HTTP ${res.status}`)
    };
    return lastHealthState;
}

async function ensureIndexReady() {
    if (indexConfigured) return true;
    const { configured } = getConfig();
    if (!configured) return false;

    const existing = await meiliRequest(`/indexes/${INDEX_NAME}`, { method: 'GET' }, HEALTH_TIMEOUT_MS);
    if (existing.offline) return false;

    if (existing.status === 404) {
        const created = await meiliRequest('/indexes', {
            method: 'POST',
            body: { uid: INDEX_NAME, primaryKey: 'id' }
        }, WRITE_TIMEOUT_MS);
        if (!created.ok && created.status !== 409) return false;
    }

    const settingsRes = await meiliRequest(`/indexes/${INDEX_NAME}/settings`, {
        method: 'PATCH',
        body: {
            searchableAttributes: ['title', 'summary', 'body_preview', 'site_name', 'category', 'tags', 'url'],
            filterableAttributes: ['doc_type', 'owner_scope', 'category', 'seed_id', 'created_ts'],
            sortableAttributes: ['created_ts'],
            displayedAttributes: [
                'id', 'doc_type', 'source_id', 'owner_scope', 'title',
                'summary', 'url', 'site_name', 'category', 'image_url', 'created_ts'
            ],
            typoTolerance: {
                enabled: true,
                minWordSizeForTypos: { oneTypo: 3, twoTypos: 7 }
            }
        }
    }, WRITE_TIMEOUT_MS);

    if (settingsRes.ok) {
        indexConfigured = true;
        return true;
    }
    return false;
}

async function searchUnified(query, { filter = '', limit = 20, offset = 0 } = {}) {
    const q = String(query || '').trim();
    if (!q) return { ok: false, hits: [], offline: false };
    const { configured } = getConfig();
    if (!configured) return { ok: false, hits: [], offline: true };

    const body = { q, limit, offset };
    if (filter) body.filter = filter;

    const res = await meiliRequest(`/indexes/${INDEX_NAME}/search`, {
        method: 'POST',
        body
    }, SEARCH_TIMEOUT_MS);

    if (!res.ok || !res.data) {
        return {
            ok: false,
            hits: [],
            offline: Boolean(res.offline),
            error: res.error || `HTTP ${res.status}`
        };
    }

    return {
        ok: true,
        hits: Array.isArray(res.data.hits) ? res.data.hits : [],
        estimatedTotalHits: Number(res.data.estimatedTotalHits || 0),
        processingTimeMs: Number(res.data.processingTimeMs || 0),
        offline: false
    };
}

async function upsertDocuments(docs) {
    if (!Array.isArray(docs) || docs.length === 0) return { ok: true, count: 0 };
    const ready = await ensureIndexReady();
    if (!ready) return { ok: false, offline: true, count: 0 };

    let sent = 0;
    for (let i = 0; i < docs.length; i += 200) {
        const chunk = docs.slice(i, i + 200);
        const res = await meiliRequest(`/indexes/${INDEX_NAME}/documents?primaryKey=id`, {
            method: 'POST',
            body: chunk
        }, WRITE_TIMEOUT_MS);
        if (!res.ok) {
            return { ok: false, offline: Boolean(res.offline), count: sent, error: res.error || `HTTP ${res.status}` };
        }
        sent += chunk.length;
    }
    return { ok: true, count: sent };
}

async function deleteDocuments(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return { ok: true, count: 0 };
    const { configured } = getConfig();
    if (!configured) return { ok: false, offline: true, count: 0 };

    const res = await meiliRequest(`/indexes/${INDEX_NAME}/documents/delete-batch`, {
        method: 'POST',
        body: ids
    }, WRITE_TIMEOUT_MS);
    return { ok: res.ok, offline: Boolean(res.offline), error: res.error };
}

async function deleteByFilter(filter) {
    if (!filter) return { ok: false };
    const { configured } = getConfig();
    if (!configured) return { ok: false, offline: true };

    const res = await meiliRequest(`/indexes/${INDEX_NAME}/documents/delete`, {
        method: 'POST',
        body: { filter }
    }, WRITE_TIMEOUT_MS);
    return { ok: res.ok, offline: Boolean(res.offline), error: res.error };
}

async function getStats() {
    const { baseUrl, configured } = getConfig();
    if (!configured) {
        return { configured: false, online: false, baseUrl, indexName: INDEX_NAME, totalDocuments: 0, byType: {} };
    }
    const health = await checkHealth(true);
    if (!health.online) {
        return {
            configured: true,
            online: false,
            baseUrl,
            indexName: INDEX_NAME,
            error: health.error,
            totalDocuments: 0,
            byType: {}
        };
    }
    const res = await meiliRequest(`/indexes/${INDEX_NAME}/stats`, { method: 'GET' }, HEALTH_TIMEOUT_MS);
    if (!res.ok || !res.data) {
        return {
            configured: true,
            online: true,
            baseUrl,
            indexName: INDEX_NAME,
            totalDocuments: 0,
            byType: {},
            error: res.error || `HTTP ${res.status}`
        };
    }

    const byType = {};
    for (const dt of ['bot_doc', 'news_article', 'wiki_page', 'saved_clip']) {
        const countRes = await meiliRequest(`/indexes/${INDEX_NAME}/search`, {
            method: 'POST',
            body: { q: '', filter: `doc_type = "${dt}"`, limit: 0 }
        }, HEALTH_TIMEOUT_MS);
        byType[dt] = countRes.ok && countRes.data ? Number(countRes.data.estimatedTotalHits || 0) : 0;
    }

    return {
        configured: true,
        online: true,
        baseUrl,
        indexName: INDEX_NAME,
        totalDocuments: Number(res.data.numberOfDocuments || 0),
        isIndexing: Boolean(res.data.isIndexing),
        byType
    };
}

/**
 * 자동 수집 문서(bot_doc + news_article)만 최대 maxAutoDocs 건 유지.
 * saved_clip, wiki_page 등 영구 보존 문서는 절대 삭제하지 않음.
 */
async function enforceAutoDocCap(maxAutoDocs = MAX_AUTO_DOCS_CAP) {
    const { configured } = getConfig();
    if (!configured) return { checked: false, deleted: 0 };

    const countRes = await meiliRequest(`/indexes/${INDEX_NAME}/search`, {
        method: 'POST',
        body: { q: '', filter: 'doc_type IN ["bot_doc", "news_article"]', limit: 0 }
    }, HEALTH_TIMEOUT_MS);
    if (!countRes.ok || !countRes.data) return { checked: false, deleted: 0 };

    const totalAuto = Number(countRes.data.estimatedTotalHits || 0);
    if (totalAuto <= maxAutoDocs) return { checked: true, totalAuto, deleted: 0 };

    const excess = Math.min(totalAuto - maxAutoDocs, 5000);
    const oldRes = await meiliRequest(`/indexes/${INDEX_NAME}/search`, {
        method: 'POST',
        body: {
            q: '',
            filter: 'doc_type IN ["bot_doc", "news_article"]',
            sort: ['created_ts:asc'],
            attributesToRetrieve: ['id'],
            limit: excess
        }
    }, WRITE_TIMEOUT_MS);

    const ids = oldRes.ok && oldRes.data && Array.isArray(oldRes.data.hits)
        ? oldRes.data.hits.map(h => h.id).filter(Boolean)
        : [];
    if (ids.length === 0) return { checked: true, totalAuto, deleted: 0 };

    const delRes = await deleteDocuments(ids);
    return { checked: true, totalAuto, deleted: delRes.ok ? ids.length : 0 };
}

async function searchMeiliUnified(rawQuery, perm = {}) {
    if (!getConfig().configured) return null;
    const scopes = ['"public"'];
    if (perm.userId) {
        const safeUid = String(perm.userId).replace(/[^a-zA-Z0-9._@-]/g, '');
        if (safeUid) scopes.push(`"user:${safeUid}"`);
    }
    if (perm.hasNews) scopes.push('"service:news"');
    if (perm.hasWiki) scopes.push('"service:wiki"');

    const res = await searchUnified(rawQuery, {
        filter: `owner_scope IN [${scopes.join(', ')}]`,
        limit: 32
    });
    if (!res.ok || !Array.isArray(res.hits) || res.hits.length === 0) return null;

    const news = [];
    const wiki = [];
    const savedClips = [];
    const botDocs = [];

    for (const h of res.hits) {
        const tsMs = h.created_ts ? Number(h.created_ts) * 1000 : Date.now();
        if (h.doc_type === 'news_article' && perm.hasNews && news.length < 10) {
            news.push({
                id: h.source_id || h.id,
                date: new Date(tsMs).toISOString().slice(0, 10),
                category_name: h.category || '뉴스',
                title: h.title || '',
                link: h.url || '',
                media_name: h.site_name || '',
                summary: h.summary || '',
                published_at: new Date(tsMs).toISOString()
            });
        } else if (h.doc_type === 'wiki_page' && perm.hasWiki && wiki.length < 8) {
            const slugMatch = String(h.url || '').match(/\/(?:wiki|page)\/([^/?#]+)/);
            wiki.push({
                title: h.title || '',
                slug: slugMatch ? decodeURIComponent(slugMatch[1]) : '',
                category: h.category || '생활',
                excerpt: h.summary || '',
                url: h.url || 'https://j-jg.cc/wiki'
            });
        } else if (h.doc_type === 'saved_clip' && perm.userId && savedClips.length < 8) {
            savedClips.push({
                id: h.source_id || h.id,
                url: h.url || '',
                title: h.title || '',
                snippet: h.summary || '',
                thumbnail_url: h.image_url || null,
                site_name: h.site_name || '',
                category: h.category || 'web',
                created_at: tsMs
            });
        } else if (h.doc_type === 'bot_doc' && botDocs.length < 8) {
            botDocs.push({
                id: h.source_id || h.id,
                url: h.url || '',
                title: h.title || '',
                snippet: h.summary || '',
                og_image: h.image_url || null,
                site_name: h.site_name || '',
                crawled_at: tsMs
            });
        }
    }

    return { news, wiki, savedClips, botDocs, processingTimeMs: res.processingTimeMs || 0 };
}

module.exports = {
    INDEX_NAME,
    MAX_AUTO_DOCS_CAP,
    getConfig,
    checkHealth,
    ensureIndexReady,
    searchUnified,
    searchMeiliUnified,
    upsertDocuments,
    deleteDocuments,
    deleteByFilter,
    getStats,
    enforceAutoDocCap
};
