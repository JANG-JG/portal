/**
 * 🗺️🎒 JG 포털 AI 비서 - 나들이·어린이 학습실 통합 컨텍스트 수집기 (aiOutingStudyContext.service.js)
 * - 읽기 전용 조회 전용 (AI 도구·컨텍스트 라우터·데일리 브리핑 공용)
 * - 권한 격리: outing(관리자 또는 outing 허용) / study(관리자 또는 study 허용, kid 계정 차단)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 & SQL 파라미터 바인딩
 */

const { portalDb } = require('../db');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { dbAll: outingDbAll, dbGet: outingDbGet } = require('../outing/outingDb.service');
const { ADMIN_USERS } = require('../../config/constants');

function isAdmin(user) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return !!(user.username && ADMIN_USERS && (ADMIN_USERS.has ? ADMIN_USERS.has(user.username) : ADMIN_USERS.includes(user.username)));
}

function getKstDateOffset(offsetDays = 0) {
    const target = new Date(Date.now() + offsetDays * 86400000);
    return target.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function dbAllSafe(targetDb, sql, params = []) {
    return new Promise((resolve) => {
        if (!targetDb || typeof targetDb.all !== 'function') return resolve([]);
        targetDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
    });
}

function parseJsonArray(raw) {
    try {
        const parsed = JSON.parse(raw || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

/**
 * 🗺️ 나들이 컨텍스트 (찜 목록 · 최근 방문 이력 · 예정 여행 · 확정 주말 픽)
 */
async function fetchOutingContext(user, query = '') {
    if (!user) return null;
    if (!isAdmin(user) && !isServiceAllowed(user, 'outing')) return null;

    const today = getKstDateOffset(0);
    const cleanQuery = String(query || '').trim().toLowerCase().slice(0, 40);

    try {
        const [wishRows, voteRows, visitRows, tripRows, pickRow, countRow] = await Promise.all([
            outingDbAll(
                `SELECT id, name, category, region, indoor_outdoor, tags_json, memo, created_at
                 FROM outing_places
                 WHERE status = 'wishlist'
                 ORDER BY id DESC LIMIT 40`
            ).catch(() => []),
            outingDbAll(
                `SELECT place_id, COUNT(*) AS cnt FROM outing_votes GROUP BY place_id`
            ).catch(() => []),
            outingDbAll(
                `SELECT v.place_id, v.visited_date, v.rating, v.revisit_badge, v.comment,
                        p.name, p.category, p.region
                 FROM outing_visits v
                 INNER JOIN outing_places p ON p.id = v.place_id
                 ORDER BY v.visited_date DESC, v.id DESC LIMIT 5`
            ).catch(() => []),
            outingDbAll(
                `SELECT id, title, trip_type, start_date, end_date, region, status
                 FROM outing_trips
                 WHERE end_date >= ?
                 ORDER BY start_date ASC LIMIT 3`,
                [today]
            ).catch(() => []),
            outingDbGet(
                `SELECT wp.weekend_sat, wp.weekend_sun, wp.confirmed_date, wp.confirmed_place_id,
                        p.name AS place_name, p.region AS place_region
                 FROM outing_weekly_picks wp
                 LEFT JOIN outing_places p ON p.id = wp.confirmed_place_id
                 ORDER BY wp.weekend_sat DESC LIMIT 1`
            ).catch(() => null),
            outingDbGet(
                `SELECT
                    SUM(CASE WHEN status = 'wishlist' THEN 1 ELSE 0 END) AS wishlist_cnt,
                    SUM(CASE WHEN status IN ('visited', 'favorite') THEN 1 ELSE 0 END) AS visited_cnt
                 FROM outing_places`
            ).catch(() => null)
        ]);

        const voteMap = new Map(voteRows.map((r) => [r.place_id, Number(r.cnt || 0)]));
        const mappedWish = wishRows.map((r) => {
            const tags = parseJsonArray(r.tags_json);
            const hay = `${r.name || ''} ${r.region || ''} ${r.category || ''} ${tags.join(' ')}`.toLowerCase();
            const isMatch = cleanQuery ? hay.includes(cleanQuery) : false;
            return {
                name: r.name,
                category: r.category || '나들이',
                region: r.region || '',
                indoorOutdoor: r.indoor_outdoor || 'both',
                tags: tags.slice(0, 4),
                votes: voteMap.get(r.id) || 0,
                isMatch
            };
        });

        mappedWish.sort((a, b) => {
            if (cleanQuery && a.isMatch !== b.isMatch) return a.isMatch ? -1 : 1;
            return b.votes - a.votes;
        });

        const wishlist = mappedWish.slice(0, 8).map(({ isMatch, ...rest }) => rest);
        const recentVisits = visitRows.map((r) => ({
            name: r.name,
            category: r.category || '나들이',
            region: r.region || '',
            visitedDate: r.visited_date || '',
            rating: Number(r.rating || 0),
            revisitBadge: Number(r.revisit_badge || 0) === 1,
            comment: String(r.comment || '').slice(0, 60)
        }));
        const upcomingTrips = tripRows.map((r) => ({
            title: r.title,
            tripType: r.trip_type || '당일치기',
            startDate: r.start_date,
            endDate: r.end_date,
            region: r.region || '',
            status: r.status || 'planning'
        }));

        let weekendPick = null;
        if (pickRow && pickRow.confirmed_place_id && pickRow.place_name) {
            const targetDate = pickRow.confirmed_date || pickRow.weekend_sat || '';
            if (!targetDate || targetDate >= today) {
                weekendPick = {
                    placeName: pickRow.place_name,
                    region: pickRow.place_region || '',
                    date: targetDate
                };
            }
        }

        const wishlistCount = Number(countRow?.wishlist_cnt ?? wishRows.length);
        const visitedCount = Number(countRow?.visited_cnt ?? 0);

        return {
            available: wishlist.length > 0 || recentVisits.length > 0 || upcomingTrips.length > 0 || Boolean(weekendPick),
            today,
            wishlistCount,
            visitedCount,
            wishlist,
            recentVisits,
            upcomingTrips,
            weekendPick
        };
    } catch (_) {
        return {
            available: false,
            today,
            wishlistCount: 0,
            visitedCount: 0,
            wishlist: [],
            recentVisits: [],
            upcomingTrips: [],
            weekendPick: null
        };
    }
}

/**
 * 🎒 어린이 학습실 컨텍스트 (오늘 미션 · 7일 완료 · 포인트 · 포켓몬 도감 · 대기 쿠폰)
 */
async function fetchStudyContext(user) {
    if (!user || user.role === 'kid') return null;
    if (!isAdmin(user) && !isServiceAllowed(user, 'study')) return null;

    const today = getKstDateOffset(0);
    const sevenDaysAgo = getKstDateOffset(-6);

    const [profiles, todayMissions, weekRows, balances, pokedexRows, pendingCoupons] = await Promise.all([
        dbAllSafe(portalDb, `SELECT id, display_name, avatar_emoji FROM study_profiles ORDER BY birth_year ASC, id ASC`),
        dbAllSafe(portalDb, `SELECT child_id, subject, status FROM study_daily_missions WHERE mission_date = ?`, [today]),
        dbAllSafe(
            portalDb,
            `SELECT child_id, COUNT(*) AS cnt FROM study_daily_missions WHERE mission_date >= ? AND status = 'completed' GROUP BY child_id`,
            [sevenDaysAgo]
        ),
        dbAllSafe(portalDb, `SELECT owner_id, points FROM study_point_balances`),
        dbAllSafe(
            portalDb,
            `SELECT child_id, COUNT(DISTINCT pokemon_id) AS cnt FROM study_pokemon_pokedex GROUP BY child_id`
        ),
        dbAllSafe(
            portalDb,
            `SELECT child_id, coupon_title, cost_points, requested_at
             FROM study_coupon_purchases WHERE status = 'requested' ORDER BY id DESC LIMIT 5`
        )
    ]);

    const pointMap = new Map(balances.map((b) => [b.owner_id, Number(b.points || 0)]));
    const weekMap = new Map(weekRows.map((r) => [r.child_id, Number(r.cnt || 0)]));
    const pokedexMap = new Map(pokedexRows.map((r) => [r.child_id, Number(r.cnt || 0)]));

    const children = profiles.map((p) => {
        const myMissions = todayMissions.filter((m) => m.child_id === p.id);
        const completedCount = myMissions.filter((m) => m.status === 'completed').length;
        return {
            id: p.id,
            name: p.display_name,
            emoji: p.avatar_emoji || '🧒',
            todayTotalMissions: myMissions.length,
            todayCompletedMissions: completedCount,
            weekCompletedMissions: weekMap.get(p.id) || 0,
            points: pointMap.get(p.id) || 0,
            pokemonCount: pokedexMap.get(p.id) || 0
        };
    });

    return {
        available: children.length > 0,
        today,
        children,
        pendingCoupons: pendingCoupons.map((c) => ({
            childId: c.child_id,
            title: c.coupon_title,
            costPoints: c.cost_points
        }))
    };
}

/**
 * 🗣️ 나들이 컨텍스트 한국어 팩트 포맷터 (경량 모델 친화)
 */
function formatOutingContextText(data) {
    if (!data || !data.available) {
        return '- 등록된 나들이 찜·방문 이력이 아직 없습니다.';
    }
    const lines = [];
    lines.push(`- 전체 현황: 찜한 곳 ${data.wishlistCount || 0}곳, 다녀온 곳 ${data.visitedCount || 0}곳`);

    if (data.weekendPick && data.weekendPick.placeName) {
        const regionTag = data.weekendPick.region ? ` (${data.weekendPick.region})` : '';
        lines.push(`- 확정 주말 나들이: ${data.weekendPick.placeName}${regionTag} · ${data.weekendPick.date || '이번 주말'}`);
    }
    if (Array.isArray(data.upcomingTrips) && data.upcomingTrips.length > 0) {
        lines.push('- 예정된 가족 여행:');
        data.upcomingTrips.forEach((t) => {
            lines.push(`  - ${t.title} (${t.tripType}, ${t.startDate}~${t.endDate}${t.region ? `, ${t.region}` : ''})`);
        });
    }
    if (Array.isArray(data.wishlist) && data.wishlist.length > 0) {
        lines.push('- 찜한 나들이·맛집 목록:');
        data.wishlist.forEach((w) => {
            const extra = [w.category, w.region, w.votes > 0 ? `좋아요 ${w.votes}` : ''].filter(Boolean).join(' · ');
            lines.push(`  - ${w.name}${extra ? ` (${extra})` : ''}`);
        });
    }
    if (Array.isArray(data.recentVisits) && data.recentVisits.length > 0) {
        lines.push('- 최근 다녀온 곳:');
        data.recentVisits.forEach((v) => {
            const star = v.rating > 0 ? `별점 ${v.rating}점` : '';
            const revisit = v.revisitBadge ? '재방문 추천' : '';
            const meta = [v.visitedDate, v.region, star, revisit].filter(Boolean).join(' · ');
            lines.push(`  - ${v.name}${meta ? ` (${meta})` : ''}${v.comment ? ` - ${v.comment}` : ''}`);
        });
    }
    return lines.join('\n');
}

/**
 * 🗣️ 어린이 학습실 컨텍스트 한국어 팩트 포맷터
 */
function formatStudyContextText(data) {
    if (!data || !data.available || !Array.isArray(data.children) || data.children.length === 0) {
        return '- 등록된 아이 학습 프로필이 없습니다.';
    }
    const lines = [`- 기준일: ${data.today}`];
    data.children.forEach((c) => {
        const parts = [
            `오늘 미션 ${c.todayCompletedMissions}/${c.todayTotalMissions}건 완료`,
            `최근 7일 ${c.weekCompletedMissions || 0}건 완료`,
            `보유 포인트 ${c.points}P`
        ];
        if (c.pokemonCount > 0) parts.push(`포켓몬 도감 ${c.pokemonCount}마리`);
        lines.push(`- ${c.emoji} ${c.name}: ${parts.join(', ')}`);
    });
    if (Array.isArray(data.pendingCoupons) && data.pendingCoupons.length > 0) {
        lines.push(`- 승인 대기 중인 보상 쿠폰: ${data.pendingCoupons.map((p) => `${p.title}(${p.costPoints}P)`).join(', ')}`);
    }
    return lines.join('\n');
}

module.exports = {
    fetchOutingContext,
    fetchStudyContext,
    formatOutingContextText,
    formatStudyContextText
};
