/**
 * 🗺️ 우리 가족 나들이·맛집 API 라우터 (/api/outing/*)
 * - 독립 SQLite DB(portal/data/outing.db) 기반 CRUD + 가족 ❤️ 투표 + 방문 기록/경비 + 캘린더 연동
 * - 모든 엔드포인트 로그인 인증 필수, 삭제 권한 검증, SQL 파라미터 바인딩 준수
 */
const express = require('express');
const router = express.Router();
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { ADMIN_USERS } = require('../config/constants');
const { portalDb } = require('../services/db');
const { encryptCalendarText } = require('../services/crypto.service');
const { invalidateSummaryCache } = require('../services/portalSummary.service');
const { isServiceAllowed } = require('../services/moduleRegistry.service');
const { dbRun, dbGet, dbAll, writeOutingLog } = require('../services/outing/outingDb.service');
const { attachMatchedPhotosToVisits, attachPreviewPhotosToPlaces } = require('../services/outing/outingAlbumSync.service');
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

// 6. HP17 복귀 후 원클릭 AI 보강
router.post('/places/:id/enrich', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        const existing = await dbGet('SELECT * FROM outing_places WHERE id = ?', [placeId]);
        if (!existing) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        const input = [existing.name, existing.region, existing.address, existing.memo, existing.source_url].filter(Boolean).join(' ');
        const draft = await parseOutingInput(input, userId);

        if (!draft.ai_enriched) {
            return res.status(503).json({
                success: false,
                message: '현재 HP17 로컬 AI가 오프라인입니다. 온라인일 때 다시 시도해주세요.'
            });
        }

        const mergedTags = Array.from(new Set([...parseJsonArray(existing.tags_json), ...draft.tags])).slice(0, 6);
        await dbRun(
            `UPDATE outing_places
             SET category = ?, indoor_outdoor = ?, tags_json = ?,
                 ai_summary = ?, region = COALESCE(NULLIF(region, ''), ?),
                 address = COALESCE(NULLIF(address, ''), ?),
                 lat = COALESCE(lat, ?), lng = COALESCE(lng, ?),
                 ai_enriched = 1, updated_at = datetime('now', 'localtime')
             WHERE id = ?`,
            [draft.category, draft.indoor_outdoor, JSON.stringify(mergedTags), draft.ai_summary || existing.ai_summary, draft.region, draft.address, draft.lat, draft.lng, placeId]
        );

        res.json({ success: true, message: 'HP17 AI 정보 보강이 완료되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] AI 보강 오류:', err.message);
        res.status(500).json({ success: false, message: 'AI 보강 중 오류가 발생했습니다.' });
    }
});

// 7. 가족 '가고 싶어요 ❤️' 투표 토글
router.post('/places/:id/vote', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        const existing = await dbGet('SELECT id FROM outing_places WHERE id = ?', [placeId]);
        if (!existing) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        const voted = await dbGet("SELECT id FROM outing_votes WHERE place_id = ? AND user_id = ? AND week_key = ''", [placeId, userId]);
        let active = false;
        if (voted) {
            await dbRun('DELETE FROM outing_votes WHERE id = ?', [voted.id]);
        } else {
            await dbRun("INSERT INTO outing_votes (place_id, user_id, week_key) VALUES (?, ?, '')", [placeId, userId]);
            active = true;
        }
        const countRow = await dbGet("SELECT COUNT(*) AS cnt FROM outing_votes WHERE place_id = ? AND week_key = ''", [placeId]);
        res.json({ success: true, voted: active, vote_count: Number(countRow.cnt) || 0 });
    } catch (err) {
        console.error('❌ [Outing] 투표 오류:', err.message);
        res.status(500).json({ success: false, message: '투표 처리 중 오류가 발생했습니다.' });
    }
});

// 8. 방문 기록 조회
router.get('/places/:id/visits', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        const [place, rows] = await Promise.all([
            dbGet('SELECT id, name, lat, lng, region FROM outing_places WHERE id = ?', [placeId]),
            dbAll('SELECT * FROM outing_visits WHERE place_id = ? ORDER BY visited_date DESC, id DESC', [placeId])
        ]);
        let visits = rows.map(r => ({
            ...r,
            revisit_badge: Number(r.revisit_badge) === 1,
            can_delete: r.created_by === userId || isAdminUser(userId)
        }));
        if (isServiceAllowed(req.user, 'album') && visits.length > 0) {
            try {
                visits = await attachMatchedPhotosToVisits(place, visits, { maxPerVisit: 8 });
            } catch (_) {
                visits = visits.map(v => ({ ...v, album_photo_ids: [], matched_photos: [], matched_photo_total: 0 }));
            }
        } else {
            visits = visits.map(v => ({ ...v, album_photo_ids: [], matched_photos: [], matched_photo_total: 0 }));
        }
        res.json({ success: true, visits });
    } catch (err) {
        console.error('❌ [Outing] 방문 기록 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '방문 기록을 불러오지 못했습니다.' });
    }
});

