/**
 * 포털 전용 DB(portal.db) 스키마 초기화 및 health.db 1회성 무손실 마이그레이션 (portalDbSchema.service.js)
 */
const { initNotificationSchema } = require('./notification/schema.service');
const { migrateNotificationDataFromHealthDb } = require('./notification/migration.service');

function initPortalDbSchema(portalDb, db) {
    portalDb.serialize(() => {
        portalDb.run('PRAGMA journal_mode = WAL;');
        portalDb.run('PRAGMA synchronous = NORMAL;');
        portalDb.run('PRAGMA busy_timeout = 5000;');
        portalDb.run('PRAGMA temp_store = MEMORY;');
        portalDb.run('PRAGMA cache_size = -8000;');

        // 1. 메모 테이블
        portalDb.run(`CREATE TABLE IF NOT EXISTS user_memos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'admin',
            title TEXT,
            content TEXT NOT NULL,
            category TEXT DEFAULT 'idea',
            color TEXT DEFAULT '#fef3c7',
            is_pinned INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_user_memos_user ON user_memos (user_id, is_pinned DESC, updated_at DESC)`);

        // 2. 캘린더 일정 테이블
        portalDb.run(`CREATE TABLE IF NOT EXISTS calendar_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'admin',
            title TEXT NOT NULL,
            event_date TEXT NOT NULL,
            event_time TEXT DEFAULT '',
            category TEXT DEFAULT 'general',
            color TEXT DEFAULT '#4f46e5',
            memo TEXT DEFAULT '',
            is_completed INTEGER DEFAULT 0,
            is_all_day INTEGER DEFAULT 0,
            is_family INTEGER DEFAULT 0,
            notify_timing TEXT DEFAULT 'exact',
            notify_repeat INTEGER DEFAULT 1,
            notify_sent_count INTEGER DEFAULT 0,
            last_notified_at DATETIME,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_cal_user_date ON calendar_events (user_id, event_date)`);

        // 3. 캘린더 커스텀 범례/카테고리 테이블
        portalDb.run(`CREATE TABLE IF NOT EXISTS calendar_categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL DEFAULT 'admin',
            name TEXT NOT NULL,
            color TEXT NOT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`, () => {
            portalDb.get("SELECT COUNT(*) as count FROM calendar_categories", (cErr, cRow) => {
                if (!cErr && cRow && cRow.count === 0) {
                    const defaultCats = [
                        ['admin', '업무', '#6366f1'],
                        ['admin', '개인', '#10b981'],
                        ['admin', '가족', '#ec4899'],
                        ['admin', '중요', '#f43f5e'],
                        ['admin', '모임', '#f59e0b'],
                        ['admin', '기타', '#0ea5e9']
                    ];
                    const stmt = portalDb.prepare("INSERT INTO calendar_categories (user_id, name, color) VALUES (?, ?, ?)");
                    defaultCats.forEach(c => stmt.run(c));
                    stmt.finalize();
                }
            });
        });

        // 4. 시스템 설정 테이블
        portalDb.run(`CREATE TABLE IF NOT EXISTS system_configs (
            key TEXT PRIMARY KEY,
            value TEXT
        )`);

        // 5. 어린이 적응형 학습실 테이블군 (2021년생 첫째 / 2022년생 둘째)
        portalDb.run(`CREATE TABLE IF NOT EXISTS study_profiles (
            id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            birth_year INTEGER NOT NULL,
            avatar_emoji TEXT DEFAULT '🧒',
            target_reward TEXT DEFAULT '스티커 판 10칸 완성 선물 🎁',
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`, () => {
            portalDb.get("SELECT COUNT(*) as cnt FROM study_profiles", (err, row) => {
                if (!err && row && row.cnt === 0) {
                    portalDb.run(
                        "INSERT OR IGNORE INTO study_profiles (id, display_name, birth_year, avatar_emoji, target_reward) VALUES (?, ?, ?, ?, ?)",
                        ['first', '첫째', 2021, '🦖', '공룡 스티커 10개 모으기!']
                    );
                    portalDb.run(
                        "INSERT OR IGNORE INTO study_profiles (id, display_name, birth_year, avatar_emoji, target_reward) VALUES (?, ?, ?, ?, ?)",
                        ['second', '둘째', 2022, '🐰', '토끼 스티커 10개 모으기!']
                    );
                }
            });
            portalDb.run("ALTER TABLE study_profiles ADD COLUMN linked_username TEXT DEFAULT ''", () => {});
        });

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_levels (
            child_id TEXT NOT NULL,
            subject TEXT NOT NULL CHECK(subject IN ('korean', 'math', 'english')),
            level INTEGER NOT NULL DEFAULT 1 CHECK(level BETWEEN 1 AND 5),
            updated_at DATETIME DEFAULT (datetime('now', 'localtime')),
            PRIMARY KEY (child_id, subject)
        )`, () => {
            const seedSubjects = ['korean', 'math', 'english'];
            ['first', 'second'].forEach(cid => {
                seedSubjects.forEach(subj => {
                    portalDb.run(
                        "INSERT OR IGNORE INTO study_levels (child_id, subject, level) VALUES (?, ?, 1)",
                        [cid, subj]
                    );
                });
            });
        });

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_stamps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            child_id TEXT NOT NULL,
            cycle_no INTEGER NOT NULL DEFAULT 1,
            source_type TEXT NOT NULL DEFAULT 'online',
            sheet_id INTEGER,
            note TEXT DEFAULT '',
            earned_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_study_stamps_child_cycle ON study_stamps (child_id, cycle_no, earned_at DESC)`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_sheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            child_id TEXT NOT NULL,
            subject TEXT NOT NULL,
            level INTEGER NOT NULL DEFAULT 1,
            theme TEXT NOT NULL,
            title TEXT NOT NULL,
            source TEXT DEFAULT 'gemini',
            content_json TEXT NOT NULL,
            completed_at DATETIME,
            created_by TEXT DEFAULT 'web',
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_study_sheets_child ON study_sheets (child_id, created_at DESC)`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_level_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            child_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'in_progress',
            state_json TEXT NOT NULL,
            result_json TEXT DEFAULT '{}',
            started_at DATETIME DEFAULT (datetime('now', 'localtime')),
            completed_at DATETIME
        )`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_daily_quota (
            quota_date TEXT PRIMARY KEY,
            gemini_calls INTEGER DEFAULT 0,
            fallback_calls INTEGER DEFAULT 0,
            daily_limit INTEGER DEFAULT 30,
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_pokemon_eggs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            child_id TEXT NOT NULL,
            cycle_no INTEGER NOT NULL DEFAULT 1,
            target_pokemon_id INTEGER NOT NULL,
            current_steps INTEGER NOT NULL DEFAULT 0,
            required_steps INTEGER NOT NULL DEFAULT 10,
            hatched INTEGER NOT NULL DEFAULT 0,
            hatch_acknowledged INTEGER NOT NULL DEFAULT 0,
            hatched_at DATETIME,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            UNIQUE(child_id, cycle_no)
        )`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS study_pokemon_pokedex (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            child_id TEXT NOT NULL,
            pokemon_id INTEGER NOT NULL,
            count INTEGER NOT NULL DEFAULT 1,
            is_partner INTEGER NOT NULL DEFAULT 0,
            first_hatched_at DATETIME DEFAULT (datetime('now', 'localtime')),
            last_hatched_at DATETIME DEFAULT (datetime('now', 'localtime')),
            UNIQUE(child_id, pokemon_id)
        )`);

        // 6. 텔레그램 양방향 제어 화이트리스트 (AES-256-GCM 암호화 + HMAC 블라인드 인덱스)
        portalDb.run(`CREATE TABLE IF NOT EXISTS telegram_allowed_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            telegram_id_enc TEXT NOT NULL,
            telegram_id_hash TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL,
            portal_username TEXT NOT NULL DEFAULT 'upt0731',
            role TEXT NOT NULL DEFAULT 'family',
            enabled INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        portalDb.run(`CREATE TABLE IF NOT EXISTS telegram_bot_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender_hash TEXT DEFAULT '',
            command TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'ok',
            detail TEXT DEFAULT '',
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);

        // 🛡️ 기존 health.db로부터 데이터 1회성 무손실 자동 마이그레이션
        migrateFromHealthDb(db, portalDb);

        // 🔔 통합 알림 허브 표준 스키마 보장 및 1회성 무손실 이관
        initNotificationSchema(portalDb)
            .then(() => migrateNotificationDataFromHealthDb(db, portalDb))
            .catch((nErr) => console.error('❌ [알림 허브 DB 초기화 오류]:', nErr.message));
    });
}

