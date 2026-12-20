const express = require('express');
const router = express.Router();
const { newsDb, portalDb } = require('../services/db');
const { authenticateToken } = require('../middleware/auth');
const { ADMIN_USERS } = require('../config/constants');
const { encryptCalendarText } = require('../services/crypto.service');
const { invalidateSummaryCache } = require('../services/portalSummary.service');
const { collectCalendarEvents } = require('../services/calendar/calendarRegistry.service');

// 입력값 형식 검증 (저장형 XSS 및 비정상 데이터 차단)
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const EVENT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EVENT_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const NOTIFY_TIMING_ALLOWED = new Set([
    'none', 'exact', '5m', '10m', '15m', '30m',
    '1h', '1hour_before', '2h', '3h', '1d', '2d'
]);
const CUSTOM_TIMING_RE = /^custom_[mhd]:\d{1,3}$/;
const ALLDAY_TIMING_RE = /^allday:\d{1,2}d(:[01]\d:[0-5]\d)?$/;
const AT_TIMING_RE = /^at:\d{4}-\d{2}-\d{2}T[01]\d:[0-5]\d$/;

function isValidNotifyTiming(value) {
    if (!value) return true;
    return (
        NOTIFY_TIMING_ALLOWED.has(value) ||
        CUSTOM_TIMING_RE.test(value) ||
        ALLDAY_TIMING_RE.test(value) ||
        AT_TIMING_RE.test(value)
    );
}

// 1. 전체 일정 목록 조회 (모듈형 프로바이더 통합 + 브리핑 시간표)
router.get('/events', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const isAdmin = Boolean(req.user.role === 'admin' || ADMIN_USERS.has(userId));

    // 뉴스 브리핑 텔레그램 발송 시간표 (briefing.db system_settings)
    let routineBriefingTimes = ['07:30', '20:00'];
    const briefingPromise = new Promise((resolve) => {
        if (!newsDb) return resolve();
        newsDb.get("SELECT value FROM system_settings WHERE key = 'telegram_briefing_times'", (err, row) => {
            if (!err && row && row.value) {
                try {
                    const times = JSON.parse(row.value);
                    if (Array.isArray(times) && times.length > 0) {
                        routineBriefingTimes = times;
                    }
                } catch(e) {}
            }
            resolve();
        });
    });

    const [{ events, layers }] = await Promise.all([
        collectCalendarEvents({ userId, isAdmin }),
        briefingPromise
    ]);

    res.json({ success: true, events, layers, routineBriefingTimes });
});

// 2. 커스텀 범례/카테고리 목록 조회
router.get('/categories', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    portalDb.all("SELECT id, name, color FROM calendar_categories WHERE user_id = ? OR user_id = 'admin' ORDER BY id ASC", [userId], (err, rows) => {
        if (err) {
            console.error('[Calendar 범례 조회 실패]:', err.message);
            return res.status(500).json({ success: false, message: '범례 조회 실패' });
        }
        res.json({ success: true, categories: rows || [] });
    });
});

// 3. 커스텀 범례 추가
router.post('/categories', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const { name, color = '#6366f1' } = req.body;
    if (!name || !name.trim()) {
        return res.status(400).json({ success: false, message: '범례 이름을 입력해주세요.' });
    }
    const cleanName = String(name).trim().slice(0, 30);
    const cleanColor = String(color || '#6366f1').trim();
    if (!cleanName) {
        return res.status(400).json({ success: false, message: '범례 이름을 입력해주세요.' });
    }
    if (!HEX_COLOR_RE.test(cleanColor)) {
        return res.status(400).json({ success: false, message: '올바른 색상 코드(#RRGGBB)를 입력해주세요.' });
    }

    portalDb.run("INSERT INTO calendar_categories (user_id, name, color) VALUES (?, ?, ?)", [userId, cleanName, cleanColor], function(err) {
        if (err) {
            console.error('[Calendar 범례 추가 실패]:', err.message);
            return res.status(500).json({ success: false, message: '범례 추가 실패' });
        }
        res.json({ success: true, id: this.lastID, name: cleanName, color: cleanColor, message: '새 범례가 추가되었습니다.' });
    });
});

