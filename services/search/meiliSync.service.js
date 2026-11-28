/**
 * 🔄 JG 통합 검색 - Meilisearch 실시간 미러링 & 증분 동기화 (meiliSync.service.js)
 * - 대상: bot_doc (webbot.db), saved_clip (portal.db), news_article (briefing.db), wiki_page (wiki.db)
 * - 보안 원칙: 암호화된 개인 메모·일정·건강·자산 데이터는 절대 외부 인덱스(HP15)로 전송하지 않음
 */

const { newsDb, wikiDb } = require('../db');
const { portalAll, botAll } = require('./webBotDb.service');
const meiliClient = require('./meiliClient.service');

const MAX_RETRY_QUEUE = 500;
const SYNC_INTERVAL_MS = 10 * 60 * 1000;

const retryUpsertMap = new Map();
const retryDeleteSet = new Set();

const syncState = {
    lastBotId: 0,
    lastNewsId: 0,
    lastSyncAt: null,
    lastSyncResult: null,
    isSyncing: false,
    schedulerStarted: false
};

function toTimestampSec(dateVal) {
    if (!dateVal) return Math.floor(Date.now() / 1000);
    if (typeof dateVal === 'number') {
        return dateVal > 1e12 ? Math.floor(dateVal / 1000) : Math.floor(dateVal);
    }
    const asNum = Number(dateVal);
    if (Number.isFinite(asNum) && asNum > 1e9) {
        return asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
    }
    const ms = Date.parse(dateVal);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(Date.now() / 1000);
}

function stripMarkdown(md) {
    return String(md || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*_`~\[\]()!-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeBotDoc(row) {
    if (!row || !row.id) return null;
    const body = String(row.body_text || '');
    return {
        id: `bot_${row.id}`,
        doc_type: 'bot_doc',
        source_id: Number(row.id),
        owner_scope: 'public',
        title: String(row.title || '').slice(0, 300),
        summary: String(row.snippet || body.slice(0, 260)).slice(0, 400),
        body_preview: body.slice(0, 1200),
        url: String(row.url || ''),
        site_name: String(row.site_name || ''),
        category: String(row.category || '웹문서'),
        image_url: String(row.og_image || ''),
        seed_id: row.seed_id ? Number(row.seed_id) : 0,
        tags: '',
        created_ts: toTimestampSec(row.crawled_at || row.published_at)
    };
}

function normalizeSavedClip(row) {
    if (!row || !row.id || !row.user_id) return null;
    const body = String(row.body_text || '');
    return {
        id: `clip_${row.id}`,
        doc_type: 'saved_clip',
        source_id: Number(row.id),
        owner_scope: `user:${row.user_id}`,
        title: String(row.title || '').slice(0, 300),
        summary: String(row.snippet || body.slice(0, 260)).slice(0, 400),
        body_preview: body.slice(0, 1000),
        url: String(row.url || ''),
        site_name: String(row.site_name || ''),
        category: String(row.category || 'web'),
        image_url: String(row.thumbnail_url || ''),
        seed_id: 0,
        tags: String(row.category || ''),
        created_ts: toTimestampSec(row.created_at)
    };
}

function normalizeNewsArticle(row) {
    if (!row || !row.id) return null;
    return {
        id: `news_${row.id}`,
        doc_type: 'news_article',
        source_id: Number(row.id),
        owner_scope: 'service:news',
        title: String(row.title || '').slice(0, 300),
        summary: String(row.summary || '').slice(0, 400),
        body_preview: String(row.summary || '').slice(0, 800),
        url: String(row.link || ''),
        site_name: String(row.media_name || ''),
        category: String(row.category_name || '뉴스'),
        image_url: '',
        seed_id: 0,
        tags: String(row.category_name || ''),
        created_ts: toTimestampSec(row.published_at || row.date)
    };
}

function normalizeWikiPage(row) {
    if (!row || !row.id) return null;
    const plain = stripMarkdown(row.content_md);
    return {
        id: `wiki_${row.id}`,
        doc_type: 'wiki_page',
        source_id: Number(row.id),
        owner_scope: 'service:wiki',
        title: String(row.title || '').slice(0, 300),
        summary: plain.slice(0, 260),
        body_preview: plain.slice(0, 1200),
        url: `https://wiki.j-jg.cc/page/${encodeURIComponent(row.slug || '')}`,
        site_name: '가족 위키',
        category: String(row.category || '생활'),
        image_url: '',
        seed_id: 0,
        tags: String(row.category || ''),
        created_ts: toTimestampSec(row.updated_at)
    };
}

