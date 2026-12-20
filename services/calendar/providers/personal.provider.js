const { portalDb } = require('../../db');
const { decryptCalendarText } = require('../../crypto.service');

/**
 * 캘린더 등록 개인/가족 공유 일정 조회
 * - 본인 일정(user_id = ?) + 가족 공유 일정(is_family = 1 또는 category = '가족')
 * - 가족의 개인 일정은 관리자도 열람 불가, 관리자의 개인 일정은 가족도 열람 불가
 */
function fetchPersonalEvents({ userId }) {
    return new Promise((resolve) => {
        const query = "SELECT id, user_id, title, event_date, event_time, category, color, memo, is_completed, is_all_day, is_family, notify_timing, notify_repeat FROM calendar_events WHERE user_id = ? OR is_family = 1 OR category = '가족' ORDER BY event_date ASC";
        const params = [userId];

        portalDb.all(query, params, (err, rows) => {
            const events = [];
            if (!err && rows) {
                rows.forEach(r => {
                    const isFam = !!r.is_family || r.category === '가족';
                    const decTitle = decryptCalendarText(r.title, r.user_id, isFam);
                    const decMemo = decryptCalendarText(r.memo, r.user_id, isFam);
                    events.push({
                        id: `cal-${r.id}`,
                        dbId: r.id,
                        userId: r.user_id,
                        title: decTitle,
                        date: r.event_date,
                        time: r.event_time,
                        type: 'personal',
                        source: 'personal',
                        category: r.category || '일반',
                        color: r.color || '#6366f1',
                        memo: decMemo,
                        isCompleted: !!r.is_completed,
                        isAllDay: !!r.is_all_day,
                        isFamily: isFam,
                        notifyTiming: r.notify_timing || 'exact',
                        notifyRepeat: r.notify_repeat !== undefined ? r.notify_repeat : 1
                    });
                });
            }
            resolve(events);
        });
    });
}

module.exports = {
    fetchPersonalEvents
};