// 4. 커스텀 범례 삭제
router.delete('/categories/:id', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const isAdmin = (req.user.role === 'admin' || ADMIN_USERS.has(userId)) ? 1 : 0;
    const catId = req.params.id;
    portalDb.run("DELETE FROM calendar_categories WHERE id = ? AND (user_id = ? OR ? = 1)", [catId, userId, isAdmin], function(err) {
        if (err) {
            return res.status(500).json({ success: false, message: '범례 삭제 실패' });
        }
        res.json({ success: true, message: '범례가 삭제되었습니다.' });
    });
});

// 5. 새 일정 등록
router.post('/events', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const {
        title,
        event_date,
        event_time = '',
        category = '일반',
        color = '#6366f1',
        memo = '',
        is_all_day = 0,
        is_family = 0,
        notify_timing = 'exact',
        notify_repeat = 1
    } = req.body;

    if (!title || !event_date) {
        return res.status(400).json({ success: false, message: '일정 제목과 날짜(YYYY-MM-DD)를 입력해주세요.' });
    }

    const isAllDayVal = is_all_day ? 1 : 0;
    const isFamilyVal = (is_family || category === '가족') ? 1 : 0;
    const cleanDate = String(event_date).trim();
    const timeVal = isAllDayVal ? '' : String(event_time || '').trim();
    const cleanColor = String(color || '#6366f1').trim();
    const cleanCategory = String(category || '일반').trim().slice(0, 30) || '일반';
    const cleanNotifyTiming = String(notify_timing || 'exact').trim();
    const cleanRepeat = Math.min(10, Math.max(1, parseInt(notify_repeat, 10) || 1));

    if (!EVENT_DATE_RE.test(cleanDate)) {
        return res.status(400).json({ success: false, message: '날짜 형식(YYYY-MM-DD)이 올바르지 않습니다.' });
    }
    if (timeVal && !EVENT_TIME_RE.test(timeVal)) {
        return res.status(400).json({ success: false, message: '시간 형식(HH:MM)이 올바르지 않습니다.' });
    }
    if (!HEX_COLOR_RE.test(cleanColor)) {
        return res.status(400).json({ success: false, message: '올바른 색상 코드(#RRGGBB)를 입력해주세요.' });
    }
    if (!isValidNotifyTiming(cleanNotifyTiming)) {
        return res.status(400).json({ success: false, message: '알림 시각 설정이 올바르지 않습니다.' });
    }

    const encryptedTitle = encryptCalendarText(String(title).trim(), userId, isFamilyVal);
    const encryptedMemo = encryptCalendarText(String(memo || '').trim(), userId, isFamilyVal);

    const query = `
        INSERT INTO calendar_events (user_id, title, event_date, event_time, category, color, memo, is_all_day, is_family, notify_timing, notify_repeat)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    portalDb.run(query, [
        userId,
        encryptedTitle,
        cleanDate,
        timeVal,
        cleanCategory,
        cleanColor,
        encryptedMemo,
        isAllDayVal,
        isFamilyVal,
        cleanNotifyTiming,
        cleanRepeat
    ], function(err) {
        if (err) {
            console.error('[Calendar 등록 실패]:', err.message);
            return res.status(500).json({ success: false, message: '일정 등록 실패' });
        }
        try { invalidateSummaryCache(); } catch (_) {}
        res.json({ success: true, id: this.lastID, message: '새 일정이 등록되었습니다.' });
    });
});

// 6. 기존 일정 수정
router.put('/events/:id', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const isAdmin = (req.user.role === 'admin' || ADMIN_USERS.has(userId)) ? 1 : 0;
    const eventId = req.params.id;
    const {
        title,
        event_date,
        event_time = '',
        category = '일반',
        color = '#6366f1',
        memo = '',
        is_all_day = 0,
        is_family = 0,
        notify_timing = 'exact',
        notify_repeat = 1
    } = req.body;

    if (!title || !event_date) {
        return res.status(400).json({ success: false, message: '일정 제목과 날짜(YYYY-MM-DD)를 입력해주세요.' });
    }

    const isAllDayVal = is_all_day ? 1 : 0;
    const isFamilyVal = (is_family || category === '가족') ? 1 : 0;
    const cleanDate = String(event_date).trim();
    const timeVal = isAllDayVal ? '' : String(event_time || '').trim();
    const cleanColor = String(color || '#6366f1').trim();
    const cleanCategory = String(category || '일반').trim().slice(0, 30) || '일반';
    const cleanNotifyTiming = String(notify_timing || 'exact').trim();
    const cleanRepeat = Math.min(10, Math.max(1, parseInt(notify_repeat, 10) || 1));

    if (!EVENT_DATE_RE.test(cleanDate)) {
        return res.status(400).json({ success: false, message: '날짜 형식(YYYY-MM-DD)이 올바르지 않습니다.' });
    }
    if (timeVal && !EVENT_TIME_RE.test(timeVal)) {
        return res.status(400).json({ success: false, message: '시간 형식(HH:MM)이 올바르지 않습니다.' });
    }
    if (!HEX_COLOR_RE.test(cleanColor)) {
        return res.status(400).json({ success: false, message: '올바른 색상 코드(#RRGGBB)를 입력해주세요.' });
    }
    if (!isValidNotifyTiming(cleanNotifyTiming)) {
        return res.status(400).json({ success: false, message: '알림 시각 설정이 올바르지 않습니다.' });
    }

    const encryptedTitle = encryptCalendarText(String(title).trim(), userId, isFamilyVal);
    const encryptedMemo = encryptCalendarText(String(memo || '').trim(), userId, isFamilyVal);

    const query = `
        UPDATE calendar_events
        SET title = ?, event_date = ?, event_time = ?, category = ?, color = ?, memo = ?,
            is_all_day = ?, is_family = ?, notify_timing = ?, notify_repeat = ?, notify_sent_count = 0
        WHERE id = ? AND (user_id = ? OR (? = 1 AND (is_family = 1 OR category = '가족')))
    `;
    portalDb.run(query, [
        encryptedTitle,
        cleanDate,
        timeVal,
        cleanCategory,
        cleanColor,
        encryptedMemo,
        isAllDayVal,
        isFamilyVal,
        cleanNotifyTiming,
        cleanRepeat,
        eventId,
        userId,
        isAdmin
    ], function(err) {
        if (err) {
            console.error('[Calendar 일정 수정 실패]:', err.message);
            return res.status(500).json({ success: false, message: '일정 수정 실패' });
        }
        try { invalidateSummaryCache(); } catch (_) {}
        res.json({ success: true, message: '일정이 수정되었습니다.' });
    });
});

// 7. 일정 삭제
router.delete('/events/:id', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const isAdmin = (req.user.role === 'admin' || ADMIN_USERS.has(userId)) ? 1 : 0;
    const eventId = req.params.id;

    portalDb.run("DELETE FROM calendar_events WHERE id = ? AND (user_id = ? OR (? = 1 AND (is_family = 1 OR category = '가족')))", [eventId, userId, isAdmin], function(err) {
        if (err) return res.status(500).json({ success: false, message: '일정 삭제 실패' });
        try { invalidateSummaryCache(); } catch (_) {}
        res.json({ success: true, message: '일정이 삭제되었습니다.' });
    });
});

// 8. 일정 완료 토글
router.patch('/events/:id/toggle', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const isAdmin = (req.user.role === 'admin' || ADMIN_USERS.has(userId)) ? 1 : 0;
    const eventId = req.params.id;

    portalDb.run(`
        UPDATE calendar_events 
        SET is_completed = CASE WHEN is_completed = 1 THEN 0 ELSE 1 END
        WHERE id = ? AND (user_id = ? OR (? = 1 AND (is_family = 1 OR category = '가족')))
    `, [eventId, userId, isAdmin], function(err) {
        if (err) return res.status(500).json({ success: false, message: '완료 토글 실패' });
        try { invalidateSummaryCache(); } catch (_) {}
        res.json({ success: true, message: '일정 상태가 변경되었습니다.' });
    });
});

module.exports = router;
