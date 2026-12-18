/**
 * 🔔 JG 포털 AI 비서 - 후속 캘린더 알람 변경 액션 서비스 (aiCalendarAlarmActions.service.js)
 * - 방금 등록한 일정(30분 이내), 일정 번호(#ID), 또는 제목 검색으로 기존 일정의 notify_timing 수정
 * - [보안] 본인 소유 일정 및 가족 공유 일정(is_family = 1)만 조회/수정 허용 (타인 개인 일정 접근 차단)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const { portalDb } = require('../db');
const { decryptCalendarText } = require('../crypto.service');
const { invalidateSummaryCache } = require('../portalSummary.service');
const { getLatestCalendarAction } = require('./aiActionUndo.service');
const {
    ALARM_NOUN,
    resolveNotifyTimingFromPrompt,
    getNotifyTimingDisplay,
    stripNotifyTimingPatterns
} = require('../calendarTimingParser.util');

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
    });
}

function dbAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

function getKstTodayStr() {
    const now = new Date();
    const kst = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + (9 * 3600000));
    const y = kst.getFullYear();
    const m = String(kst.getMonth() + 1).padStart(2, '0');
    const d = String(kst.getDate()).padStart(2, '0');
    return { kst, ymd: `${y}-${m}-${d}` };
}

function formatKoreanTimeShort(timeStr) {
    if (!timeStr) return '종일';
    const [hh, mm] = String(timeStr).split(':').map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mm)) return timeStr;
    const period = hh >= 12 ? '오후' : '오전';
    const h12 = hh === 0 ? 12 : (hh > 12 ? hh - 12 : hh);
    return mm > 0 ? `${period} ${h12}시 ${mm}분` : `${period} ${h12}시`;
}

/**
 * 🎯 후속 일정 알람 변경 의도 파싱
 */
