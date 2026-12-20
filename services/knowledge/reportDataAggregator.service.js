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
    fetchFamilyCalendar,
    fetchWeather
} = require('../ai/aiDataFetchers.service');
const {
    getTopNewsIssues,
    getWeeklyTopNewsIssues,
    getDailyWeatherSummary
} = require('../newsHeadline.service');
const { getWikiSummary } = require('../wikiSummary.service');
const { listRecentUserClips, ensureUserClipSchema } = require('../search/userClipStore.service');
const { outingDb } = require('../outing/outingDb.service');
const { decryptMemoText } = require('../crypto.service');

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
        })),
        ...(await (async () => {
            try {
                const { loadAllChildrenGrowthAndSchedule, maskChildLabelForAi } = require('../childHealthSchedule.util');
                const childList = await loadAllChildrenGrowthAndSchedule(db, todayKst);
                const childUpcomingVaccines = [];
                const recentChildGrowth = [];
                childList.forEach((c, idx) => {
                    const alias = maskChildLabelForAi(c.childLabel, idx);
                    if (c.latestMeasuredDate && (c.heightCm || c.weightKg)) {
                        const ageDays = Math.round((Date.parse(`${todayKst}T12:00:00+09:00`) - Date.parse(`${c.latestMeasuredDate}T12:00:00+09:00`)) / 86400000);
                        if (ageDays >= 0 && ageDays <= 30) {
                            recentChildGrowth.push({ alias, heightCm: c.heightCm, heightPercentile: c.heightPercentile, weightKg: c.weightKg, weightPercentile: c.weightPercentile, measuredDate: c.latestMeasuredDate });
                        }
                    }
                    (c.schedule || []).forEach((v) => {
                        if (v.status === 'pending' && v.days_until !== null && v.days_until >= -7 && v.days_until <= 14) {
                            childUpcomingVaccines.push({ alias, title: v.title, targetDate: v.target_date, daysUntil: v.days_until });
                        }
                    });
                });
                return { childUpcomingVaccines: childUpcomingVaccines.slice(0, 5), recentChildGrowth: recentChildGrowth.slice(0, 4) };
            } catch (_) {
                return { childUpcomingVaccines: [], recentChildGrowth: [] };
            }
        })())
    };
}

function safeDecryptMemo(text, ownerId) {
    if (!text) return '';
    try {
        const dec = decryptMemoText(text, ownerId);
        if (!dec || dec === '🔒 [암호화된 메모]') return '';
        return String(dec);
    } catch (_) {
        return '';
    }
}

/**
 * 최근 7일 사용자 메모 조회 (user_id 격리 + 복호화)
 */
