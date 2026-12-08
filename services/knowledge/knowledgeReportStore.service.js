/**
 * 🗄️ JG 포털 새벽 E4B 자동 리포트 저장소 (knowledgeReportStore.service.js)
 * - portal.db 내 ai_scheduled_reports, ai_report_preferences 테이블 관리
 * - 사용자별 user_id 엄격 격리 (타인 리포트·설정 조회/수정 차단)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const { portalDb } = require('../db');

let schemaReadyPromise = null;

function runSql(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

function getSql(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row || null);
        });
    });
}

function allSql(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
        });
    });
}

function ensureReportSchema() {
    if (schemaReadyPromise) return schemaReadyPromise;
    schemaReadyPromise = (async () => {
        await runSql(`CREATE TABLE IF NOT EXISTS ai_scheduled_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            report_type TEXT NOT NULL,
            period_key TEXT NOT NULL,
            title TEXT NOT NULL,
            summary_md TEXT NOT NULL,
            highlights_json TEXT DEFAULT '[]',
            model_used TEXT DEFAULT '',
            elapsed_ms INTEGER DEFAULT 0,
            status TEXT DEFAULT 'ready',
            notified_at DATETIME DEFAULT NULL,
            created_at DATETIME DEFAULT (datetime('now', 'localtime')),
            UNIQUE(user_id, report_type, period_key)
        )`);
        await runSql(`CREATE INDEX IF NOT EXISTS idx_ai_reports_user_type ON ai_scheduled_reports(user_id, report_type, created_at DESC)`);

        await runSql(`CREATE TABLE IF NOT EXISTS ai_report_preferences (
            user_id TEXT PRIMARY KEY,
            daily_enabled INTEGER DEFAULT 1,
            weekly_enabled INTEGER DEFAULT 1,
            telegram_daily INTEGER DEFAULT 1,
            telegram_weekly INTEGER DEFAULT 1,
            daily_send_hour INTEGER DEFAULT 7,
            daily_send_minute INTEGER DEFAULT 30,
            updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
    })().catch((err) => {
        schemaReadyPromise = null;
        throw err;
    });
    return schemaReadyPromise;
}

function hydrateReport(row) {
    if (!row) return null;
    let highlights = [];
    try {
        const parsed = JSON.parse(row.highlights_json || '[]');
        if (Array.isArray(parsed)) highlights = parsed;
    } catch (_) {}
    return {
        id: row.id,
        userId: row.user_id,
        reportType: row.report_type,
        periodKey: row.period_key,
        title: row.title,
        summaryMd: row.summary_md,
        highlights,
        modelUsed: row.model_used || '',
        elapsedMs: Number(row.elapsed_ms || 0),
        status: row.status || 'ready',
        notifiedAt: row.notified_at || null,
        createdAt: row.created_at
    };
}

async function saveScheduledReport({
    userId,
    reportType,
    periodKey,
    title,
    summaryMd,
    highlights = [],
    modelUsed = '',
    elapsedMs = 0,
    status = 'ready'
}) {
    await ensureReportSchema();
    const safeType = reportType === 'weekly' ? 'weekly' : 'daily';
    const safeHighlights = JSON.stringify(Array.isArray(highlights) ? highlights.slice(0, 6) : []);

    await runSql(
        `INSERT INTO ai_scheduled_reports (
            user_id, report_type, period_key, title, summary_md, highlights_json,
            model_used, elapsed_ms, status, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(user_id, report_type, period_key) DO UPDATE SET
            title = excluded.title,
            summary_md = excluded.summary_md,
            highlights_json = excluded.highlights_json,
            model_used = excluded.model_used,
            elapsed_ms = excluded.elapsed_ms,
            status = excluded.status,
            created_at = datetime('now', 'localtime')`,
        [
            userId, safeType, String(periodKey).slice(0, 20),
            String(title || '').slice(0, 140), String(summaryMd || '').slice(0, 8000),
            safeHighlights, String(modelUsed || '').slice(0, 80),
            Math.max(0, Number(elapsedMs || 0)), String(status || 'ready').slice(0, 24)
        ]
    );

    const row = await getSql(
        `SELECT * FROM ai_scheduled_reports WHERE user_id = ? AND report_type = ? AND period_key = ?`,
        [userId, safeType, periodKey]
    );
    return hydrateReport(row);
}

async function getReportByPeriod(userId, reportType, periodKey) {
    await ensureReportSchema();
    const row = await getSql(
        `SELECT * FROM ai_scheduled_reports WHERE user_id = ? AND report_type = ? AND period_key = ?`,
        [userId, reportType === 'weekly' ? 'weekly' : 'daily', periodKey]
    );
    return hydrateReport(row);
}

async function getLatestReport(userId, reportType) {
    await ensureReportSchema();
    const row = await getSql(
        `SELECT * FROM ai_scheduled_reports WHERE user_id = ? AND report_type = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
        [userId, reportType === 'weekly' ? 'weekly' : 'daily']
    );
    return hydrateReport(row);
}

async function listUserReports(userId, { reportType = '', limit = 10 } = {}) {
    await ensureReportSchema();
    const safeLimit = Math.min(30, Math.max(1, Number(limit) || 10));
    if (reportType === 'daily' || reportType === 'weekly') {
        const rows = await allSql(
            `SELECT * FROM ai_scheduled_reports WHERE user_id = ? AND report_type = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
            [userId, reportType, safeLimit]
        );
        return rows.map(hydrateReport);
    }
    const rows = await allSql(
        `SELECT * FROM ai_scheduled_reports WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        [userId, safeLimit]
    );
    return rows.map(hydrateReport);
}

async function markReportNotified(reportId, userId) {
    await ensureReportSchema();
    await runSql(
        `UPDATE ai_scheduled_reports SET notified_at = datetime('now', 'localtime') WHERE id = ? AND user_id = ?`,
        [Number(reportId), userId]
    );
}

async function getUserReportPrefs(userId) {
    await ensureReportSchema();
    const row = await getSql(`SELECT * FROM ai_report_preferences WHERE user_id = ?`, [userId]);
    if (!row) {
        return {
            userId,
            dailyEnabled: true,
            weeklyEnabled: true,
            telegramDaily: true,
            telegramWeekly: true,
            dailySendHour: 7,
            dailySendMinute: 30
        };
    }
    return {
        userId: row.user_id,
        dailyEnabled: row.daily_enabled !== 0,
        weeklyEnabled: row.weekly_enabled !== 0,
        telegramDaily: row.telegram_daily !== 0,
        telegramWeekly: row.telegram_weekly !== 0,
        dailySendHour: Number(row.daily_send_hour ?? 7),
        dailySendMinute: Number(row.daily_send_minute ?? 30)
    };
}

async function saveUserReportPrefs(userId, patch = {}) {
    await ensureReportSchema();
    const cur = await getUserReportPrefs(userId);
    const next = {
        dailyEnabled: patch.dailyEnabled !== undefined ? Boolean(patch.dailyEnabled) : cur.dailyEnabled,
        weeklyEnabled: patch.weeklyEnabled !== undefined ? Boolean(patch.weeklyEnabled) : cur.weeklyEnabled,
        telegramDaily: patch.telegramDaily !== undefined ? Boolean(patch.telegramDaily) : cur.telegramDaily,
        telegramWeekly: patch.telegramWeekly !== undefined ? Boolean(patch.telegramWeekly) : cur.telegramWeekly,
        dailySendHour: Number.isInteger(patch.dailySendHour) ? Math.min(23, Math.max(5, patch.dailySendHour)) : cur.dailySendHour,
        dailySendMinute: Number.isInteger(patch.dailySendMinute) ? Math.min(59, Math.max(0, patch.dailySendMinute)) : cur.dailySendMinute
    };
    await runSql(
        `INSERT INTO ai_report_preferences (
            user_id, daily_enabled, weekly_enabled, telegram_daily, telegram_weekly,
            daily_send_hour, daily_send_minute, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(user_id) DO UPDATE SET
            daily_enabled = excluded.daily_enabled,
            weekly_enabled = excluded.weekly_enabled,
            telegram_daily = excluded.telegram_daily,
            telegram_weekly = excluded.telegram_weekly,
            daily_send_hour = excluded.daily_send_hour,
            daily_send_minute = excluded.daily_send_minute,
            updated_at = datetime('now', 'localtime')`,
        [
            userId,
            next.dailyEnabled ? 1 : 0,
            next.weeklyEnabled ? 1 : 0,
            next.telegramDaily ? 1 : 0,
            next.telegramWeekly ? 1 : 0,
            next.dailySendHour,
            next.dailySendMinute
        ]
    );
    return { userId, ...next };
}

async function getReportAdminStats() {
    await ensureReportSchema();
    const [totals, recent7d, latest] = await Promise.all([
        allSql(
            `SELECT report_type, COUNT(*) AS cnt, ROUND(AVG(elapsed_ms)) AS avg_ms
             FROM ai_scheduled_reports
             GROUP BY report_type`
        ),
        allSql(
            `SELECT report_type, status, COUNT(*) AS cnt
             FROM ai_scheduled_reports
             WHERE created_at >= datetime('now', 'localtime', '-7 days')
             GROUP BY report_type, status`
        ),
        allSql(
            `SELECT report_type, MAX(created_at) AS last_created_at
             FROM ai_scheduled_reports
             GROUP BY report_type`
        )
    ]);

    const byType = { daily: { total: 0, avgMs: 0, lastCreatedAt: null }, weekly: { total: 0, avgMs: 0, lastCreatedAt: null } };
    totals.forEach((r) => {
        if (byType[r.report_type]) {
            byType[r.report_type].total = Number(r.cnt || 0);
            byType[r.report_type].avgMs = Number(r.avg_ms || 0);
        }
    });
    latest.forEach((r) => {
        if (byType[r.report_type]) byType[r.report_type].lastCreatedAt = r.last_created_at || null;
    });

    const recentSummary = { ready: 0, fallbackE2b: 0, fallbackRule: 0 };
    recent7d.forEach((r) => {
        const cnt = Number(r.cnt || 0);
        if (r.status === 'ready') recentSummary.ready += cnt;
        else if (r.status === 'fallback_e2b') recentSummary.fallbackE2b += cnt;
        else recentSummary.fallbackRule += cnt;
    });

    return { byType, recent7d: recentSummary };
}

module.exports = {
    ensureReportSchema,
    saveScheduledReport,
    getReportByPeriod,
    getLatestReport,
    listUserReports,
    markReportNotified,
    getUserReportPrefs,
    saveUserReportPrefs,
    getReportAdminStats
};
