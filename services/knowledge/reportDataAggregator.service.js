/**
 * 📊 JG 포털 새벽 E4B 리포트용 RBAC 격리 데이터 집계기 (reportDataAggregator.service.js)
 * - 사용자별 권한(isAdmin / isServiceAllowed) 및 user_id로 완벽 격리하여 리포트 컨텍스트 수집
 * - 공용 데이터(뉴스룸·가족 위키) + 본인 데이터(내 스크랩함·일정·혈압/복약·자산)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const { db } = require('../db');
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

/**
 * 최근 7일 혈압 평균 및 복약 일수 집계 (권한자 본인 전용)
 */
async function fetchWeeklyBloodStats(user) {
    if (!user || (!isAdmin(user) && !isServiceAllowed(user, 'blood'))) return null;
    const userId = user.username || 'admin';
    return new Promise((resolve) => {
        db.get(
            `SELECT COUNT(*) AS cnt,
                    ROUND(AVG(systolic), 1) AS avg_sys,
                    ROUND(AVG(diastolic), 1) AS avg_dia,
                    ROUND(AVG(pulse), 1) AS avg_pulse
             FROM records
             WHERE user_id = ? AND systolic IS NOT NULL
               AND measured_at >= datetime('now', 'localtime', '-7 days')`,
            [userId],
            (err, bpRow) => {
                if (err) return resolve(null);
                db.get(
                    `SELECT COUNT(DISTINCT substr(log_date, 1, 10)) AS med_days
                     FROM health_medication_logs
                     WHERE user_id = ? AND status = 'taken'
                       AND log_date >= date('now', 'localtime', '-7 days')`,
                    [userId],
                    (mErr, mRow) => {
                        resolve({
                            measureCount: Number(bpRow?.cnt || 0),
                            avgSys: bpRow?.avg_sys || null,
                            avgDia: bpRow?.avg_dia || null,
                            avgPulse: bpRow?.avg_pulse || null,
                            medDays: mErr ? 0 : Number(mRow?.med_days || 0)
                        });
                    }
                );
            }
        );
    });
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
    const endDateObj = new Date(Date.now() + (isWeekly ? 7 : 2) * 24 * 60 * 60 * 1000);
    const endDate = endDateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });

    const [
        clips,
        newsIssues,
        personalCal,
        familyCal,
        bloodToday,
        bloodWeekly,
        assetSummary,
        wikiSummary
    ] = await Promise.all([
        listRecentUserClips(userId, lookbackMs, isWeekly ? 12 : 6).catch(() => []),
        Promise.resolve().then(() => getTopNewsIssues(isWeekly ? 8 : 5)).catch(() => []),
        fetchPersonalCalendar(user, startDate, endDate).catch(() => null),
        fetchFamilyCalendar(startDate, endDate).catch(() => null),
        fetchBloodSummary(user).catch(() => null),
        isWeekly ? fetchWeeklyBloodStats(user).catch(() => null) : Promise.resolve(null),
        isWeekly ? fetchAssetSummary(user).catch(() => null) : Promise.resolve(null),
        isWeekly ? Promise.resolve().then(() => getWikiSummary()).catch(() => null) : Promise.resolve(null)
    ]);

    const mergedEvents = [
        ...((personalCal && Array.isArray(personalCal.events)) ? personalCal.events : []),
        ...((familyCal && Array.isArray(familyCal.events)) ? familyCal.events : [])
    ].map((ev) => ({
        event_date: ev.date || ev.event_date || '',
        event_time: ev.time || ev.event_time || '',
        title: ev.title || '일정'
    })).sort((a, b) => `${a.event_date} ${a.event_time}`.localeCompare(`${b.event_date} ${b.event_time}`));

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
        calendar: { events: mergedEvents },
        bloodToday: bloodToday || null,
        bloodWeekly: bloodWeekly || null,
        assetSummary: assetSummary || null,
        wikiSummary: wikiSummary || null
    };
}

module.exports = {
    getKstDateInfo,
    listActivePortalUsers,
    aggregateUserReportData
};
