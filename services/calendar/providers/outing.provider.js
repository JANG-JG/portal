/**
 * 🗺️ 스마트 캘린더: 나들이·여행 프로바이더 (outing.provider.js)
 * - outing_trips (여행 일정), outing_visits (다녀온 기록), outing_weekly_picks (확정 계획) 통합 반환
 * - 로컬 WAL SQLite 읽기 전용 조회 및 개별 테이블 오류 격리
 */
const { dbAll } = require('../../outing/outingDb.service');

const OUTING_ACTION_URL = '/outing.html';
const OUTING_ACTION_LABEL = '나들이 →';

function expandDateRange(startStr, endStr, maxDays = 14) {
    const startClean = String(startStr || '').slice(0, 10);
    const endClean = String(endStr || startClean).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startClean)) return [];
    const safeEnd = /^\d{4}-\d{2}-\d{2}$/.test(endClean) ? endClean : startClean;

    const dates = [];
    const start = new Date(`${startClean}T00:00:00Z`);
    const end = new Date(`${safeEnd}T00:00:00Z`);
    if (Number.isNaN(start.getTime())) return [];
    const effectiveEnd = Number.isNaN(end.getTime()) || end < start ? start : end;

    const cursor = new Date(start.getTime());
    while (cursor <= effectiveEnd && dates.length < maxDays) {
        dates.push(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return dates;
}

async function safeDbAll(sql, params = []) {
    try {
        const rows = await dbAll(sql, params);
        return Array.isArray(rows) ? rows : [];
    } catch (_) {
        return [];
    }
}

async function fetchOutingEvents() {
    const [trips, visits, picks] = await Promise.all([
        safeDbAll(`
            SELECT id, title, trip_type, start_date, end_date, region, status, ai_summary
            FROM outing_trips
            ORDER BY start_date DESC, id DESC
            LIMIT 60
        `),
        safeDbAll(`
            SELECT v.id, v.place_id, v.visited_date, v.rating, v.revisit_badge, v.comment,
                   p.name AS place_name, p.category, p.region
            FROM outing_visits v
            JOIN outing_places p ON p.id = v.place_id
            ORDER BY v.visited_date DESC, v.id DESC
            LIMIT 200
        `),
        safeDbAll(`
            SELECT wp.week_key, wp.confirmed_place_id, wp.confirmed_date,
                   p.name AS place_name, p.category, p.region
            FROM outing_weekly_picks wp
            JOIN outing_places p ON p.id = wp.confirmed_place_id
            WHERE wp.confirmed_place_id IS NOT NULL
              AND wp.confirmed_date IS NOT NULL
              AND TRIM(wp.confirmed_date) != ''
            ORDER BY wp.confirmed_date DESC
            LIMIT 40
        `)
    ]);

    const events = [];
    const visitedKeys = new Set();

    // 1. 가족 여행 코스 (기간 확장 최대 14일)
    for (const trip of trips) {
        const range = expandDateRange(trip.start_date, trip.end_date, 14);
        const totalDays = range.length;
        range.forEach((dateStr, idx) => {
            const dayTag = totalDays > 1 ? ` (${idx + 1}/${totalDays}일차)` : '';
            const memoParts = [trip.trip_type, trip.region, trip.ai_summary].filter(Boolean);
            events.push({
                id: `outing-trip-${trip.id}-${dateStr}`,
                title: `🧳 ${trip.title}${dayTag}`,
                date: dateStr,
                type: 'outing-trip',
                source: 'outing',
                category: trip.trip_type || '여행',
                color: '#0284c7',
                actionUrl: OUTING_ACTION_URL,
                actionLabel: OUTING_ACTION_LABEL,
                memo: memoParts.join(' · ').slice(0, 140)
            });
        });
    }

    // 2. 다녀온 나들이 기록
    for (const v of visits) {
        const dateStr = String(v.visited_date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
        visitedKeys.add(`${v.place_id}:${dateStr}`);
        const memoParts = [
            v.category,
            v.region,
            v.rating ? `★ ${v.rating}` : '',
            Number(v.revisit_badge) === 1 ? '재방문 강추' : '',
            v.comment
        ].filter(Boolean);
        events.push({
            id: `outing-visit-${v.id}`,
            title: `📍 ${v.place_name}`,
            date: dateStr,
            type: 'outing-visit',
            source: 'outing',
            category: '방문 기록',
            color: '#0d9488',
            actionUrl: OUTING_ACTION_URL,
            actionLabel: OUTING_ACTION_LABEL,
            memo: memoParts.join(' · ').slice(0, 140)
        });
    }

    // 3. 확정된 주말 나들이 계획 (이미 방문 기록이 있는 날짜는 중복 제외)
    for (const wp of picks) {
        const dateStr = String(wp.confirmed_date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
        if (visitedKeys.has(`${wp.confirmed_place_id}:${dateStr}`)) continue;
        const memoParts = [wp.category, wp.region, '확정된 주말 나들이 계획'].filter(Boolean);
        events.push({
            id: `outing-plan-${wp.week_key}-${wp.confirmed_place_id}`,
            title: `🗺️ ${wp.place_name} (예정)`,
            date: dateStr,
            type: 'outing-plan',
            source: 'outing',
            category: '나들이 계획',
            color: '#0ea5e9',
            actionUrl: OUTING_ACTION_URL,
            actionLabel: OUTING_ACTION_LABEL,
            memo: memoParts.join(' · ').slice(0, 140)
        });
    }

    return events;
}

module.exports = {
    fetchOutingEvents
};