function enqueueUpsert(doc) {
    if (!doc || !doc.id) return;
    if (retryUpsertMap.size >= MAX_RETRY_QUEUE) {
        const firstKey = retryUpsertMap.keys().next().value;
        if (firstKey) retryUpsertMap.delete(firstKey);
    }
    retryDeleteSet.delete(doc.id);
    retryUpsertMap.set(doc.id, doc);
}

function enqueueDelete(docId) {
    if (!docId) return;
    retryUpsertMap.delete(docId);
    if (retryDeleteSet.size >= MAX_RETRY_QUEUE) {
        const firstKey = retryDeleteSet.values().next().value;
        if (firstKey) retryDeleteSet.delete(firstKey);
    }
    retryDeleteSet.add(docId);
}

async function mirrorUpsert(doc) {
    if (!doc || !meiliClient.getConfig().configured) return;
    try {
        const res = await meiliClient.upsertDocuments([doc]);
        if (!res.ok) enqueueUpsert(doc);
    } catch (_) {
        enqueueUpsert(doc);
    }
}

async function mirrorDelete(docId) {
    if (!docId || !meiliClient.getConfig().configured) return;
    try {
        const res = await meiliClient.deleteDocuments([docId]);
        if (!res.ok) enqueueDelete(docId);
    } catch (_) {
        enqueueDelete(docId);
    }
}

function syncBotDoc(row) {
    const doc = normalizeBotDoc(row);
    if (doc) setImmediate(() => mirrorUpsert(doc));
}

function syncSavedClip(row) {
    const doc = normalizeSavedClip(row);
    if (doc) setImmediate(() => mirrorUpsert(doc));
}

function deleteBotDocFromMeili(id) {
    if (id) setImmediate(() => mirrorDelete(`bot_${id}`));
}

function deleteSavedClipFromMeili(id) {
    if (id) setImmediate(() => mirrorDelete(`clip_${id}`));
}

async function purgeBotDocsFromMeili(mode = 'all', cutoffIso = null) {
    if (!meiliClient.getConfig().configured) return;
    if (mode === 'all') {
        await meiliClient.deleteByFilter('doc_type = "bot_doc"');
        syncState.lastBotId = 0;
    } else if (cutoffIso) {
        const ts = toTimestampSec(cutoffIso);
        await meiliClient.deleteByFilter(`doc_type = "bot_doc" AND created_ts < ${ts}`);
    }
}

function queryDbAll(dbInst, sql, params = []) {
    return new Promise((resolve) => {
        if (!dbInst) return resolve([]);
        dbInst.all(sql, params, (err, rows) => resolve(err || !rows ? [] : rows));
    });
}

async function flushRetryQueues() {
    let flushed = 0;
    if (retryDeleteSet.size > 0) {
        const delIds = Array.from(retryDeleteSet);
        const res = await meiliClient.deleteDocuments(delIds);
        if (res.ok) {
            delIds.forEach(id => retryDeleteSet.delete(id));
            flushed += delIds.length;
        }
    }
    if (retryUpsertMap.size > 0) {
        const docs = Array.from(retryUpsertMap.values());
        const res = await meiliClient.upsertDocuments(docs);
        if (res.ok) {
            docs.forEach(d => retryUpsertMap.delete(d.id));
            flushed += docs.length;
        }
    }
    return flushed;
}

