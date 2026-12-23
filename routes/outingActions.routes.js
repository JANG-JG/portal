/**
 * 🗺️ 우리 가족 나들이·맛집 액션/방문/캘린더/관리자 요약 서브 라우터 (outingActions.routes.js)
 */
const express = require('express');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { portalDb } = require('../services/db');
const { encryptCalendarText } = require('../services/crypto.service');
const { invalidateSummaryCache } = require('../services/portalSummary.service');
const { isServiceAllowed } = require('../services/moduleRegistry.service');
const { dbRun, dbGet, dbAll, writeOutingLog } = require('../services/outing/outingDb.service');
const { attachMatchedPhotosToVisits } = require('../services/outing/outingAlbumSync.service');
const { parseOutingInput } = require('../services/outing/outingParser.service');

function createOutingActionsRouter({ getActor, isAdminUser, parseJsonArray }) {
    const router = express.Router();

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

    return router;
}

module.exports = createOutingActionsRouter;
