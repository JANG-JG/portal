/**
 * 📌 JG 통합 검색 - 가족별 '내 서버 보관함' 영구 스크랩 저장소 (userClipStore.service.js)
 * - portal.db 내 user_saved_clips 및 saved_clips_fts 관리 (매일 04시 백업 보호 대상)
 * - user_id 기반 100% 사용자 격리 및 FTS5 + LIKE 부분일치 폴백 검색 지원
 */

const { portalRun, portalGet, portalAll } = require('./webBotDb.service');

let clipFtsAvailable = false;

const ALLOWED_AI_CATEGORIES = new Set([
    '생활', 'IT/개발', '재테크/경제', '건강', '요리/레시피', '육아/교육', '여행', '기타'
]);

function parseAiTags(raw) {
    if (Array.isArray(raw)) return raw.filter(Boolean).map((t) => String(t).trim()).filter(Boolean).slice(0, 8);
    if (!raw || typeof raw !== 'string') return [];
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter(Boolean).map((t) => String(t).trim()).filter(Boolean).slice(0, 8);
    } catch (_) {}
    return [];
}

function hydrateClipRow(row) {
    if (!row) return null;
    return {
        ...row,
        ai_summary: row.ai_summary || '',
        ai_tags: parseAiTags(row.ai_tags),
        ai_category: row.ai_category || '기타',
        source_type: row.source_type || 'url',
        enriched_at: Number(row.enriched_at || 0)
    };
}

async function ensureUserClipSchema() {
    await portalRun(`CREATE TABLE IF NOT EXISTS user_saved_clips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        url_hash TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        snippet TEXT DEFAULT '',
        body_text TEXT DEFAULT '',
        thumbnail_url TEXT,
        site_name TEXT DEFAULT '',
        category TEXT DEFAULT 'web',
        ai_summary TEXT DEFAULT '',
        ai_tags TEXT DEFAULT '[]',
        ai_category TEXT DEFAULT '기타',
        source_type TEXT DEFAULT 'url',
        enriched_at INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(user_id, url_hash)
    )`);
    // 기존 테이블 무중단 컬럼 마이그레이션
    const alterColumns = [
        `ALTER TABLE user_saved_clips ADD COLUMN ai_summary TEXT DEFAULT ''`,
        `ALTER TABLE user_saved_clips ADD COLUMN ai_tags TEXT DEFAULT '[]'`,
        `ALTER TABLE user_saved_clips ADD COLUMN ai_category TEXT DEFAULT '기타'`,
        `ALTER TABLE user_saved_clips ADD COLUMN source_type TEXT DEFAULT 'url'`,
        `ALTER TABLE user_saved_clips ADD COLUMN enriched_at INTEGER DEFAULT 0`
    ];
    for (const sql of alterColumns) {
        await portalRun(sql).catch(() => {});
    }
    await portalRun(`CREATE INDEX IF NOT EXISTS idx_saved_clips_user ON user_saved_clips(user_id, created_at DESC)`);
    await portalRun(`CREATE INDEX IF NOT EXISTS idx_saved_clips_enrich ON user_saved_clips(enriched_at, created_at DESC)`);

    try {
        await portalRun(`CREATE VIRTUAL TABLE IF NOT EXISTS saved_clips_fts USING fts5(
            doc_key UNINDEXED,
            user_id UNINDEXED,
            title,
            snippet,
            body_text,
            site_name,
            tokenize='unicode61'
        )`);
        clipFtsAvailable = true;
    } catch (_) {
        clipFtsAvailable = false;
    }
    return clipFtsAvailable;
}

async function upsertClipFtsEntry(docKey, userId, { title = '', snippet = '', bodyText = '', siteName = '' }) {
    if (!clipFtsAvailable) return;
    try {
        await portalRun(`DELETE FROM saved_clips_fts WHERE doc_key = ?`, [docKey]);
        await portalRun(
            `INSERT INTO saved_clips_fts (doc_key, user_id, title, snippet, body_text, site_name) VALUES (?, ?, ?, ?, ?, ?)`,
            [docKey, userId, title, snippet, bodyText, siteName]
        );
    } catch (_) {}
}

async function deleteClipFtsEntry(docKey) {
    if (!clipFtsAvailable) return;
    await portalRun(`DELETE FROM saved_clips_fts WHERE doc_key = ?`, [docKey]).catch(() => {});
}