async function syncAllSources({ fullReindex = false } = {}) {
    if (syncState.isSyncing) return { skipped: true, reason: 'already_running' };
    if (!meiliClient.getConfig().configured) return { skipped: true, reason: 'not_configured' };

    const health = await meiliClient.checkHealth(true);
    if (!health.online) return { skipped: true, reason: 'offline', error: health.error };

    syncState.isSyncing = true;
    const summary = { flushed: 0, botDocs: 0, savedClips: 0, newsArticles: 0, wikiPages: 0, capDeleted: 0 };
    try {
        summary.flushed = await flushRetryQueues();

        const botSinceId = fullReindex ? 0 : syncState.lastBotId;
        const botRows = await botAll(
            `SELECT id, url, title, snippet, body_text, og_image, site_name, seed_id, published_at, crawled_at
             FROM webbot_documents WHERE id > ? ORDER BY id ASC LIMIT 500`,
            [botSinceId]
        );
        if (botRows.length > 0) {
            const docs = botRows.map(normalizeBotDoc).filter(Boolean);
            const res = await meiliClient.upsertDocuments(docs);
            if (res.ok) {
                summary.botDocs = docs.length;
                syncState.lastBotId = Number(botRows[botRows.length - 1].id);
            }
        }

        const newsSinceId = fullReindex ? 0 : syncState.lastNewsId;
        const newsRows = await queryDbAll(
            newsDb,
            `SELECT id, date, category_name, title, link, media_name, summary, published_at
             FROM news_articles WHERE id > ? ORDER BY id ASC LIMIT 500`,
            [newsSinceId]
        );
        if (newsRows.length > 0) {
            const docs = newsRows.map(normalizeNewsArticle).filter(Boolean);
            const res = await meiliClient.upsertDocuments(docs);
            if (res.ok) {
                summary.newsArticles = docs.length;
                syncState.lastNewsId = Number(newsRows[newsRows.length - 1].id);
            }
        }

        if (fullReindex || !syncState.lastSyncAt) {
            const clipRows = await portalAll(
                `SELECT id, user_id, url, title, snippet, body_text, thumbnail_url, site_name, category, created_at
                 FROM user_saved_clips ORDER BY id DESC LIMIT 1000`
            );
            if (clipRows.length > 0) {
                const docs = clipRows.map(normalizeSavedClip).filter(Boolean);
                const res = await meiliClient.upsertDocuments(docs);
                if (res.ok) summary.savedClips = docs.length;
            }

            const wikiRows = await queryDbAll(
                wikiDb,
                `SELECT id, category, title, slug, content_md, updated_at
                 FROM wiki_pages ORDER BY id ASC LIMIT 500`
            );
            if (wikiRows.length > 0) {
                const docs = wikiRows.map(normalizeWikiPage).filter(Boolean);
                const res = await meiliClient.upsertDocuments(docs);
                if (res.ok) summary.wikiPages = docs.length;
            }
        }

        const capRes = await meiliClient.enforceAutoDocCap();
        summary.capDeleted = Number(capRes.deleted || 0);
        syncState.lastSyncAt = new Date().toISOString();
        syncState.lastSyncResult = summary;
        return { ok: true, ...summary };
    } catch (err) {
        syncState.lastSyncResult = { error: err && err.message ? err.message : 'sync_error' };
        return { ok: false, error: syncState.lastSyncResult.error };
    } finally {
        syncState.isSyncing = false;
    }
}

function getSyncStatus() {
    return {
        isSyncing: syncState.isSyncing,
        lastSyncAt: syncState.lastSyncAt,
        lastSyncResult: syncState.lastSyncResult,
        lastBotId: syncState.lastBotId,
        lastNewsId: syncState.lastNewsId,
        unsyncedQueueCount: retryUpsertMap.size + retryDeleteSet.size
    };
}

function initMeiliSyncScheduler() {
    if (syncState.schedulerStarted) return;
    syncState.schedulerStarted = true;
    setTimeout(() => {
        syncAllSources({ fullReindex: false }).catch(() => {});
    }, 15000);
    setInterval(() => {
        syncAllSources({ fullReindex: false }).catch(() => {});
    }, SYNC_INTERVAL_MS);
}

module.exports = {
    syncBotDoc,
    syncSavedClip,
    deleteBotDocFromMeili,
    deleteSavedClipFromMeili,
    purgeBotDocsFromMeili,
    syncAllSources,
    getSyncStatus,
    initMeiliSyncScheduler
};
