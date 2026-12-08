/**
 * 📊 JG 포털 새벽 E4B 리포트용 RBAC 격리 데이터 집계기 (reportDataAggregator.service.js)
 * - 사용자별 권한(isAdmin / isServiceAllowed) 및 user_id로 완벽 격리하여 리포트 컨텍스트 수집
 * - 공용 데이터(뉴스룸·가족 위키) + 본인 데이터(내 스크랩함·일정·혈압/복약·자산)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const { db, portalDb } = require('../db');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { ADMIN_USERS } = require('../../config/constants');
const {
    fetchBloodSummary,
    fetchAssetSummary,
    fetchPersonalCalendar,
    fetchFamilyCalendar
} = require('../ai/aiDataFetchers.service');
const { getTopNewsIssues } = require('../newsHeadline.service');
const { getWikiSummary } = require('../wikiSummary.service');
const { listRecentUserClips, ensureUserClipSchema } = require('../search/userClipStore.service');
const { outingDb } = require('../outing/outingDb.service');

function isAdmin(user) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (user.username && ADMIN_USERS && (ADMIN_USERS.has ? ADMIN_USERS.has(user.username) : ADMIN_USERS.includes(user.username))) {
        return true;
    }
    return false;
}

function getKstDateInfo() {
    const now = new Date();
    const kstStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }); // YYYY-MM-DD
    const kstDate = new Date(`${kstStr}T00:00:00+09:00`);
    const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    const dayLabel = dayNames[kstDate.getDay()];

    // ISO 주차 계산 (예: 2026-W50)
    const tmp = new Date(Date.UTC(kstDate.getFullYear(), kstDate.getMonth(), kstDate.getDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
    const weekKey = `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;

    return {
        todayKst: kstStr,
        dayLabel,
        weekKey
    };
}

function dbGetAsync(conn, sql, params = []) {
    return new Promise((resolve) => {
        conn.get(sql, params, (err, row) => resolve(err ? null : (row || null)));
    });
}

function dbAllAsync(conn, sql, params = []) {
    return new Promise((resolve) => {
        conn.all(sql, params, (err, rows) => resolve(err || !Array.isArray(rows) ? [] : rows));
    });
}

/**
 * 최근 7일 혈압 평균, 복약 일수(레거시+신규 병합), 예정 병원, 아이 열 기록 집계 (권한자 본인 전용)
 */
async function fetchWeeklyBloodStats(user, todayKst, endDateKst) {
    if (!user || (!isAdmin(user) && !isServiceAllowed(user, 'blood'))) return null;
    const userId = user.username || 'admin';
    const admin = isAdmin(user);
    const scopeSql = admin ? `(user_id = 'admin' OR user_id = ? OR user_id IS NULL)` : `user_id = ?`;

    const [bpRow, medLogRows, legacyMedRows, hospitalRows, feverRows] = await Promise.all([
        dbGetAsync(
            db,
            `SELECT COUNT(*) AS cnt,
                    ROUND(AVG(systolic), 1) AS avg_sys,
                    ROUND(AVG(diastolic), 1) AS avg_dia,
                    ROUND(AVG(pulse), 1) AS avg_pulse
             FROM records
             WHERE ${scopeSql} AND systolic IS NOT NULL
               AND measured_at >= datetime('now', 'localtime', '-7 days')`,
            [userId]
        ),
        dbAllAsync(
            db,
            `SELECT DISTINCT substr(log_date, 1, 10) AS d
             FROM health_medication_logs
             WHERE ${scopeSql} AND status = 'taken'
               AND substr(log_date, 1, 10) >= date('now', 'localtime', '-6 days')`,
            [userId]
        ),
        dbAllAsync(
            db,
            `SELECT DISTINCT substr(measured_at, 1, 10) AS d
             FROM records
             WHERE ${scopeSql} AND medication_time IS NOT NULL AND TRIM(medication_time) != ''
               AND substr(measured_at, 1, 10) >= date('now', 'localtime', '-6 days')`,
            [userId]
        ),
        dbAllAsync(
            db,
            `SELECT next_visit_date, hospital_name, department, target_label
             FROM hospital_visits
             WHERE (${scopeSql} OR share_with_family = 1)
               AND next_visit_date IS NOT NULL
               AND next_visit_date >= ? AND next_visit_date <= ?
             ORDER BY next_visit_date ASC
             LIMIT 5`,
            [userId, todayKst, endDateKst]
        ),
        dbAllAsync(
            db,
            `SELECT child_label, COUNT(*) AS cnt, MAX(fever_temp) AS max_temp
             FROM health_fever_logs
             WHERE substr(taken_at, 1, 10) >= date('now', 'localtime', '-6 days')
             GROUP BY child_label
             LIMIT 4`
        )
    ]);

    const medDateSet = new Set();
    medLogRows.forEach((r) => { if (r && r.d) medDateSet.add(r.d); });
    legacyMedRows.forEach((r) => { if (r && r.d) medDateSet.add(r.d); });

    return {
        measureCount: Number(bpRow?.cnt || 0),
        avgSys: bpRow?.avg_sys || null,
        avgDia: bpRow?.avg_dia || null,
        avgPulse: bpRow?.avg_pulse || null,
        medDays: Math.min(7, medDateSet.size),
        upcomingHospitals: hospitalRows.map((h) => ({
            date: h.next_visit_date,
            name: h.hospital_name || '병원',
            department: h.department || '',
            target: h.target_label || ''
        })),
        childFevers: feverRows.map((f) => ({
            childLabel: f.child_label || '아이',
            count: Number(f.cnt || 0),
            maxTemp: f.max_temp ? Number(f.max_temp) : null
        }))
    };
}

