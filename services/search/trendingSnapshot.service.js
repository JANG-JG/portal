/**
 * 💾 JG 포털 - 실시간 이슈 SQLite 스냅샷 영속 캐시 (trendingSnapshot.service.js)
 * - 서버 재시작·배포 직후에도 마지막 완성된 실시간 이슈를 0ms에 가깝게 즉시 제공
 */

const { portalDb } = require('../db');

const MAX_SNAPSHOT_AGE_MS = 12 * 60 * 60 * 1000;
let tableReady = false;

function ensureSnapshotTable() {
    if (tableReady || !portalDb) return Promise.resolve();
    return new Promise((resolve) => {
        portalDb.run(
            `CREATE TABLE IF NOT EXISTS trending_issue_snapshots (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT '',
                saved_at INTEGER NOT NULL DEFAULT 0
            )`,
            () => {
                tableReady = true;
                resolve();
            }
        );
    });
}

async function loadTrendingSnapshot() {
    if (!portalDb) return null;
    await ensureSnapshotTable();
    return new Promise((resolve) => {
        portalDb.get(
            'SELECT payload, updated_at, saved_at FROM trending_issue_snapshots WHERE id = 1',
            (err, row) => {
                if (err || !row || !row.payload) return resolve(null);
                const savedAt = Number(row.saved_at) || 0;
                if (savedAt > 0 && Date.now() - savedAt > MAX_SNAPSHOT_AGE_MS) {
                    return resolve(null);
                }
                try {
                    const parsed = JSON.parse(row.payload);
                    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) {
                        return resolve(null);
                    }
                    resolve({
                        items: parsed.items,
                        categoryItems: parsed.categoryItems && typeof parsed.categoryItems === 'object'
                            ? parsed.categoryItems
                            : {},
                        sourceStats: parsed.sourceStats || null,
                        updatedAt: parsed.updatedAt || row.updated_at || '',
                        sourceMode: parsed.sourceMode || 'snapshot',
                        savedAt
                    });
                } catch (_) {
                    resolve(null);
                }
            }
        );
    });
}

async function saveTrendingSnapshot(state) {
    if (!portalDb || !state || !Array.isArray(state.items) || !state.items.length) return;
    await ensureSnapshotTable();
    const payload = JSON.stringify({
        items: state.items,
        categoryItems: state.categoryItems || {},
        sourceStats: state.sourceStats || null,
        updatedAt: state.updatedAt || '',
        sourceMode: state.sourceMode || 'hybrid'
    });
    const savedAt = Date.now();
    await new Promise((resolve) => {
        portalDb.run(
            `INSERT INTO trending_issue_snapshots (id, payload, updated_at, saved_at)
             VALUES (1, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
                payload = excluded.payload,
                updated_at = excluded.updated_at,
                saved_at = excluded.saved_at`,
            [payload, state.updatedAt || '', savedAt],
            () => resolve()
        );
    });
}

module.exports = {
    loadTrendingSnapshot,
    saveTrendingSnapshot
};
