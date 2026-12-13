/**
 * ==============================================================================
 * 🌙 JG 통합 알림 방해금지(DND) 평가 및 설정 저장 서비스
 * (portal/services/notification/dnd.service.js)
 * ------------------------------------------------------------------------------
 * - user_notification_prefs(scope_key = 'dnd')의 schedule_json에 사용자별 DND 저장
 * - 매일 동일 / 평일·주말 분리 시간표(자정 넘김 지원) + 즉시 일시 방해금지(muteUntil)
 * - 서버 장애 경보(critical) 및 테스트 푸시(system.test)는 항상 예외 허용
 * ==============================================================================
 */

const { portalDb, healthDb } = require('../db');

const DND_SCOPE_KEY = 'dnd';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const DEFAULT_DND_CONFIG = {
    enabled: false,
    splitWeekend: false,
    weekday: { start: '23:00', end: '07:00' },
    weekend: { start: '00:00', end: '09:00' },
    muteUntil: null
};

function pGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
    });
}

function pAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
}

function pRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

function hAll(sql, params = []) {
    return new Promise((resolve) => {
        if (!healthDb) return resolve([]);
        healthDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
    });
}

function isValidTimeStr(str) {
    return typeof str === 'string' && TIME_RE.test(str.trim());
}

function timeToMinutes(str) {
    const [h, m] = String(str).split(':').map((v) => parseInt(v, 10));
    return (h * 60) + m;
}

function getKstParts(date = new Date()) {
    const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    return {
        year: kst.getUTCFullYear(),
        month: kst.getUTCMonth() + 1,
        day: kst.getUTCDate(),
        dayOfWeek: kst.getUTCDay(), // 0: 일, 6: 토
        hour: kst.getUTCHours(),
        minute: kst.getUTCMinutes()
    };
}

