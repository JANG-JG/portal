/**
 * 🛡️ JG 포털 AI 비서 - 1단계 실행 전 확인(Pending Action) 토큰 스토어 (aiPendingAction.service.js)
 * - 위키 할일·D-Day·약 복용 체크처럼 확인이 필요한 자연어 액션을 단발성 토큰으로 임시 보관
 * - 엄격한 소유자 검증(IDOR 차단: 관리자라도 타인의 확인 토큰 임의 실행 금지)
 * - 유효시간 10분 / 최대 200건 상한
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const crypto = require('crypto');

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_ENTRIES = 200;
const pendingActionMap = new Map();

function pruneExpired(now = Date.now()) {
    for (const [key, entry] of pendingActionMap.entries()) {
        if (!entry || now - entry.createdAt > PENDING_TTL_MS) {
            pendingActionMap.delete(key);
        }
    }
    while (pendingActionMap.size >= MAX_PENDING_ENTRIES) {
        const oldestKey = pendingActionMap.keys().next().value;
        if (!oldestKey) break;
        pendingActionMap.delete(oldestKey);
    }
}

function makeConfirmToken() {
    return `act_${crypto.randomBytes(12).toString('hex')}`;
}

/**
 * 실행 전 확인이 필요한 대기 액션 등록
 * 반환값은 클라이언트에 안전하게 전달 가능한 요약 메타만 포함 (내부 payload 제외)
 */
function createPendingAction({
    userId,
    actionType,
    title,
    summaryLines = [],
    confirmLabel = '확인하고 실행',
    cancelLabel = '취소',
    payload = {}
}) {
    if (!userId || !actionType) return null;
    pruneExpired();

    const confirmToken = makeConfirmToken();
    const safeLines = Array.isArray(summaryLines)
        ? summaryLines.map((line) => String(line || '').trim()).filter(Boolean).slice(0, 6)
        : [];

    const entry = {
        confirmToken,
        userId: String(userId),
        actionType: String(actionType),
        title: String(title || '작업 실행 확인').slice(0, 80),
        summaryLines: safeLines,
        confirmLabel: String(confirmLabel || '확인하고 실행').slice(0, 32),
        cancelLabel: String(cancelLabel || '취소').slice(0, 20),
        payload: payload && typeof payload === 'object' ? { ...payload } : {},
        createdAt: Date.now()
    };

    pendingActionMap.set(confirmToken, entry);

    return {
        confirmToken,
        actionType: entry.actionType,
        title: entry.title,
        summaryLines: entry.summaryLines,
        confirmLabel: entry.confirmLabel,
        cancelLabel: entry.cancelLabel
    };
}

/**
 * 대기 액션 단발성 소비 및 소유자 검증
 */
function consumePendingAction({ user, confirmToken }) {
    const userId = user && user.username ? String(user.username) : '';
    if (!userId) {
        return { ok: false, statusCode: 401, message: '로그인이 필요합니다.' };
    }
    const token = String(confirmToken || '').trim();
    if (!token || !/^act_[a-f0-9]{16,40}$/.test(token)) {
        return { ok: false, statusCode: 400, message: '유효하지 않은 확인 요청입니다.' };
    }

    const entry = pendingActionMap.get(token);
    if (!entry) {
        return { ok: false, statusCode: 400, message: '이미 처리되었거나 만료된 확인 요청입니다.' };
    }
    if (Date.now() - entry.createdAt > PENDING_TTL_MS) {
        pendingActionMap.delete(token);
        return { ok: false, statusCode: 400, message: '확인 가능 시간(10분)이 지났습니다. 다시 말씀해 주세요.' };
    }
    // IDOR 원천 차단: 관리자 계정이더라도 본인이 생성한 요청만 실행/취소 가능
    if (entry.userId !== userId) {
        return { ok: false, statusCode: 403, message: '본인이 요청한 작업만 확인하거나 취소할 수 있어요.' };
    }

    pendingActionMap.delete(token);
    return { ok: true, entry };
}

module.exports = {
    PENDING_TTL_MS,
    createPendingAction,
    consumePendingAction
};
