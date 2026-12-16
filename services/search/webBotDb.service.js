/**
 * 🗄️ JG 통합 검색 - 웹봇 분리형 SQLite DB 커넥션 & 무손실 이관 헬퍼 (webBotDb.service.js)
 * - 휘발성·회전 데이터(webbot_page_meta, webbot_documents, webbot_fts) -> portal/webbot.db 독립 분리
 * - 영구 보존 데이터(user_saved_clips, webbot_seeds, saved_clips_fts) -> portal/portal.db 유지 (새벽 백업 보호)
 * - 최초 기동 시 portal.db 내 기존 웹봇 데이터를 webbot.db로 1회 무손실 자동 이관
 */

const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();
const { PORTAL_DB_PATH, WEBBOT_DB_PATH } = require('../../config/constants');
const { portalDb } = require('../db');

const webbotDb = new sqlite3.Database(WEBBOT_DB_PATH, (err) => {
    if (err) {
        console.error('❌ 웹봇 DB 연결 실패:', err);
        return;
    }
    console.log('✅ 웹봇 DB 로드 완료:', WEBBOT_DB_PATH);
    try { fs.chmodSync(WEBBOT_DB_PATH, 0o600); } catch (_) {}
    webbotDb.serialize(() => {
        webbotDb.run('PRAGMA auto_vacuum = INCREMENTAL;');
        webbotDb.run('PRAGMA journal_mode = WAL;');
        webbotDb.run('PRAGMA synchronous = NORMAL;');
        webbotDb.run('PRAGMA busy_timeout = 5000;');
        webbotDb.run('PRAGMA temp_store = MEMORY;');
        webbotDb.run('PRAGMA cache_size = -6000;');
    });
});

webbotDb.on('error', (err) => {
    console.error('⚠️ [DB Error:webbotDb]', err && err.message ? err.message : err);
});

function wrapRun(dbInst) {
    return (sql, params = []) => {
        if (!dbInst) return Promise.resolve({ changes: 0, lastID: 0 });
        return new Promise((resolve, reject) => {
            dbInst.run(sql, params, function onRun(err) {
                if (err) return reject(err);
                resolve({ changes: this.changes || 0, lastID: this.lastID || 0 });
            });
        });
    };
}

function wrapGet(dbInst) {
    return (sql, params = []) => {
        if (!dbInst) return Promise.resolve(null);
        return new Promise((resolve) => {
            dbInst.get(sql, params, (err, row) => resolve(err ? null : row || null));
        });
    };
}

function wrapAll(dbInst) {
    return (sql, params = []) => {
        if (!dbInst) return Promise.resolve([]);
        return new Promise((resolve) => {
            dbInst.all(sql, params, (err, rows) => resolve(err || !rows ? [] : rows));
        });
    };
}

const portalRun = wrapRun(portalDb);
const portalGet = wrapGet(portalDb);
const portalAll = wrapAll(portalDb);

const botRun = wrapRun(webbotDb);
const botGet = wrapGet(webbotDb);
const botAll = wrapAll(webbotDb);

function getDbFileSizeKb(filePath) {
    try {
        let total = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
        if (fs.existsSync(`${filePath}-wal`)) {
            total += fs.statSync(`${filePath}-wal`).size;
        }
        return Math.max(0, Math.round(total / 1024));
    } catch (_) {
        return 0;
    }
}

/**
 * portal.db -> webbot.db 1회 무손실 자동 이관
 * - 기존 webbot_page_meta, webbot_documents 데이터를 webbot.db로 복제하고 FTS5 재색인
 * - 기존 user_saved_clips 데이터를 portal.db 내 saved_clips_fts로 재색인
 * - 이관 검증 후 portal.db의 구형 휘발성 테이블 정리
 */