/**
 * 최근 7일 사용자 메모 조회 (user_id 격리)
 */
async function fetchWeeklyMemos(user) {
    const userId = user?.username || 'admin';
    const scopeSql = isAdmin(user) ? `(user_id = ? OR user_id = 'admin')` : `user_id = ?`;
    const rows = await dbAllAsync(
        portalDb,
        `SELECT title, content, category, substr(updated_at, 1, 10) AS updated_date
         FROM user_memos
         WHERE ${scopeSql}
           AND updated_at >= datetime('now', 'localtime', '-7 days')
         ORDER BY is_pinned DESC, updated_at DESC
         LIMIT 6`,
        [userId]
    );
    return rows.map((r) => ({
        title: String(r.title || '').trim(),
        content: String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 90),
        category: r.category || '메모',
        updatedDate: r.updated_date || ''
    }));
}

/**
 * 최근 7일 가족 나들이 방문 기록 + 향후 7일 예정 여행 조회 (공용 가족 데이터)
 */
async function fetchWeeklyOutings(pastStartDate, todayKst, endDate) {
    if (!outingDb) return { visits: [], trips: [] };
    const [visits, trips] = await Promise.all([
        dbAllAsync(
            outingDb,
            `SELECT v.visited_date, v.rating, v.comment, p.name AS place_name, p.region
             FROM outing_visits v
             LEFT JOIN outing_places p ON p.id = v.place_id
             WHERE v.visited_date >= ? AND v.visited_date <= ?
             ORDER BY v.visited_date DESC
             LIMIT 5`,
            [pastStartDate, todayKst]
        ),
        dbAllAsync(
            outingDb,
            `SELECT title, trip_type, start_date, end_date, region, status
             FROM outing_trips
             WHERE end_date >= ? AND start_date <= ?
             ORDER BY start_date ASC
             LIMIT 4`,
            [todayKst, endDate]
        )
    ]);
    return {
        visits: visits.map((v) => ({
            date: v.visited_date || '',
            place: v.place_name || '나들이',
            region: v.region || '',
            rating: Number(v.rating || 0),
            comment: String(v.comment || '').trim().slice(0, 70)
        })),
        trips: trips.map((t) => ({
            title: t.title || '가족 여행',
            tripType: t.trip_type || '당일치기',
            startDate: t.start_date || '',
            endDate: t.end_date || '',
            region: t.region || ''
        }))
    };
}

/**
 * 활성 포털 사용자 목록 조회 (새벽 배치 대상)
 */