function formatKstTimeLabel(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const p = getKstParts(d);
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function normalizeTimeRange(rawRange, fallback) {
    const r = (rawRange && typeof rawRange === 'object') ? rawRange : {};
    const start = isValidTimeStr(r.start) ? r.start.trim() : fallback.start;
    const end = isValidTimeStr(r.end) ? r.end.trim() : fallback.end;
    return { start, end };
}

function normalizeDndConfig(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    let muteUntil = null;
    if (typeof src.muteUntil === 'string' && src.muteUntil.trim()) {
        const parsed = new Date(src.muteUntil.trim());
        if (!Number.isNaN(parsed.getTime())) {
            muteUntil = parsed.toISOString();
        }
    }
    return {
        enabled: Boolean(src.enabled),
        splitWeekend: Boolean(src.splitWeekend),
        weekday: normalizeTimeRange(src.weekday, DEFAULT_DND_CONFIG.weekday),
        weekend: normalizeTimeRange(src.weekend, DEFAULT_DND_CONFIG.weekend),
        muteUntil
    };
}

function parseDndFromPrefRow(row) {
    if (!row || !row.schedule_json) return { ...DEFAULT_DND_CONFIG, weekday: { ...DEFAULT_DND_CONFIG.weekday }, weekend: { ...DEFAULT_DND_CONFIG.weekend } };
    try {
        const parsed = JSON.parse(row.schedule_json);
        return normalizeDndConfig(parsed);
    } catch {
        return { ...DEFAULT_DND_CONFIG, weekday: { ...DEFAULT_DND_CONFIG.weekday }, weekend: { ...DEFAULT_DND_CONFIG.weekend } };
    }
}

function isDndBypassEvent({ severity = 'normal', eventType = '' } = {}) {
    return severity === 'critical' || eventType === 'system.test';
}

function evaluateDndStatus(rawConfig, now = new Date()) {
    const config = normalizeDndConfig(rawConfig);

    // 1) 즉시 일시 방해금지 우선 판정
    if (config.muteUntil) {
        const untilDate = new Date(config.muteUntil);
        if (!Number.isNaN(untilDate.getTime()) && now.getTime() < untilDate.getTime()) {
            const hhmm = formatKstTimeLabel(config.muteUntil);
            return {
                active: true,
                reason: 'temporary',
                until: config.muteUntil,
                untilLabel: hhmm,
                window: null,
                label: `${hhmm}까지 일시 방해금지 중`
            };
        }
    }

    // 2) 예약 시간표 판정 (KST 기준)
    if (config.enabled) {
        const parts = getKstParts(now);
        const isWeekend = (parts.dayOfWeek === 0 || parts.dayOfWeek === 6);
        const rule = (config.splitWeekend && isWeekend) ? config.weekend : config.weekday;
        const nowMin = (parts.hour * 60) + parts.minute;
        const startMin = timeToMinutes(rule.start);
        const endMin = timeToMinutes(rule.end);

        let inWindow = false;
        if (startMin < endMin) {
            inWindow = nowMin >= startMin && nowMin < endMin;
        } else if (startMin > endMin) {
            // 자정 넘김 구간 (예: 23:00 ~ 07:00)
            inWindow = nowMin >= startMin || nowMin < endMin;
        }

        if (inWindow) {
            const winLabel = `${rule.start}~${rule.end}`;
            return {
                active: true,
                reason: 'schedule',
                until: null,
                untilLabel: rule.end,
                window: winLabel,
                label: `방해금지 적용 중 (${winLabel})`
            };
        }
    }

    return {
        active: false,
        reason: null,
        until: null,
        untilLabel: '',
        window: null,
        label: ''
    };
}

function computeQuickMuteUntil(preset, rawConfig, now = new Date()) {
    const config = normalizeDndConfig(rawConfig);
    if (preset === '1h') {
        return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    }
    if (preset === '3h') {
        return new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString();
    }
    if (preset === 'tomorrow_morning') {
        const kst = getKstParts(now);
        const isTodayWeekend = (kst.dayOfWeek === 0 || kst.dayOfWeek === 6);
        const todayRule = (config.splitWeekend && isTodayWeekend) ? config.weekend : config.weekday;
        const todayEndMin = timeToMinutes(todayRule.end);
        const nowMin = (kst.hour * 60) + kst.minute;

        // 새벽(오늘 종료 시각 이전)에 눌렀으면 오늘 아침 종료 시각까지, 아니면 내일 아침 종료 시각까지
        let targetDate = new Date(Date.UTC(kst.year, kst.month - 1, kst.day));
        let targetEndStr = todayRule.end;
        if (nowMin >= todayEndMin) {
            targetDate = new Date(targetDate.getTime() + 24 * 60 * 60 * 1000);
            const tDow = targetDate.getUTCDay();
            const isTmrWeekend = (tDow === 0 || tDow === 6);
            const tmrRule = (config.splitWeekend && isTmrWeekend) ? config.weekend : config.weekday;
            targetEndStr = tmrRule.end;
        }
        const [endH, endM] = targetEndStr.split(':').map((v) => parseInt(v, 10));
        const utcMs = Date.UTC(
            targetDate.getUTCFullYear(),
            targetDate.getUTCMonth(),
            targetDate.getUTCDate(),
            endH,
            endM,
            0
        ) - (9 * 60 * 60 * 1000);
        return new Date(utcMs).toISOString();
    }
    return null;
}

async function getUserDndConfig(userId) {
    const uid = String(userId || 'admin');
    const row = await pGet(
        `SELECT enabled, schedule_json FROM user_notification_prefs WHERE user_id = ? AND scope_key = ?`,
        [uid, DND_SCOPE_KEY]
    );
    const config = parseDndFromPrefRow(row);
    // 만료된 muteUntil 정리 (응답 깔끔화)
    if (config.muteUntil && new Date(config.muteUntil).getTime() <= Date.now()) {
        config.muteUntil = null;
    }
    return config;
}

async function saveUserDndConfig(userId, rawConfig) {
    const uid = String(userId || 'admin');
    const normalized = normalizeDndConfig(rawConfig);
    const activeFlag = (normalized.enabled || Boolean(normalized.muteUntil)) ? 1 : 0;
    await pRun(
        `INSERT INTO user_notification_prefs (user_id, scope_key, enabled, channels_json, schedule_json, updated_at)
         VALUES (?, ?, ?, NULL, ?, datetime('now', 'localtime'))
         ON CONFLICT(user_id, scope_key) DO UPDATE SET
            enabled = excluded.enabled,
            schedule_json = excluded.schedule_json,
            updated_at = datetime('now', 'localtime')`,
        [uid, DND_SCOPE_KEY, activeFlag, JSON.stringify(normalized)]
    );
    return normalized;
}

async function getAllUsersDndOverview() {
    const [users, rows] = await Promise.all([
        hAll(`SELECT username, COALESCE(role, 'family') as role, rowid FROM users ORDER BY rowid ASC`),
        pAll(`SELECT user_id, enabled, schedule_json, updated_at FROM user_notification_prefs WHERE scope_key = ?`, [DND_SCOPE_KEY])
    ]);

    const rowMap = new Map();
    for (const r of rows) rowMap.set(r.user_id, r);

    const userIds = new Set(users.map((u) => u.username));
    for (const r of rows) userIds.add(r.user_id);
    if (userIds.size === 0) userIds.add('admin');

    const now = new Date();
    const list = [];
    for (const uid of userIds) {
        const row = rowMap.get(uid) || null;
        const config = parseDndFromPrefRow(row);
        if (config.muteUntil && new Date(config.muteUntil).getTime() <= now.getTime()) {
            config.muteUntil = null;
        }
        const status = evaluateDndStatus(config, now);
        list.push({
            userId: uid,
            config,
            status,
            updatedAt: row ? (row.updated_at || '') : ''
        });
    }
    return list;
}

module.exports = {
    DND_SCOPE_KEY,
    DEFAULT_DND_CONFIG,
    isValidTimeStr,
    normalizeDndConfig,
    parseDndFromPrefRow,
    isDndBypassEvent,
    evaluateDndStatus,
    computeQuickMuteUntil,
    getUserDndConfig,
    saveUserDndConfig,
    getAllUsersDndOverview
};