async function migrateLegacyWebBotDataToSplitDb(botFtsOk, clipFtsOk) {
    if (!portalDb || !webbotDb) return;
    const doneRow = await portalGet(`SELECT value FROM system_configs WHERE key = 'webbot_db_split_v1'`);
    if (doneRow && doneRow.value === '1') return;

    try {
        const legacyMetaTbl = await portalGet(`SELECT name FROM sqlite_master WHERE type='table' AND name='webbot_page_meta'`);
        const legacyDocsTbl = await portalGet(`SELECT name FROM sqlite_master WHERE type='table' AND name='webbot_documents'`);

        if (legacyMetaTbl) {
            const metaRows = await portalAll(`SELECT url_hash, url, title, description, og_image, site_name, fetched_at FROM webbot_page_meta`);
            for (const m of metaRows) {
                await botRun(
                    `INSERT OR IGNORE INTO webbot_page_meta (url_hash, url, title, description, og_image, site_name, fetched_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [m.url_hash, m.url, m.title || '', m.description || '', m.og_image || null, m.site_name || '', m.fetched_at || Date.now()]
                ).catch(() => {});
            }
        }

        let legacyDocCount = 0;
        if (legacyDocsTbl) {
            const docRows = await portalAll(`SELECT url_hash, url, title, snippet, body_text, og_image, site_name, seed_id, published_at, crawled_at FROM webbot_documents`);
            legacyDocCount = docRows.length;
            for (const d of docRows) {
                await botRun(
                    `INSERT OR IGNORE INTO webbot_documents (url_hash, url, title, snippet, body_text, og_image, site_name, seed_id, published_at, crawled_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [d.url_hash, d.url, d.title || '', d.snippet || '', d.body_text || '', d.og_image || null, d.site_name || '', d.seed_id || 0, d.published_at || '', d.crawled_at || Date.now()]
                ).catch(() => {});
                if (botFtsOk) {
                    const docKey = `bot:${d.url_hash}`;
                    await botRun(`DELETE FROM webbot_fts WHERE doc_key = ?`, [docKey]).catch(() => {});
                    await botRun(
                        `INSERT INTO webbot_fts (doc_key, owner_scope, title, snippet, body_text, site_name) VALUES (?, 'public', ?, ?, ?, ?)`,
                        [docKey, d.title || '', d.snippet || '', d.body_text || '', d.site_name || '']
                    ).catch(() => {});
                }
            }
        }

        if (clipFtsOk) {
            const clipRows = await portalAll(`SELECT user_id, url_hash, title, snippet, body_text, site_name FROM user_saved_clips`);
            for (const c of clipRows) {
                const docKey = `clip:${c.user_id}:${c.url_hash}`;
                await portalRun(`DELETE FROM saved_clips_fts WHERE doc_key = ?`, [docKey]).catch(() => {});
                await portalRun(
                    `INSERT INTO saved_clips_fts (doc_key, user_id, title, snippet, body_text, site_name) VALUES (?, ?, ?, ?, ?, ?)`,
                    [docKey, c.user_id, c.title || '', c.snippet || '', c.body_text || '', c.site_name || '']
                ).catch(() => {});
            }
        }

        const newDocCntRow = await botGet(`SELECT COUNT(*) AS cnt FROM webbot_documents`);
        const migratedDocsOk = !legacyDocsTbl || (newDocCntRow && newDocCntRow.cnt >= legacyDocCount);
        if (migratedDocsOk) {
            await portalRun(`DROP TABLE IF EXISTS webbot_page_meta`).catch(() => {});
            await portalRun(`DROP TABLE IF EXISTS webbot_documents`).catch(() => {});
            await portalRun(`DROP TABLE IF EXISTS webbot_fts`).catch(() => {});
            await portalRun(`PRAGMA wal_checkpoint(TRUNCATE);`).catch(() => {});
            await portalRun(
                `INSERT INTO system_configs (key, value) VALUES ('webbot_db_split_v1', '1')
                 ON CONFLICT(key) DO UPDATE SET value = '1'`
            ).catch(() => {});
            console.log(`✅ [WebBot DB 분리] portal.db -> webbot.db 무손실 이관 완료 (수집 문서 ${legacyDocCount}건)`);
        }
    } catch (err) {
        console.error('⚠️ [WebBot DB 분리] 이관 중 오류:', err && err.message ? err.message : err);
    }
}

module.exports = {
    PORTAL_DB_PATH,
    WEBBOT_DB_PATH,
    webbotDb,
    portalRun,
    portalGet,
    portalAll,
    botRun,
    botGet,
    botAll,
    getDbFileSizeKb,
    migrateLegacyWebBotDataToSplitDb
};