async function listActivePortalUsers() {
    return new Promise((resolve) => {
        db.all(
            `SELECT username, role, nickname, allowed_services, weather_city
             FROM users WHERE COALESCE(is_registered, 1) = 1 ORDER BY rowid ASC`,
            [],
            (err, rows) => {
                if (err || !Array.isArray(rows) || !rows.length) {
                    return resolve([{ username: 'upt0731', role: 'admin', nickname: '관리자', allowed_services: '["all"]' }]);
                }
                resolve(rows.map((r) => ({
                    username: r.username,
                    role: r.role || 'family',
                    nickname: r.nickname || r.username,
                    allowed_services: r.allowed_services || null,
                    weather_city: r.weather_city || 'Seoul'
                })));
            }
        );
    });
}

function mergeCalendarEvents(personalCal, familyCal) {
    const merged = [
        ...((personalCal && Array.isArray(personalCal.events)) ? personalCal.events : []),
        ...((familyCal && Array.isArray(familyCal.events)) ? familyCal.events : [])
    ].map((ev) => ({
        event_date: ev.date || ev.event_date || '',
        event_time: ev.time || ev.event_time || '',
        title: ev.title || '일정'
    })).sort((a, b) => `${a.event_date} ${a.event_time}`.localeCompare(`${b.event_date} ${b.event_time}`));
    return merged;
}

/**
 * 사용자별 데일리/주간 리포트 원천 데이터 집계
 */
async function aggregateUserReportData(user, reportType = 'daily') {
    await ensureUserClipSchema();
    const userId = user.username || 'admin';
    const isWeekly = reportType === 'weekly';
    const lookbackMs = Date.now() - (isWeekly ? 7 : 1) * 24 * 60 * 60 * 1000;
    const dateInfo = getKstDateInfo();

    const startDate = dateInfo.todayKst;
    const pastStartDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const yesterdayDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const endDateObj = new Date(Date.now() + (isWeekly ? 7 : 2) * 24 * 60 * 60 * 1000);
    const endDate = endDateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

    const [
        clips,
        newsIssues,
        personalCal,
        familyCal,
        pastPersonalCal,
        pastFamilyCal,
        bloodToday,
        bloodWeekly,
        assetSummary,
        wikiSummary,
        memos,
        outings
    ] = await Promise.all([
        listRecentUserClips(userId, lookbackMs, isWeekly ? 10 : 6).catch(() => []),
        Promise.resolve().then(() => getTopNewsIssues(isWeekly ? 6 : 5)).catch(() => []),
        fetchPersonalCalendar(user, startDate, endDate).catch(() => null),
        fetchFamilyCalendar(startDate, endDate).catch(() => null),
        isWeekly ? fetchPersonalCalendar(user, pastStartDate, yesterdayDate).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchFamilyCalendar(pastStartDate, yesterdayDate).catch(() => null) : Promise.resolve(null),
        fetchBloodSummary(user).catch(() => null),
        isWeekly ? fetchWeeklyBloodStats(user, startDate, endDate).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchAssetSummary(user).catch(() => null) : Promise.resolve(null),
        isWeekly ? Promise.resolve().then(() => getWikiSummary()).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchWeeklyMemos(user).catch(() => []) : Promise.resolve([]),
        isWeekly ? fetchWeeklyOutings(pastStartDate, startDate, endDate).catch(() => ({ visits: [], trips: [] })) : Promise.resolve({ visits: [], trips: [] })
    ]);

    return {
        user: {
            username: userId,
            nickname: user.nickname || userId,
            role: user.role || 'family'
        },
        reportType: isWeekly ? 'weekly' : 'daily',
        periodKey: isWeekly ? dateInfo.weekKey : dateInfo.todayKst,
        dateInfo,
        clips: Array.isArray(clips) ? clips : [],
        news: Array.isArray(newsIssues) ? newsIssues : [],
        calendar: { events: mergeCalendarEvents(personalCal, familyCal) },
        pastCalendar: { events: isWeekly ? mergeCalendarEvents(pastPersonalCal, pastFamilyCal) : [] },
        bloodToday: bloodToday || null,
        bloodWeekly: bloodWeekly || null,
        assetSummary: assetSummary || null,
        wikiSummary: wikiSummary || null,
        memos: Array.isArray(memos) ? memos : [],
        outings: outings || { visits: [], trips: [] }
    };
}

module.exports = {
    getKstDateInfo,
    listActivePortalUsers,
    aggregateUserReportData
};
