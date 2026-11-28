/**
 * 📌 JG 통합 검색 - 가족별 '내 서버 보관함' 영구 스크랩 저장소 (userClipStore.service.js)
 * - portal.db 내 user_saved_clips 및 saved_clips_fts 관리 (매일 04시 백업 보호 대상)
 * - user_id 기반 100% 사용자 격리 및 FTS5 + LIKE 부분일치 폴백 검색 지원
 */

const { portalRun, portalGet, portalAll } = require('./webBotDb.service');

let clipFtsAvailable = false;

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
        created_at INTEGER NOT NULL,
        UNIQUE(user_id, url_hash)
    )`);
    await portalRun(`CREATE INDEX IF NOT EXISTS idx_saved_clips_user ON user_saved_clips(user_id, created_at DESC)`);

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

async function saveUserClipRecord(userId, urlHash, { url, title, snippet = '', bodyText = '', thumbnailUrl = null, siteName = '', category = 'web' }) {
    if (!userId || !url || !title) return null;
    const now = Date.now();
    await portalRun(
        `INSERT INTO user_saved_clips (user_id, url_hash, url, title, snippet, body_text, thumbnail_url, site_name, category, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, url_hash) DO UPDATE SET
            title = excluded.title,
            snippet = CASE WHEN excluded.snippet != '' THEN excluded.snippet ELSE user_saved_clips.snippet END,
            body_text = CASE WHEN excluded.body_text != '' THEN excluded.body_text ELSE user_saved_clips.body_text END,
            thumbnail_url = COALESCE(excluded.thumbnail_url, user_saved_clips.thumbnail_url),
            site_name = CASE WHEN excluded.site_name != '' THEN excluded.site_name ELSE user_saved_clips.site_name END`,
        [userId, urlHash, url, title.slice(0, 200), snippet.slice(0, 360), bodyText.slice(0, 4000), thumbnailUrl, siteName.slice(0, 60), category.slice(0, 24), now]
    );
    await upsertClipFtsEntry(`clip:${userId}:${urlHash}`, userId, { title, snippet, bodyText, siteName });
    return portalGet(
        `SELECT id, url_hash, url, title, snippet, thumbnail_url, site_name, category, created_at FROM user_saved_clips WHERE user_id = ? AND url_hash = ?`,
        [userId, urlHash]
    );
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

async function listUserClipRecords(userId, limit = 20, offset = 0) {
    if (!userId) return [];
    return portalAll(
        `SELECT id, url_hash, url, title, snippet, thumbnail_url, site_name, category, created_at
         FROM user_saved_clips WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [userId, Math.min(50, limit), Math.max(0, offset)]
    );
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
                    return portalAll(
                        `SELECT id, url, title, snippet, thumbnail_url, site_name, created_at FROM user_saved_clips
                         WHERE user_id = ? AND url_hash IN (${clipHashes.map(() => '?').join(',')}) LIMIT ?`,
                        [userId, ...clipHashes, limit]
                    );
                }
            }
        } catch (_) {}
    }
    const term = `%${q}%`;
    return portalAll(
        `SELECT id, url, title, snippet, thumbnail_url, site_name, created_at FROM user_saved_clips
         WHERE user_id = ? AND (title LIKE ? OR snippet LIKE ? OR body_text LIKE ?)
         ORDER BY created_at DESC LIMIT ?`,
        [userId, term, term, term, limit]
    );
}

module.exports = {
    ensureUserClipSchema,
    saveUserClipRecord,
    removeUserClipRecord,
    getUserClippedUrlHashSet,
    listUserClipRecords,
    searchSavedClipsOnly
};