async function saveUserClipRecord(userId, urlHash, {
    url,
    title,
    snippet = '',
    bodyText = '',
    thumbnailUrl = null,
    siteName = '',
    category = 'web',
    sourceType = 'url',
    aiSummary = '',
    aiTags = [],
    aiCategory = '기타',
    enrichedAt = 0
}) {
    if (!userId || !url || !title) return null;
    const now = Date.now();
    const safeTags = parseAiTags(aiTags);
    const safeCat = ALLOWED_AI_CATEGORIES.has(aiCategory) ? aiCategory : '기타';
    const safeSource = sourceType === 'note' ? 'note' : 'url';
    await portalRun(
        `INSERT INTO user_saved_clips (
            user_id, url_hash, url, title, snippet, body_text, thumbnail_url, site_name,
            category, ai_summary, ai_tags, ai_category, source_type, enriched_at, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, url_hash) DO UPDATE SET
            title = excluded.title,
            snippet = CASE WHEN excluded.snippet != '' THEN excluded.snippet ELSE user_saved_clips.snippet END,
            body_text = CASE WHEN excluded.body_text != '' THEN excluded.body_text ELSE user_saved_clips.body_text END,
            thumbnail_url = COALESCE(excluded.thumbnail_url, user_saved_clips.thumbnail_url),
            site_name = CASE WHEN excluded.site_name != '' THEN excluded.site_name ELSE user_saved_clips.site_name END`,
        [
            userId, urlHash, url, title.slice(0, 200), snippet.slice(0, 360),
            bodyText.slice(0, 4000), thumbnailUrl, siteName.slice(0, 60),
            category.slice(0, 24), String(aiSummary || '').slice(0, 600),
            JSON.stringify(safeTags), safeCat, safeSource, Number(enrichedAt || 0), now
        ]
    );
    const ftsSnippet = [snippet, aiSummary, safeTags.join(' '), safeCat].filter(Boolean).join(' ');
    await upsertClipFtsEntry(`clip:${userId}:${urlHash}`, userId, { title, snippet: ftsSnippet, bodyText, siteName });
    const row = await portalGet(
        `SELECT id, url_hash, url, title, snippet, thumbnail_url, site_name, category,
                ai_summary, ai_tags, ai_category, source_type, enriched_at, created_at
         FROM user_saved_clips WHERE user_id = ? AND url_hash = ?`,
        [userId, urlHash]
    );
    if (row && row.id) {
        const { queueSingleDocIndex } = require('../knowledge/semanticIndex.service');
        queueSingleDocIndex('clip', row.id, userId);
    }
    return hydrateClipRow(row);
}

async function getUserClipById(userId, clipId) {
    if (!userId || !clipId) return null;
    const row = await portalGet(
        `SELECT id, user_id, url_hash, url, title, snippet, body_text, thumbnail_url, site_name,
                category, ai_summary, ai_tags, ai_category, source_type, enriched_at, created_at
         FROM user_saved_clips WHERE id = ? AND user_id = ?`,
        [Number(clipId), userId]
    );
    return hydrateClipRow(row);
}

async function updateClipAiMeta(userId, clipId, { aiSummary = '', aiTags = [], aiCategory = '기타', enrichedAt = 1 } = {}) {
    if (!userId || !clipId) return null;
    const existing = await getUserClipById(userId, clipId);
    if (!existing) return null;

    const safeSummary = String(aiSummary || existing.ai_summary || '').trim().slice(0, 600);
    const mergedTags = parseAiTags(aiTags.length ? aiTags : existing.ai_tags);
    const safeCat = ALLOWED_AI_CATEGORIES.has(aiCategory) ? aiCategory : (existing.ai_category || '기타');
    const level = Math.max(Number(existing.enriched_at || 0), Number(enrichedAt || 1));

    await portalRun(
        `UPDATE user_saved_clips
         SET ai_summary = ?, ai_tags = ?, ai_category = ?, enriched_at = ?
         WHERE id = ? AND user_id = ?`,
        [safeSummary, JSON.stringify(mergedTags), safeCat, level, Number(clipId), userId]
    );

    const ftsSnippet = [existing.snippet, safeSummary, mergedTags.join(' '), safeCat].filter(Boolean).join(' ');
    await upsertClipFtsEntry(`clip:${userId}:${existing.url_hash}`, userId, {
        title: existing.title,
        snippet: ftsSnippet,
        bodyText: existing.body_text || '',
        siteName: existing.site_name || ''
    });

    const { queueSingleDocIndex } = require('../knowledge/semanticIndex.service');
    queueSingleDocIndex('clip', Number(clipId), userId);

    return getUserClipById(userId, clipId);
}

async function removeUserClipRecord(userId, hashUrlFn, { id = null, url = '' } = {}) {
    if (!userId) return false;
    let target = null;
    if (id) {
        target = await portalGet(`SELECT id, url_hash FROM user_saved_clips WHERE id = ? AND user_id = ?`, [Number(id), userId]);
    } else if (url) {
        target = await portalGet(`SELECT id, url_hash FROM user_saved_clips WHERE user_id = ? AND url_hash = ?`, [userId, hashUrlFn(url)]);
    }
    if (!target) return false;

    const r = await portalRun(`DELETE FROM user_saved_clips WHERE id = ? AND user_id = ?`, [target.id, userId]);
    await deleteClipFtsEntry(`clip:${userId}:${target.url_hash}`);
    if (r.changes > 0) {
        const { removeSemanticEmbedding } = require('../knowledge/semanticIndex.service');
        removeSemanticEmbedding('clip', target.id, userId);
    }
    return r.changes > 0;
}

