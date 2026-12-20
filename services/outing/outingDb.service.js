/**
 * 🗺️ 우리 가족 나들이·맛집 독립 SQLite DB 서비스 (portal/data/outing.db)
 * - portal.db와 분리된 독립 파일로 쓰기 경합 방지 및 향후 분리 이식성 확보
 * - WAL 모드, 권한 600, 선별적 작업 로그(200건 롤링) 관리
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'outing.db');

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

const outingDb = new sqlite3.Database(DB_PATH, (err) => {
    if (err) {
        console.error('❌ [OutingDB] 연결 실패:', err.message);
        return;
    }
    try { fs.chmodSync(DB_PATH, 0o600); } catch (_) {}
    console.log('✅ [OutingDB] 독립 SQLite 연결 완료:', DB_PATH);
});

outingDb.serialize(() => {
    outingDb.run('PRAGMA journal_mode = WAL');
    outingDb.run('PRAGMA foreign_keys = ON');
    outingDb.run('PRAGMA busy_timeout = 5000');

    // 1. 장소 마스터 (위시리스트 / 다녀온 곳 / 재방문 강추)
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_places (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT '나들이',
            status TEXT NOT NULL DEFAULT 'wishlist',
            region TEXT DEFAULT '',
            address TEXT DEFAULT '',
            lat REAL,
            lng REAL,
            indoor_outdoor TEXT NOT NULL DEFAULT 'both',
            tags_json TEXT NOT NULL DEFAULT '[]',
            source_url TEXT DEFAULT '',
            ai_summary TEXT DEFAULT '',
            memo TEXT DEFAULT '',
            estimated_cost INTEGER DEFAULT 0,
            ai_enriched INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    // 2. 가족 '가고 싶어요 ❤️' 투표
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_votes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            place_id INTEGER NOT NULL,
            user_id TEXT NOT NULL,
            week_key TEXT DEFAULT '',
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            UNIQUE(place_id, user_id, week_key),
            FOREIGN KEY (place_id) REFERENCES outing_places(id) ON DELETE CASCADE
        )
    `);

    // 3. 방문 기록 · 별점 · 한줄평 · 재방문 강추 · 간단 경비
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_visits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            place_id INTEGER NOT NULL,
            visited_date TEXT NOT NULL,
            rating INTEGER NOT NULL DEFAULT 5,
            revisit_badge INTEGER NOT NULL DEFAULT 0,
            comment TEXT DEFAULT '',
            expense_amount INTEGER DEFAULT 0,
            expense_memo TEXT DEFAULT '',
            album_photo_ids_json TEXT NOT NULL DEFAULT '[]',
            created_by TEXT NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (place_id) REFERENCES outing_places(id) ON DELETE CASCADE
        )
    `);

    // 4. 선별적 운영 로그 (AI 파싱·폴백·카카오 API 오류 등 최근 200건 롤링)
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'ok',
            actor TEXT DEFAULT 'system',
            detail TEXT DEFAULT '',
            duration_ms INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    // 5. 주간 주말 AI 추천 스냅샷 및 투표·확정 기록
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_weekly_picks (
            week_key TEXT PRIMARY KEY,
            weekend_sat TEXT NOT NULL,
            weekend_sun TEXT NOT NULL,
            weather_json TEXT NOT NULL DEFAULT '{}',
            free_days_json TEXT NOT NULL DEFAULT '[]',
            candidate_ids_json TEXT NOT NULL DEFAULT '[]',
            discovered_candidates_json TEXT NOT NULL DEFAULT '[]',
            ai_briefing TEXT DEFAULT '',
            ai_mode TEXT NOT NULL DEFAULT 'fallback',
            confirmed_place_id INTEGER DEFAULT NULL,
            confirmed_date TEXT DEFAULT '',
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    // 기존 운영 DB용 안전 컬럼 마이그레이션 (discovered_candidates_json)
    outingDb.all('PRAGMA table_info(outing_weekly_picks)', [], (err, cols) => {
        if (err || !Array.isArray(cols)) return;
        const hasDiscovered = cols.some((c) => c && c.name === 'discovered_candidates_json');
        if (!hasDiscovered) {
            outingDb.run(
                "ALTER TABLE outing_weekly_picks ADD COLUMN discovered_candidates_json TEXT NOT NULL DEFAULT '[]'",
                (alterErr) => {
                    if (alterErr) {
                        console.warn('⚠️ [OutingDB] discovered_candidates_json 마이그레이션 경고:', alterErr.message);
                    }
                }
            );
        }
    });

    // 6. 나들이·맛집 운영 설정 (금요일 자동 추천 ON/OFF, 발송 시간 등)
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL DEFAULT '',
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    outingDb.run(`INSERT OR IGNORE INTO outing_settings (key, value) VALUES ('weekly_recommend_enabled', '1')`);
    outingDb.run(`INSERT OR IGNORE INTO outing_settings (key, value) VALUES ('weekly_recommend_day', '5')`);
    outingDb.run(`INSERT OR IGNORE INTO outing_settings (key, value) VALUES ('weekly_recommend_time', '18:00')`);

    // 7. 당일치기·1박 2일 가족 여행 코스 마스터
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_trips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            trip_type TEXT NOT NULL DEFAULT '당일치기',
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            region TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'planning',
            budget_estimated INTEGER DEFAULT 0,
            ai_summary TEXT DEFAULT '',
            ai_mode TEXT NOT NULL DEFAULT 'fallback',
            calendar_synced INTEGER DEFAULT 0,
            created_by TEXT NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )
    `);

    // 8. 여행 일차별 타임라인 항목
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_trip_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            trip_id INTEGER NOT NULL,
            day_no INTEGER NOT NULL DEFAULT 1,
            time_slot TEXT DEFAULT '10:00',
            title TEXT NOT NULL,
            place_id INTEGER DEFAULT NULL,
            category TEXT DEFAULT '나들이',
            memo TEXT DEFAULT '',
            estimated_cost INTEGER DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            FOREIGN KEY (trip_id) REFERENCES outing_trips(id) ON DELETE CASCADE
        )
    `);

    // 9. 여행 준비물 체크리스트
    outingDb.run(`
        CREATE TABLE IF NOT EXISTS outing_trip_checklist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            trip_id INTEGER NOT NULL,
            category TEXT NOT NULL DEFAULT '필수',
            item_name TEXT NOT NULL,
            is_checked INTEGER DEFAULT 0,
            assignee TEXT DEFAULT '',
            sort_order INTEGER DEFAULT 0,
            FOREIGN KEY (trip_id) REFERENCES outing_trips(id) ON DELETE CASCADE
        )
    `);

    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_places_status ON outing_places(status)');
    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_places_category ON outing_places(category)');
    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_votes_place ON outing_votes(place_id)');
    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_visits_place ON outing_visits(place_id)');
    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_trip_items_trip ON outing_trip_items(trip_id)');
    outingDb.run('CREATE INDEX IF NOT EXISTS idx_outing_trip_checklist_trip ON outing_trip_checklist(trip_id)');
});

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        outingDb.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        outingDb.get(sql, params, (err, row) => {
            if (err) return reject(err);
            resolve(row || null);
        });
    });
}

function dbAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        outingDb.all(sql, params, (err, rows) => {
            if (err) return reject(err);
            resolve(rows || []);
        });
    });
}

async function getOutingSetting(key, defaultValue = '') {
    try {
        const row = await dbGet('SELECT value FROM outing_settings WHERE key = ?', [String(key)]);
        return row && row.value !== undefined && row.value !== null ? String(row.value) : String(defaultValue);
    } catch (_) {
        return String(defaultValue);
    }
}

async function setOutingSetting(key, value) {
    await dbRun(
        `INSERT INTO outing_settings (key, value, updated_at)
         VALUES (?, ?, datetime('now', 'localtime'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')`,
        [String(key), String(value)]
    );
}

/**
 * 선별적 로깅 (AI 호출/폴백, 외부 API 오류 등 중요 이벤트만 기록, 200건 롤링)
 */
function writeOutingLog(eventType, status = 'ok', actor = 'system', detail = '', durationMs = 0) {
    const safeDetail = String(detail || '').slice(0, 300);
    outingDb.run(
        `INSERT INTO outing_logs (event_type, status, actor, detail, duration_ms) VALUES (?, ?, ?, ?, ?)`,
        [String(eventType || 'unknown').slice(0, 40), String(status || 'ok').slice(0, 20), String(actor || 'system').slice(0, 40), safeDetail, Math.max(0, parseInt(durationMs, 10) || 0)],
        () => {
            outingDb.run(`DELETE FROM outing_logs WHERE id NOT IN (SELECT id FROM outing_logs ORDER BY id DESC LIMIT 200)`);
        }
    );
}

module.exports = {
    outingDb,
    DB_PATH,
    dbRun,
    dbGet,
    dbAll,
    getOutingSetting,
    setOutingSetting,
    writeOutingLog
};
