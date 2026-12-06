/**
 * 🧳 우리 가족 나들이·맛집 3단계 API 라우터 (outingPhase3.routes.js)
 * - 당일치기 · 1박 2일 AI 여행 타임라인 & 준비물 체크리스트 CRUD
 * - 가족 공유 암호화 캘린더 원클릭 등록
 */
const express = require('express');
const router = express.Router();

const { authenticateToken } = require('../middleware/auth');
const { dbRun, dbGet, dbAll, writeOutingLog } = require('../services/outing/outingDb.service');
const {
    VALID_TRIP_TYPES,
    VALID_CHECKLIST_CATS,
    generateTripDraft,
    syncTripToCalendar
} = require('../services/outing/outingTrip.service');

const VALID_TRIP_STATUS = new Set(['planning', 'confirmed', 'done']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

async function recalculateTripBudget(tripId) {
    const row = await dbGet(
        'SELECT COALESCE(SUM(estimated_cost), 0) AS total FROM outing_trip_items WHERE trip_id = ?',
        [tripId]
    );
    const total = Number(row?.total || 0);
    await dbRun(
        `UPDATE outing_trips SET budget_estimated = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
        [total, tripId]
    );
    return total;
}

// 1. 여행 코스 목록 조회 (항목 수 · 체크리스트 진행률 포함)
router.get('/trips', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.username;
        const isAdmin = req.user.role === 'admin';
        const rows = await dbAll(`
            SELECT t.*,
                (SELECT COUNT(*) FROM outing_trip_items i WHERE i.trip_id = t.id) AS item_count,
                (SELECT COUNT(*) FROM outing_trip_checklist c WHERE c.trip_id = t.id) AS checklist_total,
                (SELECT COUNT(*) FROM outing_trip_checklist c WHERE c.trip_id = t.id AND c.is_checked = 1) AS checklist_done
            FROM outing_trips t
            ORDER BY t.start_date DESC, t.id DESC
            LIMIT 50
        `);
        const trips = rows.map((t) => ({
            ...t,
            can_delete: isAdmin || t.created_by === userId
        }));
        res.json({ success: true, trips });
    } catch (err) {
        console.error('❌ [OutingTrip] 여행 목록 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 코스 목록을 불러오지 못했습니다.' });
    }
});

// 2. AI 여행 코스·준비물 초안 생성 (저장 전 미리보기)
router.post('/trips/generate', authenticateToken, async (req, res) => {
    try {
        const { title, trip_type, start_date, end_date, region, place_ids, has_kids } = req.body || {};
        const startDate = String(start_date || '').trim();
        const endDate = String(end_date || startDate).trim();
        if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) {
            return res.status(400).json({ success: false, message: '출발일과 종료일(YYYY-MM-DD)을 올바르게 입력해주세요.' });
        }

        const draft = await generateTripDraft({
            title: String(title || '').trim().slice(0, 80),
            tripType: String(trip_type || '당일치기').trim(),
            startDate,
            endDate,
            region: String(region || '').trim().slice(0, 50),
            placeIds: Array.isArray(place_ids) ? place_ids : [],
            hasKids: has_kids !== false,
            actor: req.user.username
        });
        res.json({ success: true, draft });
    } catch (err) {
        console.error('❌ [OutingTrip] AI 코스 생성 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 코스 초안을 생성하지 못했습니다.' });
    }
});

// 3. 여행 코스 상세 조회 (일차별 타임라인 + 체크리스트)
router.get('/trips/:id', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        if (!tripId) return res.status(400).json({ success: false, message: '잘못된 여행 번호입니다.' });

        const trip = await dbGet('SELECT * FROM outing_trips WHERE id = ?', [tripId]);
        if (!trip) return res.status(404).json({ success: false, message: '여행 코스를 찾을 수 없습니다.' });

        const items = await dbAll(`
            SELECT i.*, p.name AS place_name, p.region AS place_region, p.lat AS place_lat, p.lng AS place_lng
            FROM outing_trip_items i
            LEFT JOIN outing_places p ON p.id = i.place_id
            WHERE i.trip_id = ?
            ORDER BY i.day_no ASC, i.time_slot ASC, i.sort_order ASC, i.id ASC
        `, [tripId]);

        const checklist = await dbAll(`
            SELECT * FROM outing_trip_checklist
            WHERE trip_id = ?
            ORDER BY sort_order ASC, id ASC
        `, [tripId]);

        res.json({
            success: true,
            trip: {
                ...trip,
                can_delete: req.user.role === 'admin' || trip.created_by === req.user.username
            },
            items,
            checklist
        });
    } catch (err) {
        console.error('❌ [OutingTrip] 여행 상세 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 상세 정보를 불러오지 못했습니다.' });
    }
});

// 4. 여행 코스 저장 (마스터 + 타임라인 + 체크리스트)
router.post('/trips', authenticateToken, async (req, res) => {
    try {
        const b = req.body || {};
        const title = String(b.title || '').trim().slice(0, 80);
        const tripType = VALID_TRIP_TYPES.has(b.trip_type) ? b.trip_type : '당일치기';
        const startDate = String(b.start_date || '').trim();
        const endDate = String(b.end_date || startDate).trim();
        const region = String(b.region || '').trim().slice(0, 50);
        const aiSummary = String(b.ai_summary || '').trim().slice(0, 350);
        const aiMode = b.ai_mode === 'hp17_llm' ? 'hp17_llm' : 'fallback';

        if (!title || !DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) {
            return res.status(400).json({ success: false, message: '여행 제목과 날짜(출발일~종료일)를 확인해주세요.' });
        }

        const rawItems = Array.isArray(b.items) ? b.items.slice(0, 30) : [];
        const rawChecklist = Array.isArray(b.checklist) ? b.checklist.slice(0, 40) : [];
        const budgetEstimated = rawItems.reduce((sum, it) => sum + Math.max(0, parseInt(it.estimated_cost, 10) || 0), 0);

        const inserted = await dbRun(
            `INSERT INTO outing_trips (title, trip_type, start_date, end_date, region, status, budget_estimated, ai_summary, ai_mode, created_by)
             VALUES (?, ?, ?, ?, ?, 'planning', ?, ?, ?, ?)`,
            [title, tripType, startDate, endDate, region, budgetEstimated, aiSummary, aiMode, req.user.username]
        );
        const tripId = inserted.lastID;

        for (let i = 0; i < rawItems.length; i++) {
            const it = rawItems[i] || {};
            const itemTitle = String(it.title || '').trim().slice(0, 80);
            if (!itemTitle) continue;
            const dayNo = Math.min(5, Math.max(1, parseInt(it.day_no, 10) || 1));
            const timeSlot = TIME_RE.test(String(it.time_slot || '')) ? String(it.time_slot) : '10:00';
            const placeId = parseInt(it.place_id, 10) || null;
            const category = String(it.category || '나들이').trim().slice(0, 20);
            const memo = String(it.memo || '').trim().slice(0, 200);
            const cost = Math.max(0, parseInt(it.estimated_cost, 10) || 0);
            await dbRun(
                `INSERT INTO outing_trip_items (trip_id, day_no, time_slot, title, place_id, category, memo, estimated_cost, sort_order)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [tripId, dayNo, timeSlot, itemTitle, placeId, category, memo, cost, i]
            );
        }

        for (let i = 0; i < rawChecklist.length; i++) {
            const c = rawChecklist[i] || {};
            const name = String(c.item_name || '').trim().slice(0, 60);
            if (!name) continue;
            const cat = VALID_CHECKLIST_CATS.has(c.category) ? c.category : '필수';
            await dbRun(
                `INSERT INTO outing_trip_checklist (trip_id, category, item_name, is_checked, assignee, sort_order)
                 VALUES (?, ?, ?, 0, '', ?)`,
                [tripId, cat, name, i]
            );
        }

        writeOutingLog('trip_create', 'ok', req.user.username, `여행 코스 생성: ${title} (${tripType})`);
        res.status(201).json({ success: true, id: tripId, message: `'${title}' 여행 코스가 저장되었어요!` });
    } catch (err) {
        console.error('❌ [OutingTrip] 여행 저장 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 코스 저장 중 오류가 발생했습니다.' });
    }
});

