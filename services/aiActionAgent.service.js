/**
 * ⚡ JG 포털 AI 액션 에이전트 (aiActionAgent.service.js)
 * - [핵심 역할] 자연어 명령을 감지하여 캘린더 일정, 혈압 기록, 메모를 실시간 DB에 안전 등록
 * - [보안] 캘린더 및 메모 데이터 AES-256-GCM 암호화 저장 준수
 * - [규칙 2] 100% 일상 친화적인 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { db, portalDb } = require('./db');
const { encryptCalendarText, encryptMemoText } = require('./crypto.service');
const { classifyBloodPressure } = require('./bloodClassifier.util');
const { invalidateSummaryCache } = require('./portalSummary.service');
const { ADMIN_USERS } = require('../config/constants');
const { getAiConfig } = require('./aiConfig.service');
const { recordUndoableAction, isUndoRequestPrompt, undoRecentAction } = require('./ai/aiActionUndo.service');
const {
    hasBloodAccess,
    isMedicationCheckCommand,
    executeMedicationCheckAction,
    parseFeverAction,
    executeFeverAction,
    parseHospitalAction,
    executeHospitalAction,
    tryExecuteWikiAction
} = require('./ai/aiHealthWikiActions.service');
const {
    parseOutingWishAction,
    executeOutingWishAction,
    parseWikiTodoAction,
    parseWikiDdayAction,
    prepareWikiTodoPending,
    prepareWikiDdayPending,
    prepareMedicationCheckPending
} = require('./ai/aiOutingWikiActions.service');
const { getNotifyTimingDisplay } = require('./calendarTimingParser.util');
const {
    parseCalendarAlarmUpdateAction,
    executeCalendarAlarmUpdateAction
} = require('./ai/aiCalendarAlarmActions.service');
const {
    formatKoreanTime,
    parseKoreanDateTime,
    parseCalendarAction,
    parseBloodAction,
    parseMemoAction
} = require('./ai/aiActionParsers.util');

const isAdminUser = (u) => !!(u && (u.role === 'admin' || (u.username && ADMIN_USERS && (ADMIN_USERS.has ? ADMIN_USERS.has(u.username) : ADMIN_USERS.includes(u.username)))));
const isAdminPageQuery = (p) => typeof p === 'string' && /(관리자\s*(페이지|화면|메뉴|설정|계정|비번|비밀번호)|admin\s*(page|view)?|마스터\s*비번|db\s*(인스펙터|관리|원시)|서버\s*설정\s*(변경|수정))/i.test(p);

/**
 * 🚀 액션 실행기: 실제 DB 등록 및 결과 카드 생성
 */
