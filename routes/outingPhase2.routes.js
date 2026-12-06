/**
 * 🗺️ 우리 가족 나들이·맛집 2단계 API 라우터 (outingPhase2.routes.js)
 * - 주말 AI 추천 조회/재생성, 주간 가족 투표, 확정 후 암호화 캘린더 등록
 * - 가족 사진첩(album.db) GPS/날짜 자동 회고 미리보기 및 연결
 * - 관리자 금요일 자동 추천 ON/OFF 및 스케줄 설정
 */
const express = require('express');
const router = express.Router();

const { authenticateToken, requireAdmin } = require('../middleware/auth.middleware');
const { portalDb } = require('../services/db');
const { encryptCalendarText } = require('../services/crypto.service');
const { invalidateSummaryCache } = require('../services/calendarSummary.service');
const {
    dbGet,
    dbRun,
    dbAll,
    getOutingSetting,
    setOutingSetting,
    writeOutingLog
} = require('../services/outing/outingDb.service');
const {
    getKstWeekendWindow,
    getOrCreateWeekendRecommendation
} = require('../services/outing/outingRecommender.service');
const {
    previewAlbumSync,
    applyAlbumSync
} = require('../services/outing/outingAlbumSync.service');

function portalRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

// 1. 이번 주말 추천 조회 (없으면 자동 생성)
router.get('/recommendations/weekend', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.username;
        const data = await getOrCreateWeekendRecommendation({
            forceRefresh: false,
            actor: userId,
            currentUserId: userId
        });
        res.json({ success: true, data });
    } catch (err) {
        console.error('❌ [Outing] 주말 추천 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '주말 추천을 불러오지 못했습니다.' });
    }
});

// 2. 이번 주말 추천 새로고침 (재생성)
router.post('/recommendations/weekend/generate', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.username;
        const data = await getOrCreateWeekendRecommendation({
            forceRefresh: true,
            actor: userId,
            currentUserId: userId
        });
        res.json({ success: true, data });
    } catch (err) {
        console.error('❌ [Outing] 주말 추천 재생성 오류:', err.message);
        res.status(500).json({ success: false, message: '주말 추천을 다시 만들지 못했습니다.' });
    }
});

// 3. 주간 추천 후보 가족 투표 토글 (week_key 기반)
router.post('/recommendations/vote', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.username;
        const placeId = parseInt(req.body?.place_id, 10);
        const weekKey = String(req.body?.week_key || getKstWeekendWindow().weekKey).trim().slice(0, 20);
        if (!placeId || !/^\d{4}-W\d{2}$/.test(weekKey)) {
            return res.status(400).json({ success: false, message: '잘못된 투표 요청입니다.' });
        }

        const place = await dbGet('SELECT id FROM outing_places WHERE id = ?', [placeId]);
        if (!place) {
            return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });
        }

        const existing = await dbGet(
            'SELECT id FROM outing_votes WHERE place_id = ? AND user_id = ? AND week_key = ?',
            [placeId, userId, weekKey]
        );

        let voted = false;
        if (existing) {
            await dbRun('DELETE FROM outing_votes WHERE id = ?', [existing.id]);
            voted = false;
        } else {
            await dbRun(
                'INSERT INTO outing_votes (place_id, user_id, week_key) VALUES (?, ?, ?)',
                [placeId, userId, weekKey]
            );
            voted = true;
        }

        const countRow = await dbGet(
            'SELECT COUNT(*) AS cnt FROM outing_votes WHERE place_id = ? AND week_key = ?',
            [placeId, weekKey]
        );
        res.json({ success: true, voted, weekly_votes: countRow ? countRow.cnt : 0 });
    } catch (err) {
        console.error('❌ [Outing] 주간 투표 오류:', err.message);
        res.status(500).json({ success: false, message: '주간 투표 처리 중 오류가 발생했습니다.' });
    }
});