// 9. 방문 기록 추가 (별점 · 한줄평 · 재방문 강추 · 간단 경비)
router.post('/places/:id/visits', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        const existing = await dbGet('SELECT id, status FROM outing_places WHERE id = ?', [placeId]);
        if (!existing) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        const body = req.body || {};
        const visitedDate = String(body.visited_date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(visitedDate)) {
            return res.status(400).json({ success: false, message: '방문 날짜(YYYY-MM-DD)를 선택해주세요.' });
        }
        const rating = Math.min(5, Math.max(1, parseInt(body.rating, 10) || 5));
        const revisitBadge = body.revisit_badge ? 1 : 0;
        const comment = String(body.comment || '').trim().slice(0, 400);
        const expenseAmount = Math.max(0, Math.min(100000000, parseInt(body.expense_amount, 10) || 0));
        const expenseMemo = String(body.expense_memo || '').trim().slice(0, 120);

        await dbRun(
            `INSERT INTO outing_visits (place_id, visited_date, rating, revisit_badge, comment, expense_amount, expense_memo, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [placeId, visitedDate, rating, revisitBadge, comment, expenseAmount, expenseMemo, userId]
        );

        const nextStatus = revisitBadge ? 'favorite' : (existing.status === 'favorite' ? 'favorite' : 'visited');
        await dbRun("UPDATE outing_places SET status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?", [nextStatus, placeId]);

        res.status(201).json({ success: true, message: '방문 기록이 저장되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 방문 기록 저장 오류:', err.message);
        res.status(500).json({ success: false, message: '방문 기록 저장 중 오류가 발생했습니다.' });
    }
});

// 10. 방문 기록 삭제
router.delete('/visits/:visitId', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const visitId = parseInt(req.params.visitId, 10);
        const row = await dbGet('SELECT id, created_by FROM outing_visits WHERE id = ?', [visitId]);
        if (!row) return res.status(404).json({ success: false, message: '방문 기록을 찾을 수 없습니다.' });

        if (row.created_by !== userId && !isAdminUser(userId)) {
            return res.status(403).json({ success: false, message: '작성자 또는 관리자만 삭제할 수 있습니다.' });
        }
        await dbRun('DELETE FROM outing_visits WHERE id = ?', [visitId]);
        res.json({ success: true, message: '방문 기록이 삭제되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 방문 기록 삭제 오류:', err.message);
        res.status(500).json({ success: false, message: '방문 기록 삭제 중 오류가 발생했습니다.' });
    }
});

// 11. 스마트 캘린더 원클릭 가족 일정 등록
router.post('/places/:id/calendar', authenticateToken, async (req, res) => {
    try {
        const userId = getActor(req);
        const placeId = parseInt(req.params.id, 10);
        const place = await dbGet('SELECT * FROM outing_places WHERE id = ?', [placeId]);
        if (!place) return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });

        const body = req.body || {};
        const eventDate = String(body.event_date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
            return res.status(400).json({ success: false, message: '날짜(YYYY-MM-DD)를 선택해주세요.' });
        }
        const eventTime = /^\d{2}:\d{2}$/.test(String(body.event_time || '').trim()) ? String(body.event_time).trim() : '';
        const isAllDay = eventTime ? 0 : 1;
        const isFamily = 1;

        const titlePlain = `🗺️ ${place.name}${place.region ? ` (${place.region})` : ''}`;
        const memoPlain = [place.address, place.ai_summary, body.memo].filter(Boolean).join(' · ').slice(0, 300);

        const encTitle = encryptCalendarText(titlePlain, userId, isFamily);
        const encMemo = encryptCalendarText(memoPlain, userId, isFamily);

        await new Promise((resolve, reject) => {
            portalDb.run(
                `INSERT INTO calendar_events (user_id, title, event_date, event_time, category, color, memo, is_all_day, is_family, notify_timing, notify_repeat)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [userId, encTitle, eventDate, eventTime, '가족', '#10b981', encMemo, isAllDay, isFamily, '1h', 1],
                function (err) {
                    if (err) return reject(err);
                    resolve(this.lastID);
                }
            );
        });

        try { invalidateSummaryCache(); } catch (_) {}
        writeOutingLog('calendar_sync', 'ok', userId, `캘린더 등록: ${place.name} (${eventDate})`);
        res.status(201).json({ success: true, message: `가족 캘린더(${eventDate})에 등록되었습니다.` });
    } catch (err) {
        console.error('❌ [Outing] 캘린더 등록 오류:', err.message);
        res.status(500).json({ success: false, message: '캘린더 등록 중 오류가 발생했습니다.' });
    }
});

// 12. 관리자 전용 통계 및 선별적 작업 로그 (/api/outing/admin/summary)
router.get('/admin/summary', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const [counts, visitAgg, recentLogs] = await Promise.all([
            dbGet(`
                SELECT COUNT(*) AS total,
                       SUM(CASE WHEN status = 'wishlist' THEN 1 ELSE 0 END) AS wishlist,
                       SUM(CASE WHEN status IN ('visited', 'favorite') THEN 1 ELSE 0 END) AS visited,
                       SUM(CASE WHEN ai_enriched = 1 THEN 1 ELSE 0 END) AS ai_enriched
                FROM outing_places
            `),
            dbGet('SELECT COUNT(*) AS visit_count, COALESCE(SUM(expense_amount), 0) AS total_expense FROM outing_visits'),
            dbAll('SELECT id, event_type, status, actor, detail, duration_ms, created_at FROM outing_logs ORDER BY id DESC LIMIT 30')
        ]);

        res.json({
            success: true,
            summary: {
                total_places: Number(counts.total) || 0,
                wishlist: Number(counts.wishlist) || 0,
                visited: Number(counts.visited) || 0,
                ai_enriched: Number(counts.ai_enriched) || 0,
                visit_count: Number(visitAgg.visit_count) || 0,
                total_expense: Number(visitAgg.total_expense) || 0
            },
            logs: recentLogs
        });
    } catch (err) {
        console.error('❌ [Outing] 관리자 요약 오류:', err.message);
        res.status(500).json({ success: false, message: '관리자 통계를 불러오지 못했습니다.' });
    }
});

module.exports = router;