async function getUserClippedUrlHashSet(userId, hashes = []) {
    const out = new Set();
    if (!userId || !hashes.length) return out;
    const ph = hashes.map(() => '?').join(',');
    const rows = await portalAll(
        `SELECT url_hash FROM user_saved_clips WHERE user_id = ? AND url_hash IN (${ph})`,
        [userId, ...hashes]
    );
    for (const row of rows) out.add(row.url_hash);
    return out;
}

async function listUserClipRecords(userId, limit = 20, offset = 0, { category = '', tag = '', q = '' } = {}) {
    if (!userId) return [];
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const clauses = ['user_id = ?'];
    const params = [userId];

    if (category && category !== 'all') {
        clauses.push('ai_category = ?');
        params.push(String(category).trim().slice(0, 24));
    }
    if (tag) {
        clauses.push('ai_tags LIKE ?');
        params.push(`%"${String(tag).trim().slice(0, 32)}"%`);
    }
    if (q) {
        const term = `%${String(q).trim().slice(0, 80)}%`;
        clauses.push('(title LIKE ? OR snippet LIKE ? OR ai_summary LIKE ? OR ai_tags LIKE ? OR body_text LIKE ?)');
        params.push(term, term, term, term, term);
    }

    const rows = await portalAll(
        `SELECT id, url_hash, url, title, snippet, thumbnail_url, site_name, category,
                ai_summary, ai_tags, ai_category, source_type, enriched_at, created_at
         FROM user_saved_clips WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, safeLimit, safeOffset]
    );
    return rows.map(hydrateClipRow);
}

async function listClipsPendingEnrichment(limit = 10) {
    const safeLimit = Math.min(20, Math.max(1, Number(limit) || 10));
    const rows = await portalAll(
        `SELECT id, user_id, url_hash, url, title, snippet, body_text, site_name,
                ai_summary, ai_tags, ai_category, source_type, enriched_at, created_at
         FROM user_saved_clips
         WHERE COALESCE(enriched_at, 0) < 2
         ORDER BY created_at DESC LIMIT ?`,
        [safeLimit]
    );
    return rows.map(hydrateClipRow);
}

async function listRecentUserClips(userId, sinceMs, limit = 15) {
    if (!userId) return [];
    const safeLimit = Math.min(30, Math.max(1, Number(limit) || 15));
    const rows = await portalAll(
        `SELECT id, url, title, snippet, site_name, ai_summary, ai_tags, ai_category, source_type, created_at
         FROM user_saved_clips
         WHERE user_id = ? AND created_at >= ?
         ORDER BY created_at DESC LIMIT ?`,
        [userId, Number(sinceMs) || 0, safeLimit]
    );
    return rows.map(hydrateClipRow);
}

async function searchSavedClipsOnly(q, userId, matchExpr, limit) {
    if (!userId) return [];
    if (clipFtsAvailable && matchExpr) {
        try {
            const ftsRows = await portalAll(
                `SELECT doc_key, bm25(saved_clips_fts, 0.0, 0.0, 8.0, 3.0, 1.0, 2.0) AS rank
                 FROM saved_clips_fts
                 WHERE saved_clips_fts MATCH ? AND user_id = ?
                 ORDER BY rank ASC LIMIT ?`,
                [matchExpr, userId, limit * 2]
            );
            if (ftsRows.length > 0) {
                const clipHashes = ftsRows
                    .filter((r) => r.doc_key.startsWith(`clip:${userId}:`))
                    .map((r) => r.doc_key.slice(`clip:${userId}:`.length));
                if (clipHashes.length) {
                    const rows = await portalAll(
                        `SELECT id, url, title, snippet, thumbnail_url, site_name,
                                ai_summary, ai_tags, ai_category, source_type, created_at
                         FROM user_saved_clips
                         WHERE user_id = ? AND url_hash IN (${clipHashes.map(() => '?').join(',')}) LIMIT ?`,
                        [userId, ...clipHashes, limit]
                    );
                    return rows.map(hydrateClipRow);
                }
            }
        } catch (_) {}
    }
    const term = `%${q}%`;
    const rows = await portalAll(
        `SELECT id, url, title, snippet, thumbnail_url, site_name,
                ai_summary, ai_tags, ai_category, source_type, created_at
         FROM user_saved_clips
         WHERE user_id = ? AND (title LIKE ? OR snippet LIKE ? OR ai_summary LIKE ? OR ai_tags LIKE ? OR body_text LIKE ?)
         ORDER BY created_at DESC LIMIT ?`,
        [userId, term, term, term, term, term, limit]
    );
    return rows.map(hydrateClipRow);
}

module.exports = {
    ALLOWED_AI_CATEGORIES,
    ensureUserClipSchema,
    saveUserClipRecord,
    getUserClipById,
    updateClipAiMeta,
    removeUserClipRecord,
    getUserClippedUrlHashSet,
    listUserClipRecords,
    listClipsPendingEnrichment,
    listRecentUserClips,
    searchSavedClipsOnly
};