// 4. 주말 추천 장소 확정 + 가족 캘린더 원클릭 암호화 등록
router.post('/recommendations/confirm', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.username;
        const placeId = parseInt(req.body?.place_id, 10);
        const dateStr = String(req.body?.date || '').trim();
        const startTime = String(req.body?.start_time || '').trim();
        const weekKey = String(req.body?.week_key || getKstWeekendWindow().weekKey).trim().slice(0, 20);

        if (!placeId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return res.status(400).json({ success: false, message: '장소와 날짜(YYYY-MM-DD)를 확인해주세요.' });
        }
        if (startTime && !/^\d{2}:\d{2}$/.test(startTime)) {
            return res.status(400).json({ success: false, message: '시간 형식이 올바르지 않습니다.' });
        }

        const place = await dbGet('SELECT * FROM outing_places WHERE id = ?', [placeId]);
        if (!place) {
            return res.status(404).json({ success: false, message: '장소를 찾을 수 없습니다.' });
        }

        const titlePlain = `🗺️ ${place.name} (${place.category})`;
        const descParts = [place.address, place.ai_summary || place.memo, place.source_url].filter(Boolean);
        const descPlain = descParts.join(' / ').slice(0, 400);

        const encTitle = encryptCalendarText(titlePlain, userId);
        const encDesc = descPlain ? encryptCalendarText(descPlain, userId) : '';

        const calRes = await portalRun(
            `INSERT INTO calendar_events (user_id, title, start_date, end_date, start_time, color, description, scope)
             VALUES (?, ?, ?, ?, ?, '#0ea5e9', ?, 'family')`,
            [userId, encTitle, dateStr, dateStr, startTime, encDesc]
        );
        try { invalidateSummaryCache(); } catch (_) {}

        await dbRun(
            `UPDATE outing_weekly_picks SET confirmed_place_id = ?, confirmed_date = ? WHERE week_key = ?`,
            [placeId, dateStr, weekKey]
        );

        writeOutingLog('weekly_confirm', 'ok', userId, `${weekKey} 확정: ${place.name} (${dateStr})`);

        res.status(201).json({
            success: true,
            calendar_event_id: calRes.lastID,
            message: `${dateStr} 가족 일정에 '${place.name}'을(를) 확정 등록했어요!`
        });
    } catch (err) {
        console.error('❌ [Outing] 주말 확정 등록 오류:', err.message);
        res.status(500).json({ success: false, message: '주말 일정 확정 중 오류가 발생했습니다.' });
    }
});

// 5. 가족 사진첩 GPS/날짜 자동 회고 미리보기
router.get('/album-sync/preview', authenticateToken, async (req, res) => {
    try {
        const result = await previewAlbumSync();
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('❌ [Outing] 사진첩 회고 미리보기 오류:', err.message);
        res.status(500).json({ success: false, message: '사진첩 매칭 정보를 불러오지 못했습니다.' });
    }
});

// 6. 가족 사진첩 회고 연결 적용
router.post('/album-sync/apply', authenticateToken, async (req, res) => {
    try {
        const items = Array.isArray(req.body?.items) ? req.body.items : [];
        if (items.length === 0) {
            return res.status(400).json({ success: false, message: '연결할 항목을 선택해주세요.' });
        }
        const summary = await applyAlbumSync(items, req.user.username);
        res.json({
            success: true,
            ...summary,
            message: `방문 기록 ${summary.createdVisits + summary.updatedVisits}건에 사진 ${summary.linkedCount}장을 연결했어요!`
        });
    } catch (err) {
        console.error('❌ [Outing] 사진첩 회고 적용 오류:', err.message);
        res.status(500).json({ success: false, message: '사진첩 연결 중 오류가 발생했습니다.' });
    }
});

// 7. 관리자 설정 조회 (금요일 자동 추천 ON/OFF, 발송 요일·시간, 최근 로그)
router.get('/admin/settings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const [enabled, day, time, lastPushKey, recentLogs] = await Promise.all([
            getOutingSetting('weekly_recommend_enabled', '1'),
            getOutingSetting('weekly_recommend_day', '5'),
            getOutingSetting('weekly_recommend_time', '18:00'),
            getOutingSetting('last_weekly_push_key', ''),
            dbAll('SELECT id, event_type, status, actor, detail, duration_ms, created_at FROM outing_logs ORDER BY id DESC LIMIT 20')
        ]);
        res.json({
            success: true,
            settings: {
                weekly_recommend_enabled: enabled === '1',
                weekly_recommend_day: parseInt(day, 10) || 5,
                weekly_recommend_time: time || '18:00',
                last_weekly_push_key: lastPushKey || ''
            },
            recentLogs
        });
    } catch (err) {
        console.error('❌ [Outing] 관리자 설정 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '설정 조회 중 오류가 발생했습니다.' });
    }
});

// 8. 관리자 설정 변경 (금요일 자동 추천 ON/OFF, 요일·시간)
router.put('/admin/settings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const body = req.body || {};
        if (typeof body.weekly_recommend_enabled === 'boolean') {
            await setOutingSetting('weekly_recommend_enabled', body.weekly_recommend_enabled ? '1' : '0');
        }
        if (body.weekly_recommend_day !== undefined) {
            const d = parseInt(body.weekly_recommend_day, 10);
            if (!Number.isFinite(d) || d < 0 || d > 6) {
                return res.status(400).json({ success: false, message: '요일 값은 0(일)~6(토) 사이여야 합니다.' });
            }
            await setOutingSetting('weekly_recommend_day', String(d));
        }
        if (body.weekly_recommend_time !== undefined) {
            const t = String(body.weekly_recommend_time).trim();
            if (!/^\d{2}:\d{2}$/.test(t)) {
                return res.status(400).json({ success: false, message: '시간은 HH:MM 형식으로 입력해주세요.' });
            }
            await setOutingSetting('weekly_recommend_time', t);
        }

        writeOutingLog('admin_settings', 'ok', req.user.username, '주간 추천 스케줄 설정 변경');
        res.json({ success: true, message: '설정이 저장되었습니다.' });
    } catch (err) {
        console.error('❌ [Outing] 관리자 설정 저장 오류:', err.message);
        res.status(500).json({ success: false, message: '설정 저장 중 오류가 발생했습니다.' });
    }
});

module.exports = router;
