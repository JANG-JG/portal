/**
 * 🗺️ 우리 가족 나들이·맛집 API 라우터 (/api/outing/*)
 * - 독립 SQLite DB(portal/data/outing.db) 기반 CRUD + 가족 ❤️ 투표 + 방문 기록/경비 + 캘린더 연동
 * - 모든 엔드포인트 로그인 인증 필수, 삭제 권한 검증, SQL 파라미터 바인딩 준수
 */
const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const { ADMIN_USERS } = require('../config/constants');
const { invalidateSummaryCache } = require('../services/portalSummary.service');
const { isServiceAllowed } = require('../services/moduleRegistry.service');
const { dbRun, dbGet, dbAll, writeOutingLog } = require('../services/outing/outingDb.service');
const { attachPreviewPhotosToPlaces } = require('../services/outing/outingAlbumSync.service');
const {
    VALID_CATEGORIES,
    VALID_INDOOR,
    VALID_TAGS,
    searchKakaoPlace,
    parseOutingInput
} = require('../services/outing/outingParser.service');
const {
    VALID_THEMES,
    discoverPlaces,
    discoverNearbySecondary
} = require('../services/outing/outingDiscovery.service');

const VALID_STATUS = ['wishlist', 'visited', 'favorite'];

function getActor(req) {
    return (req.user && req.user.username) ? String(req.user.username) : '';
}

function isAdminUser(username) {
    return ADMIN_USERS.includes(username);
}

function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl) return '';
    try {
        const parsed = new URL(String(rawUrl).trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href.slice(0, 500);
        }
    } catch (_) {}
    return '';
}

function normalizeTags(rawTags) {
    if (!Array.isArray(rawTags)) return [];
    const cleaned = rawTags
        .map(t => String(t || '').trim())
        .filter(t => t && t.length <= 24);
    return Array.from(new Set(cleaned)).slice(0, 8);
}