async function fetchWeeklyMemos(user) {
    const userId = user?.username || 'admin';
    const scopeSql = isAdmin(user) ? `(user_id = ? OR user_id = 'admin')` : `user_id = ?`;
    const rows = await dbAllAsync(
        portalDb,
        `SELECT user_id, title, content, category, substr(updated_at, 1, 10) AS updated_date
         FROM user_memos
         WHERE ${scopeSql}
           AND updated_at >= datetime('now', 'localtime', '-7 days')
         ORDER BY is_pinned DESC, updated_at DESC
         LIMIT 6`,
        [userId]
    );
    return rows.map((r) => {
        const ownerId = r.user_id || userId;
        const decTitle = safeDecryptMemo(r.title, ownerId).trim();
        const decContent = safeDecryptMemo(r.content, ownerId).replace(/\s+/g, ' ').trim().slice(0, 100);
        return {
            title: decTitle,
            content: decContent,
            category: r.category || '메모',
            updatedDate: r.updated_date || ''
        };
    }).filter((m) => m.title || m.content);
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

function normalizeCalendarEvents(cal) {
    if (!cal || !Array.isArray(cal.events)) return [];
    return cal.events.map((ev) => ({
        event_date: ev.date || ev.event_date || '',
        event_time: ev.time || ev.event_time || '',
        title: ev.title || '일정'
    })).sort((a, b) => `${a.event_date} ${a.event_time}`.localeCompare(`${b.event_date} ${b.event_time}`));
}

function mergeCalendarEvents(personalCal, familyCal) {
    return [
        ...normalizeCalendarEvents(personalCal),
        ...normalizeCalendarEvents(familyCal)
    ].sort((a, b) => `${a.event_date} ${a.event_time}`.localeCompare(`${b.event_date} ${b.event_time}`));
}

async function fetchBriefingWeather(todayKst, city = 'Seoul') {
    try {
        const dbWeather = await getDailyWeatherSummary(todayKst);
        if (dbWeather && dbWeather.weather_info && dbWeather.date === todayKst) {
            return String(dbWeather.weather_info).replace(/\s+/g, ' ').trim().slice(0, 140);
        }
    } catch (_) {}
    try {
        const live = await fetchWeather(city || 'Seoul');
        if (live && live.available) {
            const parts = [
                live.city || city || '서울',
                live.description || live.condition || '',
                live.temp !== undefined ? `${live.temp}℃` : '',
                (live.minTemp !== undefined && live.maxTemp !== undefined) ? `(최저 ${live.minTemp}℃ / 최고 ${live.maxTemp}℃)` : ''
            ].filter(Boolean);
            if (parts.length) return parts.join(' ');
        }
    } catch (_) {}
    return '';
}

/**
 * 전 가족 공용 데이터 집계 (날씨·핵심 뉴스·가족 일정·나들이·가족 위키)
 */
async function aggregateSharedReportData(reportType = 'daily', weatherCity = 'Seoul') {
    const isWeekly = reportType === 'weekly';
    const dateInfo = getKstDateInfo();
    const startDate = dateInfo.todayKst;
    const pastStartDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const yesterdayDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const endDate = new Date(Date.now() + (isWeekly ? 7 : 2) * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

    const [
        weatherSummary,
        newsIssues,
        familyCal,
        pastFamilyCal,
        wikiSummary,
        outings
    ] = await Promise.all([
        isWeekly ? Promise.resolve('') : fetchBriefingWeather(startDate, weatherCity),
        isWeekly
            ? Promise.resolve().then(() => getWeeklyTopNewsIssues(6)).catch(() => [])
            : Promise.resolve().then(() => getTopNewsIssues(startDate, 5)).catch(() => []),
        fetchFamilyCalendar(startDate, endDate).catch(() => null),
        isWeekly ? fetchFamilyCalendar(pastStartDate, yesterdayDate).catch(() => null) : Promise.resolve(null),
        isWeekly ? Promise.resolve().then(() => getWikiSummary()).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchWeeklyOutings(pastStartDate, startDate, endDate).catch(() => ({ visits: [], trips: [] })) : Promise.resolve({ visits: [], trips: [] })
    ]);

    return {
        reportType: isWeekly ? 'weekly' : 'daily',
        periodKey: isWeekly ? dateInfo.weekKey : dateInfo.todayKst,
        dateInfo,
        startDate,
        pastStartDate,
        yesterdayDate,
        endDate,
        weatherSummary: weatherSummary || '',
        news: Array.isArray(newsIssues) ? newsIssues : [],
        familyCalendar: { events: normalizeCalendarEvents(familyCal) },
        pastFamilyCalendar: { events: isWeekly ? normalizeCalendarEvents(pastFamilyCal) : [] },
        wikiSummary: wikiSummary || null,
        outings: outings || { visits: [], trips: [] }
    };
}

/**
 * 사용자별 개인 데이터 존재 여부 판별 (없으면 공용 브리핑만 즉시 재사용)
 */
function hasPersonalReportData(agg) {
    if (!agg) return false;
    const hasPersonalCal = Boolean(agg.personalCalendar?.events?.length || agg.pastPersonalCalendar?.events?.length);
    const hasBloodToday = Boolean(agg.bloodToday && agg.bloodToday.available);
    const hasBloodWeekly = Boolean(
        agg.bloodWeekly && (
            agg.bloodWeekly.measureCount > 0 ||
            agg.bloodWeekly.medDays > 0 ||
            agg.bloodWeekly.upcomingHospitals?.length ||
            agg.bloodWeekly.childFevers?.length ||
            agg.bloodWeekly.childUpcomingVaccines?.length ||
            agg.bloodWeekly.recentChildGrowth?.length
        )
    );
    const hasAsset = Boolean(agg.assetSummary && agg.assetSummary.available && Number(agg.assetSummary.totalValuationKrw || 0) > 0);
    const hasClips = Boolean(Array.isArray(agg.clips) && agg.clips.length > 0);
    const hasMemos = Boolean(Array.isArray(agg.memos) && agg.memos.length > 0);
    return hasPersonalCal || hasBloodToday || hasBloodWeekly || hasAsset || hasClips || hasMemos;
}

/**
 * 사용자별 데일리/주간 리포트 원천 데이터 집계 (sharedOverride 전달 시 공용 데이터 재사용)
 */
async function aggregateUserReportData(user, reportType = 'daily', sharedOverride = null) {
    await ensureUserClipSchema();
    const userId = user.username || 'admin';
    const isWeekly = reportType === 'weekly';
    const lookbackMs = Date.now() - (isWeekly ? 7 : 1) * 24 * 60 * 60 * 1000;
    const shared = sharedOverride || await aggregateSharedReportData(reportType, user.weather_city || 'Seoul');
    const { dateInfo, startDate, pastStartDate, yesterdayDate, endDate } = shared;

    const [
        clips,
        personalCal,
        pastPersonalCal,
        bloodToday,
        bloodWeekly,
        assetSummary,
        memos
    ] = await Promise.all([
        listRecentUserClips(userId, lookbackMs, isWeekly ? 8 : 5).catch(() => []),
        fetchPersonalCalendar(user, startDate, endDate).catch(() => null),
        isWeekly ? fetchPersonalCalendar(user, pastStartDate, yesterdayDate).catch(() => null) : Promise.resolve(null),
        fetchBloodSummary(user).catch(() => null),
        isWeekly ? fetchWeeklyBloodStats(user, startDate, endDate).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchAssetSummary(user).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchWeeklyMemos(user).catch(() => []) : Promise.resolve([])
    ]);

    const normPersonalCal = { events: normalizeCalendarEvents(personalCal) };
    const normPastPersonalCal = { events: isWeekly ? normalizeCalendarEvents(pastPersonalCal) : [] };

    return {
        user: {
            username: userId,
            nickname: user.nickname || userId,
            role: user.role || 'family'
        },
        reportType: shared.reportType,
        periodKey: shared.periodKey,
        dateInfo,
        weatherSummary: shared.weatherSummary,
        clips: Array.isArray(clips) ? clips : [],
        news: shared.news,
        familyCalendar: shared.familyCalendar,
        pastFamilyCalendar: shared.pastFamilyCalendar,
        personalCalendar: normPersonalCal,
        pastPersonalCalendar: normPastPersonalCal,
        calendar: { events: mergeCalendarEvents(normPersonalCal, shared.familyCalendar) },
        pastCalendar: { events: isWeekly ? mergeCalendarEvents(normPastPersonalCal, shared.pastFamilyCalendar) : [] },
        bloodToday: bloodToday || null,
        bloodWeekly: bloodWeekly || null,
        assetSummary: assetSummary || null,
        wikiSummary: shared.wikiSummary,
        memos: Array.isArray(memos) ? memos : [],
        outings: shared.outings
    };
}

module.exports = {
    getKstDateInfo,
    listActivePortalUsers,
    aggregateSharedReportData,
    aggregateUserReportData,
    hasPersonalReportData
};