async function executeAction({ action, user, userName }) {
    const userId = user?.username || 'admin';

    // 1. 📅 캘린더 일정 등록
    if (action.type === 'CALENDAR') {
        const encryptedTitle = encryptCalendarText(action.title, userId, action.isFamily);
        const encryptedMemo = encryptCalendarText((action.memo || '').trim(), userId, action.isFamily);
        const isAllDayVal = action.isAllDay ? 1 : 0;
        const color = action.category === '가족' ? '#ec4899' : (action.category === '업무' ? '#6366f1' : (action.category === '중요' ? '#ef4444' : '#10b981'));
        const notifyTiming = action.notifyTiming || 'exact';

        return new Promise((resolve) => {
            const query = `INSERT INTO calendar_events (user_id, title, event_date, event_time, category, color, memo, is_all_day, is_family, notify_timing, notify_repeat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`;
            portalDb.run(query, [
                userId,
                encryptedTitle,
                action.eventDate,
                action.eventTime || '',
                action.category,
                color,
                encryptedMemo,
                isAllDayVal,
                action.isFamily,
                notifyTiming
            ], function(err) {
                if (err) {
                    console.error('[ActionAgent 캘린더 등록 실패]:', err);
                    return resolve({
                        success: false,
                        message: '일정 등록 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
                    });
                }
                try { invalidateSummaryCache(); } catch (_) {}
                const undoToken = recordUndoableAction(userId, { actionType: 'CALENDAR', id: this.lastID, label: `일정 '${action.title}'` });

                const timeDesc = action.isAllDay ? '종일 일정 ☀️' : formatKoreanTime(action.eventTime);
                const notifyDesc = getNotifyTimingDisplay(notifyTiming);
                const familyBadge = action.isFamily ? ' (가족 공유 👨‍👩‍👧‍👦)' : ' (내 개인 일정 🔒)';
                const memoLine = action.memo ? `- **장소/메모**: ${action.memo.replace(/\n/g, ', ')}\n` : '';
                const warnLine = action.alarmWarning ? `\n${action.alarmWarning}\n` : '';
                const card = `새로운 일정을 **캘린더**에 성공적으로 등록했습니다! 📅\n\n` +
                    `- **일정 내용**: **${action.title}**${familyBadge}\n` +
                    `- **일정 날짜**: ${action.eventDate}\n` +
                    `- **일정 시간**: ${timeDesc}\n` +
                    (memoLine ? memoLine : '') +
                    `- **알림 설정**: ${notifyDesc}\n` +
                    `- **분류**: ${action.category}\n` +
                    warnLine + `\n` +
                    `👉 [**캘린더 바로가기**](/calendar)`;

                resolve({
                    success: true,
                    actionType: 'CALENDAR',
                    id: this.lastID,
                    undoToken,
                    message: card,
                    meta: { id: this.lastID, title: action.title, date: action.eventDate, time: action.eventTime, notifyTiming, memo: action.memo, undoToken }
                });
            });
        });
    }

    // 2. 🩺 혈압/건강 기록 등록 (본인 user_id 격리)
    if (action.type === 'BLOOD') {
        const grade = classifyBloodPressure(action.systolic, action.diastolic);
        const gradeText = grade ? `${grade.name} (${grade.label})` : '정상 범위';

        return new Promise((resolve) => {
            const query = `
                INSERT INTO records (user_id, systolic, diastolic, pulse, measured_at, timing)
                VALUES (?, ?, ?, ?, ?, ?)
            `;
            db.run(query, [
                userId,
                action.systolic,
                action.diastolic,
                action.pulse || null,
                action.measuredAt,
                action.timing
            ], function(err) {
                if (err) {
                    console.error('[ActionAgent 혈압 등록 실패]:', err);
                    return resolve({
                        success: false,
                        message: '혈압 기록 저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
                    });
                }

                const undoToken = recordUndoableAction(userId, { actionType: 'BLOOD', id: this.lastID, label: `혈압 ${action.systolic}/${action.diastolic}` });
                const pulseDesc = action.pulse ? `, 맥박 **${action.pulse}** bpm` : '';
                const timingDesc = action.timing === 'morning' ? '아침 측정 🌅' : (action.timing === 'evening' ? '저녁 측정 🌙' : '낮 측정 ☀️');
                const card = `방금 측정한 혈압 수치를 **혈압·건강 관리**에 기록했습니다! 🩺\n\n` +
                    `- **측정 수치**: **${action.systolic} / ${action.diastolic}** mmHg${pulseDesc}\n` +
                    `- **진단 결과**: **${gradeText}**\n` +
                    `- **측정 구분**: ${timingDesc}\n\n` +
                    `👉 [**혈압·건강 관리 바로가기**](/blood)`;

                resolve({
                    success: true,
                    actionType: 'BLOOD',
                    id: this.lastID,
                    undoToken,
                    message: card,
                    meta: { id: this.lastID, systolic: action.systolic, diastolic: action.diastolic, pulse: action.pulse, undoToken }
                });
            });
        });
    }

    // 3. 📝 메모 등록
    if (action.type === 'MEMO') {
        const encTitle = encryptMemoText(action.title, userId);
        const encContent = encryptMemoText(action.content, userId);

        return new Promise((resolve) => {
            const query = `
                INSERT INTO user_memos (user_id, title, content, category, color, is_pinned, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, datetime('now', 'localtime'), datetime('now', 'localtime'))
            `;
            portalDb.run(query, [userId, encTitle, encContent, action.category, action.color], function(err) {
                if (err) {
                    console.error('[ActionAgent 메모 등록 실패]:', err);
                    return resolve({
                        success: false,
                        message: '메모 저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
                    });
                }

                const undoToken = recordUndoableAction(userId, { actionType: 'MEMO', id: this.lastID, label: `메모 '${action.title}'` });
                const catBadge = action.category === 'todo' ? '할 일 (To-Do) ✅' : (action.category === 'idea' ? '아이디어 💡' : '일반 메모 📝');
                const card = `새로운 메모를 **포털 메모장**에 안전하게 보관했습니다! 📝\n\n` +
                    `- **제목**: **${action.title}**\n` +
                    `- **내용**: ${action.content}\n` +
                    `- **분류**: ${catBadge}\n\n` +
                    `👉 [**포털 메모장 바로가기**](/portal)`;

                resolve({
                    success: true,
                    actionType: 'MEMO',
                    id: this.lastID,
                    undoToken,
                    message: card,
                    meta: { id: this.lastID, title: action.title, category: action.category, undoToken }
                });
            });
        });
    }

    return { success: false, message: '지원되지 않는 액션 유형입니다.' };
}