// 5. 여행 상태·메타 수정
router.put('/trips/:id', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        if (!tripId) return res.status(400).json({ success: false, message: '잘못된 여행 번호입니다.' });
        const trip = await dbGet('SELECT * FROM outing_trips WHERE id = ?', [tripId]);
        if (!trip) return res.status(404).json({ success: false, message: '여행 코스를 찾을 수 없습니다.' });

        const nextStatus = VALID_TRIP_STATUS.has(req.body?.status) ? req.body.status : trip.status;
        const nextTitle = req.body?.title ? String(req.body.title).trim().slice(0, 80) : trip.title;
        await dbRun(
            `UPDATE outing_trips SET title = ?, status = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
            [nextTitle, nextStatus, tripId]
        );
        res.json({ success: true, message: '여행 정보를 수정했어요.' });
    } catch (err) {
        console.error('❌ [OutingTrip] 여행 수정 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 정보 수정 중 오류가 발생했습니다.' });
    }
});

// 6. 여행 코스 삭제 (작성자 또는 관리자만)
router.delete('/trips/:id', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        if (!tripId) return res.status(400).json({ success: false, message: '잘못된 여행 번호입니다.' });
        const trip = await dbGet('SELECT id, title, created_by FROM outing_trips WHERE id = ?', [tripId]);
        if (!trip) return res.status(404).json({ success: false, message: '여행 코스를 찾을 수 없습니다.' });

        if (req.user.role !== 'admin' && trip.created_by !== req.user.username) {
            return res.status(403).json({ success: false, message: '작성자 또는 관리자만 여행 코스를 삭제할 수 있습니다.' });
        }

        await dbRun('DELETE FROM outing_trips WHERE id = ?', [tripId]);
        writeOutingLog('trip_delete', 'ok', req.user.username, `여행 삭제: ${trip.title}`);
        res.json({ success: true, message: '여행 코스가 삭제되었어요.' });
    } catch (err) {
        console.error('❌ [OutingTrip] 여행 삭제 오류:', err.message);
        res.status(500).json({ success: false, message: '여행 삭제 중 오류가 발생했습니다.' });
    }
});

// 7. 타임라인 항목 추가
router.post('/trips/:id/items', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        const trip = await dbGet('SELECT id FROM outing_trips WHERE id = ?', [tripId]);
        if (!trip) return res.status(404).json({ success: false, message: '여행 코스를 찾을 수 없습니다.' });

        const title = String(req.body?.title || '').trim().slice(0, 80);
        if (!title) return res.status(400).json({ success: false, message: '일정 제목을 입력해주세요.' });

        const dayNo = Math.min(5, Math.max(1, parseInt(req.body?.day_no, 10) || 1));
        const timeSlot = TIME_RE.test(String(req.body?.time_slot || '')) ? String(req.body.time_slot) : '12:00';
        const category = String(req.body?.category || '나들이').trim().slice(0, 20);
        const memo = String(req.body?.memo || '').trim().slice(0, 200);
        const cost = Math.max(0, parseInt(req.body?.estimated_cost, 10) || 0);
        const placeId = parseInt(req.body?.place_id, 10) || null;

        const r = await dbRun(
            `INSERT INTO outing_trip_items (trip_id, day_no, time_slot, title, place_id, category, memo, estimated_cost, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 99)`,
            [tripId, dayNo, timeSlot, title, placeId, category, memo, cost]
        );
        const budget = await recalculateTripBudget(tripId);
        res.status(201).json({ success: true, id: r.lastID, budget_estimated: budget });
    } catch (err) {
        console.error('❌ [OutingTrip] 타임라인 추가 오류:', err.message);
        res.status(500).json({ success: false, message: '일정 항목 추가 중 오류가 발생했습니다.' });
    }
});

// 8. 타임라인 항목 삭제
router.delete('/trips/:id/items/:itemId', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        const itemId = parseInt(req.params.itemId, 10);
        if (!tripId || !itemId) return res.status(400).json({ success: false, message: '잘못된 요청입니다.' });

        await dbRun('DELETE FROM outing_trip_items WHERE id = ? AND trip_id = ?', [itemId, tripId]);
        const budget = await recalculateTripBudget(tripId);
        res.json({ success: true, budget_estimated: budget });
    } catch (err) {
        console.error('❌ [OutingTrip] 타임라인 삭제 오류:', err.message);
        res.status(500).json({ success: false, message: '일정 항목 삭제 중 오류가 발생했습니다.' });
    }
});

// 9. 체크리스트 항목 추가
router.post('/trips/:id/checklist', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        const trip = await dbGet('SELECT id FROM outing_trips WHERE id = ?', [tripId]);
        if (!trip) return res.status(404).json({ success: false, message: '여행 코스를 찾을 수 없습니다.' });

        const itemName = String(req.body?.item_name || '').trim().slice(0, 60);
        if (!itemName) return res.status(400).json({ success: false, message: '준비물 이름을 입력해주세요.' });
        const category = VALID_CHECKLIST_CATS.has(req.body?.category) ? req.body.category : '필수';

        const r = await dbRun(
            `INSERT INTO outing_trip_checklist (trip_id, category, item_name, is_checked, assignee, sort_order)
             VALUES (?, ?, ?, 0, '', 99)`,
            [tripId, category, itemName]
        );
        res.status(201).json({ success: true, id: r.lastID });
    } catch (err) {
        console.error('❌ [OutingTrip] 체크리스트 추가 오류:', err.message);
        res.status(500).json({ success: false, message: '준비물 추가 중 오류가 발생했습니다.' });
    }
});

// 10. 체크리스트 완료 토글
router.patch('/trips/:id/checklist/:itemId', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        const itemId = parseInt(req.params.itemId, 10);
        if (!tripId || !itemId) return res.status(400).json({ success: false, message: '잘못된 요청입니다.' });

        const isChecked = req.body?.is_checked ? 1 : 0;
        const assignee = isChecked ? req.user.username : '';
        await dbRun(
            'UPDATE outing_trip_checklist SET is_checked = ?, assignee = ? WHERE id = ? AND trip_id = ?',
            [isChecked, assignee, itemId, tripId]
        );
        res.json({ success: true, is_checked: isChecked, assignee });
    } catch (err) {
        console.error('❌ [OutingTrip] 체크리스트 토글 오류:', err.message);
        res.status(500).json({ success: false, message: '준비물 상태 변경 중 오류가 발생했습니다.' });
    }
});

// 11. 체크리스트 항목 삭제
router.delete('/trips/:id/checklist/:itemId', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        const itemId = parseInt(req.params.itemId, 10);
        if (!tripId || !itemId) return res.status(400).json({ success: false, message: '잘못된 요청입니다.' });

        await dbRun('DELETE FROM outing_trip_checklist WHERE id = ? AND trip_id = ?', [itemId, tripId]);
        res.json({ success: true });
    } catch (err) {
        console.error('❌ [OutingTrip] 체크리스트 삭제 오류:', err.message);
        res.status(500).json({ success: false, message: '준비물 삭제 중 오류가 발생했습니다.' });
    }
});

// 12. 여행 전체 일정을 가족 암호화 캘린더에 원클릭 등록
router.post('/trips/:id/calendar', authenticateToken, async (req, res) => {
    try {
        const tripId = parseInt(req.params.id, 10);
        if (!tripId) return res.status(400).json({ success: false, message: '잘못된 여행 번호입니다.' });

        const result = await syncTripToCalendar(tripId, req.user.username);
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        if (err.status === 404) {
            return res.status(404).json({ success: false, message: err.message });
        }
        console.error('❌ [OutingTrip] 여행 캘린더 등록 오류:', err.message);
        res.status(500).json({ success: false, message: '가족 캘린더 등록 중 오류가 발생했습니다.' });
    }
});

module.exports = router;