function parseCalendarAlarmUpdateAction(prompt) {
    if (!prompt || typeof prompt !== 'string') return null;
    const trimmed = prompt.trim();
    if (!trimmed) return null;

    // 1. 기능 지원/방법 문의 가드
    if (/(지원\s*(돼|되나|하나|해요|됩니까)|가능\s*(해|한가|해요|합니까)|할\s*수\s*(있어|있나|있나요|있습니까)|어떻게\s*(해|하나요|바꿔|변경|수정|써)|기능\s*(있어|있나요)|방법)/i.test(trimmed)) {
        return null;
    }

    // 2. 알람/알림 키워드 필수
    if (!new RegExp(ALARM_NOUN, 'i').test(trimmed)) return null;

    const hasUpdateVerb = /(?:바꿔|바꾸|변경|수정|다시\s*설정|옮겨|미뤄|당겨|맞춰|켜|꺼|끄|해제|없애)/i.test(trimmed);
    const hasExistingRef = /(?:방금|아까|이전|마지막|그|이)\s*(?:등록한\s*)?(?:일정|약속|스케줄|거|것)|(?:일정|약속|스케줄)\s*#?\d+|#\d+\s*(?:일정|약속|스케줄)?/.test(trimmed);
    const hasNewCreateVerb = /(?:등록|추가|잡아|넣어|예약)\s*(?:해줘|해\s*주세요|해주세요|해|줘|줄래|바래|부탁|할래)/i.test(
        trimmed.replace(/(?:방금|아까|이전|마지막)\s*등록한/g, '')
    );

    if (!hasUpdateVerb && (!hasExistingRef || hasNewCreateVerb)) {
        return null;
    }
    if (hasNewCreateVerb && !hasExistingRef && !hasUpdateVerb) {
        return null;
    }

    // 3. 대상 유형 판별 (id -> latest -> title)
    const idMatch = trimmed.match(/(?:일정|약속|스케줄)\s*#?(\d+)/) || trimmed.match(/#(\d+)/);
    if (idMatch) {
        return {
            type: 'CALENDAR_ALARM_UPDATE',
            targetType: 'id',
            targetId: parseInt(idMatch[1], 10),
            titleQuery: '',
            rawPrompt: trimmed
        };
    }

    if (/(?:방금|아까|이전|마지막)\s*(?:등록한\s*)?(?:일정|약속|스케줄|거|것)?/.test(trimmed)) {
        return {
            type: 'CALENDAR_ALARM_UPDATE',
            targetType: 'latest',
            targetId: null,
            titleQuery: '',
            rawPrompt: trimmed
        };
    }

    // 알람/수정 동사/일반 명사를 걷어내어 제목 검색어 추출
    let rest = stripNotifyTimingPatterns(trimmed)
        .replace(new RegExp(`${ALARM_NOUN}(?:은|을|이|도|만|으로|로)?`, 'gi'), ' ')
        .replace(/(?:일정|약속|스케줄|캘린더)(?:의|은|는|이|가|을|를|에)?/gi, ' ')
        .replace(/(?:다시\s*설정|바꿔|바꾸|변경|수정|옮겨|미뤄|당겨|맞춰|켜|꺼|끄|해제|없애)\s*(?:줘|주세요|달라|해줘|해\s*주세요|해주세요|줄래|바래|부탁해|주라|요)?/gi, ' ')
        .replace(/^(?:그|이|저|내|나의|우리|가족)\s+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!rest || rest.length < 1) {
        return {
            type: 'CALENDAR_ALARM_UPDATE',
            targetType: 'latest',
            targetId: null,
            titleQuery: '',
            rawPrompt: trimmed
        };
    }

    return {
        type: 'CALENDAR_ALARM_UPDATE',
        targetType: 'title',
        targetId: null,
        titleQuery: rest,
        rawPrompt: trimmed
    };
}

/**
 * 🚀 후속 일정 알람 변경 실행
 */
async function executeCalendarAlarmUpdateAction({ action, user }) {
    const userId = user?.username;
    if (!userId) {
        return { success: false, actionType: 'CALENDAR_ALARM_UPDATE', message: '🔒 로그인 후 일정 알람을 변경할 수 있어요.' };
    }

    const { kst, ymd } = getKstTodayStr();
    const cols = 'id, user_id, title, event_date, event_time, is_all_day, is_family, category, notify_timing';
    let target = null;

    try {
        if (action.targetType === 'id') {
            const row = await dbGet(`SELECT ${cols} FROM calendar_events WHERE id = ?`, [action.targetId]);
            if (!row || (row.user_id !== userId && !row.is_family)) {
                return {
                    success: false,
                    actionType: 'CALENDAR_ALARM_UPDATE',
                    message: `⚠️ 일정 **#${action.targetId}**을 찾을 수 없거나 알람을 변경할 권한이 없어요.`
                };
            }
            target = row;
        } else if (action.targetType === 'latest') {
            const cached = getLatestCalendarAction(userId);
            if (cached && cached.id) {
                const row = await dbGet(
                    `SELECT ${cols} FROM calendar_events WHERE id = ? AND (user_id = ? OR is_family = 1)`,
                    [cached.id, userId]
                );
                if (row) target = row;
            }
            if (!target) {
                target = await dbGet(
                    `SELECT ${cols} FROM calendar_events
                     WHERE user_id = ? AND datetime(created_at) >= datetime('now', '-30 minutes', 'localtime')
                     ORDER BY id DESC LIMIT 1`,
                    [userId]
                );
            }
            if (!target) {
                return {
                    success: false,
                    actionType: 'CALENDAR_ALARM_UPDATE',
                    message: '⚠️ 최근 30분 내 등록한 일정을 찾지 못했어요.\n`일정 12 알람 1시간 전으로 바꿔줘` 또는 `치과 일정 알람 9시로 바꿔줘`처럼 말씀해 주세요.'
                };
            }
        } else {
            const rows = await dbAll(
                `SELECT ${cols} FROM calendar_events
                 WHERE is_completed = 0 AND event_date >= ? AND (user_id = ? OR is_family = 1)
                 ORDER BY event_date ASC, event_time ASC LIMIT 100`,
                [ymd, userId]
            );
            const normQuery = action.titleQuery.replace(/\s+/g, '').toLowerCase();
            const matched = rows
                .map((r) => ({
                    ...r,
                    plainTitle: decryptCalendarText(r.title, r.user_id || userId, Boolean(r.is_family))
                }))
                .filter((r) => r.plainTitle && r.plainTitle !== '🔒 [암호화된 일정]')
                .filter((r) => {
                    const normTitle = r.plainTitle.replace(/\s+/g, '').toLowerCase();
                    return normTitle.includes(normQuery) || normQuery.includes(normTitle);
                });

            if (matched.length === 0) {
                return {
                    success: false,
                    actionType: 'CALENDAR_ALARM_UPDATE',
                    message: `⚠️ **'${action.titleQuery}'**와 일치하는 다가오는 일정을 찾지 못했어요.`
                };
            }
            if (matched.length > 1) {
                const listLines = matched.slice(0, 5).map((r) => {
                    const tLabel = r.is_all_day ? '종일' : formatKoreanTimeShort(r.event_time);
                    return `- **#${r.id}** ${r.plainTitle} (${r.event_date} · ${tLabel})`;
                });
                return {
                    success: false,
                    actionType: 'CALENDAR_ALARM_UPDATE',
                    message: `🔎 **'${action.titleQuery}'** 일정이 ${matched.length}건 있어요. 번호를 지정해 다시 말씀해 주세요!\n\n${listLines.join('\n')}\n\n예: \`일정 ${matched[0].id} 알람 1시간 전으로 바꿔줘\``
                };
            }
            target = matched[0];
        }

        const plainTitle = target.plainTitle || decryptCalendarText(target.title, target.user_id || userId, Boolean(target.is_family));
        const resolved = resolveNotifyTimingFromPrompt(action.rawPrompt, {
            eventDate: target.event_date,
            eventTime: target.event_time,
            isAllDay: Boolean(target.is_all_day),
            nowKst: kst
        });

        if (!resolved.explicit) {
            return {
                success: false,
                actionType: 'CALENDAR_ALARM_UPDATE',
                message: '⏰ 원하시는 알람 시점을 함께 말씀해 주세요. (예: `1시간 전`, `전날 저녁 8시`, `알람 꺼줘`)'
            };
        }

        if (resolved.adjusted) {
            const existingLabel = getNotifyTimingDisplay(target.notify_timing || 'exact');
            return {
                success: false,
                actionType: 'CALENDAR_ALARM_UPDATE',
                message: `⚠️ 지정한 알람 시각이 이미 지났거나 일정 시작 이후여서 변경하지 않았어요.\n• 대상 일정: **#${target.id} ${plainTitle}** (${target.event_date})\n• 기존 설정 유지: **${existingLabel}**`
            };
        }

        await dbRun(
            `UPDATE calendar_events SET notify_timing = ?, notify_sent_count = 0 WHERE id = ? AND (user_id = ? OR is_family = 1)`,
            [resolved.notifyTiming, target.id, userId]
        );
        try { invalidateSummaryCache(); } catch (_) {}

        const newLabel = getNotifyTimingDisplay(resolved.notifyTiming);
        const timeDesc = target.is_all_day ? '종일 일정 ☀️' : formatKoreanTimeShort(target.event_time);
        return {
            success: true,
            actionType: 'CALENDAR_ALARM_UPDATE',
            id: target.id,
            message: `일정 알람 설정을 변경했어요! 🔔\n\n- **일정 (#${target.id})**: **${plainTitle}**\n- **일시**: ${target.event_date} (${timeDesc})\n- **새 알람 설정**: ${newLabel}\n\n👉 [**캘린더 바로가기**](/calendar)`
        };
    } catch (err) {
        console.error('[CalendarAlarmUpdate] 알람 변경 오류:', err.message);
        return {
            success: false,
            actionType: 'CALENDAR_ALARM_UPDATE',
            message: '⚠️ 일정 알람을 변경하는 중 일시적인 오류가 발생했어요. 잠시 후 다시 시도해 주세요.'
        };
    }
}

module.exports = {
    parseCalendarAlarmUpdateAction,
    executeCalendarAlarmUpdateAction
};