function migrateFromHealthDb(db, portalDb) {
    // health.db의 user_memos 이전
    db.all("SELECT * FROM user_memos", [], (err, rows) => {
        if (!err && Array.isArray(rows) && rows.length > 0) {
            portalDb.get("SELECT COUNT(*) as cnt FROM user_memos", (pErr, pRow) => {
                if (!pErr && pRow && pRow.cnt === 0) {
                    console.log(`📦 [마이그레이션] health.db에서 user_memos ${rows.length}건 portal.db로 복제 중...`);
                    const stmt = portalDb.prepare(`INSERT OR IGNORE INTO user_memos (id, user_id, title, content, category, color, is_pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
                    rows.forEach(r => stmt.run([r.id, r.user_id, r.title, r.content, r.category, r.color, r.is_pinned, r.created_at, r.updated_at]));
                    stmt.finalize();
                }
            });
        }
    });

    // health.db의 calendar_events 이전
    db.all("SELECT * FROM calendar_events", [], (err, rows) => {
        if (!err && Array.isArray(rows) && rows.length > 0) {
            portalDb.get("SELECT COUNT(*) as cnt FROM calendar_events", (pErr, pRow) => {
                if (!pErr && pRow && pRow.cnt === 0) {
                    console.log(`📦 [마이그레이션] health.db에서 calendar_events ${rows.length}건 portal.db로 복제 중...`);
                    const stmt = portalDb.prepare(`INSERT OR IGNORE INTO calendar_events (id, user_id, title, event_date, event_time, category, color, memo, is_completed, is_all_day, is_family, notify_timing, notify_repeat, notify_sent_count, last_notified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
                    rows.forEach(r => stmt.run([r.id, r.user_id, r.title, r.event_date, r.event_time, r.category, r.color, r.memo, r.is_completed, r.is_all_day, r.is_family, r.notify_timing, r.notify_repeat, r.notify_sent_count, r.last_notified_at, r.created_at]));
                    stmt.finalize();
                }
            });
        }
    });

    // health.db의 calendar_categories 이전
    db.all("SELECT * FROM calendar_categories", [], (err, rows) => {
        if (!err && Array.isArray(rows) && rows.length > 0) {
            portalDb.get("SELECT COUNT(*) as cnt FROM calendar_categories", (pErr, pRow) => {
                if (!pErr && pRow && pRow.cnt === 0) {
                    const stmt = portalDb.prepare(`INSERT OR IGNORE INTO calendar_categories (id, user_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`);
                    rows.forEach(r => stmt.run([r.id, r.user_id, r.name, r.color, r.created_at]));
                    stmt.finalize();
                }
            });
        }
    });

    // health.db의 system_configs 이전
    db.all("SELECT * FROM system_configs", [], (err, rows) => {
        if (!err && Array.isArray(rows) && rows.length > 0) {
            const stmt = portalDb.prepare(`INSERT OR IGNORE INTO system_configs (key, value) VALUES (?, ?)`);
            rows.forEach(r => stmt.run([r.key, r.value]));
            stmt.finalize();
        }
    });

    // 기존 가족 계정에 건강 관리('blood') 권한 자동 부여 (관리자 페이지에서 수동 해제 전까지 기본 허용)
    db.all("SELECT username, allowed_services FROM users WHERE role = 'family'", [], (err, users) => {
        if (!err && Array.isArray(users)) {
            users.forEach((u) => {
                let arr = ['album', 'news'];
                try {
                    if (u.allowed_services) arr = JSON.parse(u.allowed_services);
                } catch (_) {}
                if (Array.isArray(arr) && !arr.includes('all') && !arr.includes('blood')) {
                    arr.push('blood');
                    db.run("UPDATE users SET allowed_services = ? WHERE username = ?", [JSON.stringify(arr), u.username]);
                }
            });
        }
    });
}

module.exports = {
    initPortalDbSchema
};