function parseJsonArray(str) {
    try {
        const parsed = JSON.parse(str || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function parsePlaceRow(row, userId, votesMap, visitsMap) {
    const votes = votesMap.get(row.id) || [];
    const visitInfo = visitsMap.get(row.id) || { count: 0, avgRating: 0, revisit: 0, lastVisited: null, totalExpense: 0 };
    return {
        id: row.id,
        name: row.name,
        category: row.category,
        status: row.status,
        region: row.region || '',
        address: row.address || '',
        lat: row.lat !== null && row.lat !== undefined ? Number(row.lat) : null,
        lng: row.lng !== null && row.lng !== undefined ? Number(row.lng) : null,
        indoor_outdoor: row.indoor_outdoor || 'both',
        tags: parseJsonArray(row.tags_json),
        source_url: row.source_url || '',
        ai_summary: row.ai_summary || '',
        memo: row.memo || '',
        estimated_cost: Number(row.estimated_cost) || 0,
        ai_enriched: Number(row.ai_enriched) === 1,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
        vote_count: votes.length,
        voted_by_me: votes.includes(userId),
        voters: votes,
        visit_count: visitInfo.count,
        avg_rating: visitInfo.avgRating,
        revisit_badge: visitInfo.revisit > 0 || row.status === 'favorite',
        last_visited: visitInfo.lastVisited,
        total_expense: visitInfo.totalExpense,
        can_delete: row.created_by === userId || isAdminUser(userId)
    };
}

// 1. 장소 목록 조회 (필터 + 검색 + 정렬)
router.get('/places', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const { status, category, indoor, tag, q, sort } = req.query;

        let sql = 'SELECT * FROM outing_places WHERE 1=1';
        const params = [];

        if (status && VALID_STATUS.includes(status)) {
            if (status === 'visited') {
                sql += " AND status IN ('visited', 'favorite')";
            } else {
                sql += ' AND status = ?';
                params.push(status);
            }
        }
        if (category && VALID_CATEGORIES.includes(category)) {
            sql += ' AND category = ?';
            params.push(category);
        }
        if (indoor && VALID_INDOOR.includes(indoor)) {
            sql += " AND (indoor_outdoor = ? OR indoor_outdoor = 'both')";
            params.push(indoor);
        }
        if (q && String(q).trim()) {
            const like = `%${String(q).trim().slice(0, 60)}%`;
            sql += ' AND (name LIKE ? OR region LIKE ? OR address LIKE ? OR ai_summary LIKE ? OR memo LIKE ? OR tags_json LIKE ?)';
            params.push(like, like, like, like, like, like);
        }

        sql += ' ORDER BY updated_at DESC, id DESC LIMIT 300';
        const rows = await dbAll(sql, params);

        const [voteRows, visitRows] = await Promise.all([
            dbAll("SELECT place_id, user_id FROM outing_votes WHERE week_key = ''"),
            dbAll(`
                SELECT place_id, COUNT(*) AS cnt, ROUND(AVG(rating), 1) AS avg_rating,
                       MAX(revisit_badge) AS revisit, MAX(visited_date) AS last_visited,
                       SUM(COALESCE(expense_amount, 0)) AS total_expense
                FROM outing_visits GROUP BY place_id
            `)
        ]);

        const votesMap = new Map();
        for (const v of voteRows) {
            if (!votesMap.has(v.place_id)) votesMap.set(v.place_id, []);
            votesMap.get(v.place_id).push(v.user_id);
        }

        const visitsMap = new Map();
        for (const vs of visitRows) {
            visitsMap.set(vs.place_id, {
                count: Number(vs.cnt) || 0,
                avgRating: Number(vs.avg_rating) || 0,
                revisit: Number(vs.revisit) || 0,
                lastVisited: vs.last_visited || null,
                totalExpense: Number(vs.total_expense) || 0
            });
        }

        let places = rows.map(r => parsePlaceRow(r, userId, votesMap, visitsMap));

        if (tag && String(tag).trim()) {
            const targetTag = String(tag).trim();
            places = places.filter(p => p.tags.includes(targetTag));
        }

        if (sort === 'votes') {
            places.sort((a, b) => b.vote_count - a.vote_count || b.id - a.id);
        } else if (sort === 'rating') {
            places.sort((a, b) => b.avg_rating - a.avg_rating || b.visit_count - a.visit_count);
        }

        const hasAlbumAccess = isServiceAllowed(req.user, 'album');
        const visitedPlaceIds = places.filter(p => p.visit_count > 0).map(p => p.id);
        if (hasAlbumAccess && visitedPlaceIds.length > 0) {
            try {
                const placeholders = visitedPlaceIds.map(() => '?').join(',');
                const detailVisits = await dbAll(
                    `SELECT place_id, visited_date, album_photo_ids_json
                     FROM outing_visits
                     WHERE place_id IN (${placeholders})
                     ORDER BY visited_date DESC, id DESC`,
                    visitedPlaceIds
                );
                const visitsByPlaceMap = new Map();
                for (const dv of detailVisits) {
                    if (!visitsByPlaceMap.has(dv.place_id)) visitsByPlaceMap.set(dv.place_id, []);
                    visitsByPlaceMap.get(dv.place_id).push(dv);
                }
                places = await attachPreviewPhotosToPlaces(places, visitsByPlaceMap, { maxPerPlace: 3 });
            } catch (_) {
                places = places.map(p => ({ ...p, preview_photos: [], matched_photo_count: 0 }));
            }
        } else {
            places = places.map(p => ({ ...p, preview_photos: [], matched_photo_count: 0 }));
        }

        const stats = {
            total: places.length,
            wishlist: places.filter(p => p.status === 'wishlist').length,
            visited: places.filter(p => p.status === 'visited' || p.status === 'favorite').length,
            favorite: places.filter(p => p.revisit_badge).length
        };

        res.json({
            success: true,
            places,
            stats,
            meta: {
                categories: VALID_CATEGORIES,
                tags: VALID_TAGS,
                kakaoJsKey: (process.env.KAKAO_JS_KEY || '').trim()
            }
        });
    } catch (err) {
        console.error('❌ [Outing] 목록 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '장소 목록을 불러오지 못했습니다.' });
    }
});

// 1-2. 근교 원터치 테마 탐색 및 자유 검색 (/api/outing/discover)
router.get('/discover', authenticateToken, async (req, res) => {
    try {
        const theme = VALID_THEMES.includes(String(req.query.theme || '')) ? String(req.query.theme) : 'food';
        const q = String(req.query.q || '').trim().slice(0, 60);
        const rawLat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : null;
        const rawLng = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : null;
        const lat = Number.isFinite(rawLat) && rawLat >= 32 && rawLat <= 39 ? rawLat : null;
        const lng = Number.isFinite(rawLng) && rawLng >= 124 && rawLng <= 132 ? rawLng : null;

        const data = await discoverPlaces({ theme, query: q, lat, lng });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('❌ [Outing] 근교 탐색 오류:', err.message);
        res.status(502).json({ success: false, message: '주변 장소 정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.' });
    }
});

// 1-3. 2차 코스 이어 찾기: 특정 장소 주변 맛집/카페 (/api/outing/discover/nearby)
router.get('/discover/nearby', authenticateToken, async (req, res) => {
    try {
        const lat = Number(req.query.lat);
        const lng = Number(req.query.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 32 || lat > 39 || lng < 124 || lng > 132) {
            return res.status(400).json({ success: false, message: '유효한 위치 좌표가 필요합니다.' });
        }
        const kind = req.query.kind === 'cafe' ? 'cafe' : 'food';
        const excludeName = String(req.query.exclude || '').trim().slice(0, 80);

        const data = await discoverNearbySecondary({ lat, lng, kind, excludeName });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('❌ [Outing] 주변 2차 코스 조회 오류:', err.message);
        res.status(502).json({ success: false, message: '주변 장소를 불러오지 못했습니다.' });
    }
});

// 1-4. 1탭 즉시 찜 저장 (입력 폼·AI 파싱 없이 즉시 저장 + 중복 방지)
router.post('/places/quick', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const body = req.body || {};
        const name = String(body.name || '').trim().slice(0, 80);
        if (!name) {
            return res.status(400).json({ success: false, message: '장소 이름이 필요합니다.' });
        }

        const category = VALID_CATEGORIES.includes(body.category) ? body.category : '나들이';
        const indoor = VALID_INDOOR.includes(body.indoor_outdoor) ? body.indoor_outdoor : 'both';
        const region = String(body.region || '').trim().slice(0, 50);
        const address = String(body.address || '').trim().slice(0, 150);
        const sourceUrl = sanitizeHttpUrl(body.source_url);
        const aiSummary = String(body.ai_summary || '').trim().slice(0, 200);
        const tags = normalizeTags(body.tags);

        const rawLat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
        const rawLng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;
        let lat = Number.isFinite(rawLat) && rawLat >= 32 && rawLat <= 39 ? rawLat : null;
        let lng = Number.isFinite(rawLng) && rawLng >= 124 && rawLng <= 132 ? rawLng : null;

        // 중복 확인 (동일 이름 + 동일 주소 또는 지역)
        const existing = await dbGet(
            `SELECT * FROM outing_places
             WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
               AND (
                   (? != '' AND LOWER(TRIM(address)) = LOWER(TRIM(?)))
                   OR (? != '' AND LOWER(TRIM(region)) = LOWER(TRIM(?)))
               )
             LIMIT 1`,
            [name, address, address, region, region]
        );
        if (existing) {
            return res.json({ success: true, alreadyExists: true, id: existing.id, place: existing });
        }

        let resolvedAddress = address;
        let resolvedRegion = region;
        if (lat === null || lng === null) {
            const kakao = await searchKakaoPlace(region ? `${region} ${name}` : name);
            if (kakao) {
                lat = kakao.lat;
                lng = kakao.lng;
                if (!resolvedAddress) resolvedAddress = kakao.address;
                if (!resolvedRegion) resolvedRegion = kakao.region;
            }
        }

        const result = await dbRun(
            `INSERT INTO outing_places
             (name, category, status, region, address, lat, lng, indoor_outdoor, tags_json, source_url, ai_summary, memo, estimated_cost, ai_enriched, created_by)
             VALUES (?, ?, 'wishlist', ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?)`,
            [name, category, resolvedRegion, resolvedAddress, lat, lng, indoor, JSON.stringify(tags), sourceUrl, aiSummary, userId]
        );

        try { invalidateSummaryCache(); } catch (_) {}
        res.status(201).json({ success: true, alreadyExists: false, id: result.lastID });
    } catch (err) {
        console.error('❌ [Outing] 1탭 찜 저장 오류:', err.message);
        res.status(500).json({ success: false, message: '찜 저장 중 오류가 발생했습니다.' });
    }
});