function wrapActionWithUndo(res, userId) {
    if (res && res.success && res.undoMeta) {
        const undoToken = recordUndoableAction(userId, res.undoMeta);
        return { ...res, undoToken, meta: { ...(res.meta || {}), undoToken } };
    }
    return res;
}

/**
 * 🎯 사용자 입력에서 액션 의도 감지 및 즉시 실행 (보안 가드, 스위치, Undo 통합)
 */
async function handleActionIntent({ prompt, history = [], user, userName }) {
    if (!prompt || typeof prompt !== 'string') return { handled: false };
    if (isAdminPageQuery(prompt)) return { handled: false };
    const userId = user?.username || 'admin';
    const cfg = getAiConfig();

    // 0. ↩️ 방금 등록 취소 요청
    if (isUndoRequestPrompt(prompt)) {
        const undoRes = await undoRecentAction({ user });
        return { handled: true, actionType: 'UNDO', ...undoRes };
    }

    // 1. 🩺 혈압 기록 액션 (blood 권한자 본인 격리)
    const bloodAction = parseBloodAction(prompt);
    if (bloodAction) {
        if (cfg.actionHealthEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'BLOOD', message: '⚙️ 관리자 설정에서 대화창 건강 기록 생성 기능이 비활성화되어 있어요.' };
        if (!hasBloodAccess(user)) return { handled: true, success: false, blockedByPolicy: true, actionType: 'BLOOD', message: '🔒 건강 관리 서비스 접근 권한이 없어 혈압을 기록할 수 없어요.' };
        return { handled: true, ...(await executeAction({ action: bloodAction, user, userName })) };
    }

    // 2. 💊 약 복용 완료 체크 (실행 전 확인 버튼 1단계)
    if (isMedicationCheckCommand(prompt)) {
        if (cfg.actionHealthEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'MEDICATION_CHECK', message: '⚙️ 관리자 설정에서 대화창 건강 기록 생성 기능이 비활성화되어 있어요.' };
        const res = await prepareMedicationCheckPending(prompt, user);
        return { handled: true, ...res };
    }

    // 2-1. 🗺️ 나들이 찜 등록 (즉시 실행 + 원클릭 Undo)
    const outingWishAction = parseOutingWishAction(prompt);
    if (outingWishAction) {
        if (cfg.actionOutingEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'OUTING_WISH', message: '⚙️ 관리자 설정에서 대화창 나들이 찜 등록 기능이 비활성화되어 있어요.' };
        const res = await executeOutingWishAction(outingWishAction, user);
        return { handled: true, ...wrapActionWithUndo(res, userId) };
    }

    // 2-2. ⏳ 위키 D-Day 등록 (실행 전 확인 버튼 1단계 — 캘린더 파서보다 우선)
    const wikiDdayAction = parseWikiDdayAction(prompt, parseKoreanDateTime);
    if (wikiDdayAction) {
        if (cfg.actionWikiEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'WIKI_DDAY', message: '⚙️ 관리자 설정에서 대화창 위키 작성 기능이 비활성화되어 있어요.' };
        return { handled: true, ...prepareWikiDdayPending(wikiDdayAction, user) };
    }

    // 2-3. 📋 위키 할일·루틴 등록 (실행 전 확인 버튼 1단계 — 메모/위키 문서 파서보다 우선)
    const wikiTodoAction = parseWikiTodoAction(prompt);
    if (wikiTodoAction) {
        if (cfg.actionWikiEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'WIKI_TODO', message: '⚙️ 관리자 설정에서 대화창 위키 작성 기능이 비활성화되어 있어요.' };
        return { handled: true, ...prepareWikiTodoPending(wikiTodoAction, user) };
    }

    // 3. 🌡️ 아이 체온 빠른 기록
    const feverAction = parseFeverAction(prompt);
    if (feverAction) {
        if (cfg.actionHealthEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'FEVER_LOG', message: '⚙️ 관리자 설정에서 대화창 건강 기록 생성 기능이 비활성화되어 있어요.' };
        const res = await executeFeverAction(feverAction, user);
        return { handled: true, ...wrapActionWithUndo(res, userId) };
    }

    // 4. 🏥 병원 진료·다음 예약 등록 (+ 캘린더 연동)
    const hospitalAction = parseHospitalAction(prompt, parseKoreanDateTime);
    if (hospitalAction) {
        if (cfg.actionHealthEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'HOSPITAL_VISIT', message: '⚙️ 관리자 설정에서 대화창 건강 기록 생성 기능이 비활성화되어 있어요.' };
        const res = await executeHospitalAction(hospitalAction, user);
        return { handled: true, ...wrapActionWithUndo(res, userId) };
    }

    // 5. 📅 후속 알람 변경 액션 (신규 등록 파서보다 먼저 판별)
    const alarmUpdateAction = parseCalendarAlarmUpdateAction(prompt);
    if (alarmUpdateAction) {
        if (cfg.actionCalendarEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'CALENDAR_ALARM_UPDATE', message: '⚙️ 관리자 설정에서 대화창 일정 관리 기능이 비활성화되어 있어요.' };
        return { handled: true, ...(await executeCalendarAlarmUpdateAction({ action: alarmUpdateAction, user })) };
    }

    // 6. 📅 일정 등록 액션
    const calendarAction = parseCalendarAction(prompt);
    if (calendarAction) {
        if (cfg.actionCalendarEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'CALENDAR', message: '⚙️ 관리자 설정에서 대화창 일정 생성 기능이 비활성화되어 있어요.' };
        return { handled: true, ...(await executeAction({ action: calendarAction, user, userName })) };
    }

    // 6. 📝 메모 등록 액션
    const memoAction = parseMemoAction(prompt);
    if (memoAction) {
        if (cfg.actionMemoEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'MEMO', message: '⚙️ 관리자 설정에서 대화창 메모 생성 기능이 비활성화되어 있어요.' };
        return { handled: true, ...(await executeAction({ action: memoAction, user, userName })) };
    }

    // 7. 📚 자연어 가족 위키 작성·병합
    const wikiRes = await tryExecuteWikiAction({ prompt, history, user, userName });
    if (wikiRes && wikiRes.handled) {
        if (cfg.actionWikiEnabled === false) return { handled: true, success: false, blockedByPolicy: true, actionType: 'WIKI_PUBLISH', message: '⚙️ 관리자 설정에서 대화창 위키 작성 기능이 비활성화되어 있어요.' };
        return { handled: true, ...wrapActionWithUndo(wikiRes, userId) };
    }

    return { handled: false };
}

module.exports = {
    formatKoreanTime,
    parseKoreanDateTime,
    parseCalendarAction,
    parseBloodAction,
    parseMemoAction,
    executeAction,
    handleActionIntent
};