// 2. 링크/텍스트 AI 자동 정리 미리보기 (HP17 오프라인 무중단 폴백 지원)
router.post('/parse', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const input = String((req.body && req.body.input) || '').trim();
        if (!input || input.length > 1000) {
            return res.status(400).json({ success: false, message: '링크나 장소 메모를 1~1000자 이내로 입력해주세요.' });
        }
        const draft = await parseOutingInput(input, userId);
        res.json({ success: true, draft });
    } catch (err) {
        const isClientErr = /올바른|지원합니다|차단|내부|입력/.test(err.message || '');
        res.status(isClientErr ? 400 : 500).json({
            success: false,
            message: isClientErr ? err.message : '장소 자동 정리에 실패했습니다. 직접 입력으로 저장할 수 있습니다.'
        });
    }
});

// 3. 장소 등록
router.post('/places', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const body = req.body || {};
        const name = String(body.name || '').trim().slice(0, 80);
        if (!name) {
            return res.status(400).json({ success: false, message: '장소 이름을 입력해주세요.' });
        }

        const category = VALID_CATEGORIES.includes(body.category) ? body.category : '나들이';
        const status = VALID_STATUS.includes(body.status) ? body.status : 'wishlist';
        const indoor = VALID_INDOOR.includes(body.indoor_outdoor) ? body.indoor_outdoor : 'both';
        const tags = normalizeTags(body.tags);
        const sourceUrl = sanitizeHttpUrl(body.source_url);
        const aiSummary = String(body.ai_summary || '').trim().slice(0, 200);
        const memo = String(body.memo || '').trim().slice(0, 500);
        const estimatedCost = Math.max(0, Math.min(100000000, parseInt(body.estimated_cost, 10) || 0));
        const aiEnriched = body.ai_enriched ? 1 : 0;

        let region = String(body.region || '').trim().slice(0, 50);
        let address = String(body.address || '').trim().slice(0, 150);
        let lat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
        let lng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;

        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            const kakao = await searchKakaoPlace(region ? `${region} ${name}` : name);
            if (kakao) {
                lat = kakao.lat;
                lng = kakao.lng;
                if (!address) address = kakao.address;
                if (!region) region = kakao.region;
            } else {
                lat = null;
                lng = null;
            }
        }

        const result = await dbRun(
            `INSERT INTO outing_places
             (name, category, status, region, address, lat, lng, indoor_outdoor, tags_json, source_url, ai_summary, memo, estimated_cost, ai_enriched, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [name, category, status, region, address, lat, lng, indoor, JSON.stringify(tags), sourceUrl, aiSummary, memo, estimatedCost, aiEnriched, userId]
        );

        res.status(201).json({ success: true, id: result.lastID, message: '장소가 저장되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 장소 등록 오류:', err.message);
        res.status(500).json({ success: false, message: '장소 저장 중 오류가 발생했습니다.' });
    }
});

// 4. 장소 수정
router.put('/places/:id', authenticateToken, async (req, res) => {
    try {
        const placeId = parseInt(req.params.id, 10);
        if (!placeId) return res.status(400).json({ success: false, message: '잘못된 장소 번호입니다.' });

        const existing = await dbGet('SELECT * FROM outing_places WHERE id = ?', [placeId]);
        if (!existing) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        const body = req.body || {};
        const name = String(body.name || existing.name).trim().slice(0, 80);
        if (!name) return res.status(400).json({ success: false, message: '장소 이름을 입력해주세요.' });

        const category = VALID_CATEGORIES.includes(body.category) ? body.category : existing.category;
        const status = VALID_STATUS.includes(body.status) ? body.status : existing.status;
        const indoor = VALID_INDOOR.includes(body.indoor_outdoor) ? body.indoor_outdoor : existing.indoor_outdoor;
        const tags = Array.isArray(body.tags) ? normalizeTags(body.tags) : parseJsonArray(existing.tags_json);
        const region = body.region !== undefined ? String(body.region).trim().slice(0, 50) : existing.region;
        const address = body.address !== undefined ? String(body.address).trim().slice(0, 150) : existing.address;
        const sourceUrl = body.source_url !== undefined ? sanitizeHttpUrl(body.source_url) : existing.source_url;
        const aiSummary = body.ai_summary !== undefined ? String(body.ai_summary).trim().slice(0, 200) : existing.ai_summary;
        const memo = body.memo !== undefined ? String(body.memo).trim().slice(0, 500) : existing.memo;
        const estimatedCost = body.estimated_cost !== undefined
            ? Math.max(0, Math.min(100000000, parseInt(body.estimated_cost, 10) || 0))
            : existing.estimated_cost;

        const lat = body.lat !== undefined && body.lat !== '' && Number.isFinite(Number(body.lat)) ? Number(body.lat) : existing.lat;
        const lng = body.lng !== undefined && body.lng !== '' && Number.isFinite(Number(body.lng)) ? Number(body.lng) : existing.lng;

        await dbRun(
            `UPDATE outing_places
             SET name = ?, category = ?, status = ?, region = ?, address = ?, lat = ?, lng = ?,
                 indoor_outdoor = ?, tags_json = ?, source_url = ?, ai_summary = ?, memo = ?,
                 estimated_cost = ?, updated_at = datetime('now', 'localtime')
             WHERE id = ?`,
            [name, category, status, region, address, lat, lng, indoor, JSON.stringify(tags), sourceUrl, aiSummary, memo, estimatedCost, placeId]
        );

        res.json({ success: true, message: '장소 정보가 수정되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 장소 수정 오류:', err.message);
        res.status(500).json({ success: false, message: '장소 수정 중 오류가 발생했습니다.' });
    }
});

// 5. 장소 삭제 (작성자 본인 또는 관리자만 허용)
router.delete('/places/:id', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        if (!placeId) return res.status(400).json({ success: false, message: '잘못된 장소 번호입니다.' });

        const existing = await dbGet('SELECT id, created_by, name FROM outing_places WHERE id = ?', [placeId]);
        if (!existing) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        if (existing.created_by !== userId && !isAdminUser(userId)) {
            return res.status(403).json({ success: false, message: '등록한 가족 또는 관리자만 삭제할 수 있습니다.' });
        }

        await dbRun('DELETE FROM outing_places WHERE id = ?', [placeId]);
        writeOutingLog('place_delete', 'ok', userId, `장소 삭제: ${existing.name}`);
        res.json({ success: true, message: '장소가 삭제되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 장소 삭제 오류:', err.message);
        res.status(500).json({ success: false, message: '장소 삭제 중 오류가 발생했습니다.' });
    }
});

// 6~12. AI 보강 / 투표 / 방문 기록 / 캘린더 등록 / 관리자 통계 서브 라우터 마운트
const createOutingActionsRouter = require('./outingActions.routes');
router.use('/', createOutingActionsRouter({ getActor, isAdminUser, parseJsonArray }));

module.exports = router;
