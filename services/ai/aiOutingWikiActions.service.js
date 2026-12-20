/**
 * 🗺️📚💊 JG 포털 AI 비서 - Phase 3 자연어 액션 서비스 (aiOutingWikiActions.service.js)
 * - 액션 1: 나들이 찜 (즉시 실행 + 원클릭 Undo)
 * - 액션 2: 위키 할일·D-Day (실행 전 확인 버튼 1단계 → HP15 내부 HTTP API)
 * - 액션 3: 약 복용 체크 (실행 전 확인 버튼 1단계 → health.db 안전 기록)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 권한·파라미터 검증
 */

const { isServiceAllowed } = require('../moduleRegistry.service');
const { getAiConfig } = require('../aiConfig.service');
const { invalidateSummaryCache } = require('../portalSummary.service');
const { getInternalServiceUrls, requestInternalJson } = require('../internalApi.service');
const { invalidateWikiCalendarCache } = require('../calendar/providers/wiki.provider');
const { dbGet: outingDbGet, dbRun: outingDbRun } = require('../outing/outingDb.service');
const { searchKakaoPlace } = require('../outing/outingParser.service');
const { recordUndoableAction } = require('./aiActionUndo.service');
const { createPendingAction, consumePendingAction } = require('./aiPendingAction.service');
const {
    hasBloodAccess,
    hasWikiAccess,
    prepareMedicationCheckCandidate,
    executeConfirmedMedicationCheck
} = require('./aiHealthWikiActions.service');
const { ADMIN_USERS } = require('../../config/constants');

function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin' || !!(user.username && ADMIN_USERS && (ADMIN_USERS.has ? ADMIN_USERS.has(user.username) : ADMIN_USERS.includes(user.username)));
}

function hasOutingAccess(user) {
    return Boolean(user && (isAdminUser(user) || isServiceAllowed(user, 'outing')));
}

function isCapabilityQuestion(text) {
    return /(지원\s*(돼|되나|하나|해요|됩니까)|가능\s*(해|한가|해요|합니까)|할\s*수\s*(있어|있나|있나요|있습니까)|어떻게\s*(해|하나요|등록해|추가해|써)|기능\s*(있어|있나요)|방법)/i.test(text);
}

const REGION_HINTS = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주', '계룡', '공주', '논산', '천안', '아산', '전주', '여수', '강릉', '속초', '경주'];

/**
 * 🗺️ 1. 나들이 찜 파서 (즉시 실행 + 원클릭 Undo 대상)
 */
function parseOutingWishAction(prompt) {
    const text = String(prompt || '').trim();
    if (!text || isCapabilityQuestion(text)) return null;

    const hasExplicitWishVerb = /(?:찜\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|추가|등록|저장|넣어|해|하자|하기)|위시\s*리스트\s*(?:에)?\s*(?:추가|등록|저장|넣어)|가\s*볼\s*곳\s*(?:에)?\s*(?:추가|등록|저장|넣어|찜))/i.test(text);
    if (!hasExplicitWishVerb) return null;

    const isReadQuery = /(추천|알려\s*(줘|주세요|줄래|달라)|보여\s*(줘|주세요)|뭐\s*있|어디\s*(갈까|좋아)|찾아\s*(줘|주세요)|목록\s*(보여|알려)|있나요|있어\?)/i.test(text);
    if (isReadQuery && !/(?:찜\s*해\s*줘|찜\s*추가|위시\s*리스트에\s*넣어|위시\s*리스트에\s*추가)/i.test(text)) {
        return null;
    }

    let category = '나들이';
    if (/(맛집|식당|밥집|국수|고기|초밥|칼국수|빵집)/.test(text)) category = '맛집';
    else if (/(카페|커피|베이커리|디저트)/.test(text)) category = '카페';
    else if (/(키즈|아이랑|어린이|체험|놀이터|아쿠아리움|동물원|과학관)/.test(text)) category = '키즈';
    else if (/(여행|숙소|호텔|펜션|캠핑|글램핑)/.test(text)) category = '여행';

    const region = REGION_HINTS.find((r) => text.includes(r)) || '';

    const cleanedName = text
        .replace(/(?:우리\s*가족|가족)?\s*(?:나들이|맛집|여행|카페)?\s*(?:위시\s*리스트|가\s*볼\s*곳|찜\s*목록)(?:에|으로)?/gi, ' ')
        .replace(/(?:찜\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|추가\s*해\s*줘|추가해줘|등록\s*해\s*줘|등록해줘|저장\s*해\s*줘|저장해줘|넣어\s*줘|넣어줘|추가|등록|저장|넣어|해|하자|하기))/gi, ' ')
        .replace(/(?:추가|등록|저장|넣어)\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|줘|줄래|부탁)?/gi, ' ')
        .replace(/(?:나들이|맛집)\s*$/g, '')
        .replace(/[?!.,'"“”‘’]+/g, ' ')
        .replace(/\s+(?:을|를|도|로|으로|에)\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);

    if (!cleanedName || cleanedName.length < 2) return null;
    return { name: cleanedName, category, region };
}

/**
 * 🗺️ 나들이 찜 즉시 실행 (중복 검사 + 선택적 카카오 위치 보강 + Undo 메타 반환)
 */
async function executeOutingWishAction(parsed, user) {
    if (!hasOutingAccess(user)) {
        return { success: false, blockedByPolicy: true, actionType: 'OUTING_WISH', message: '🔒 나들이 서비스 접근 권한이 없어 찜 등록을 할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const existing = await outingDbGet(
        `SELECT id, name, status FROM outing_places WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1`,
        [parsed.name]
    ).catch(() => null);

    if (existing) {
        return {
            success: true,
            alreadyExists: true,
            actionType: 'OUTING_WISH',
            message: `🗺️ **${existing.name}**은(는) 이미 우리 가족 나들이 목록에 저장되어 있어요!\n\n👉 [**나들이·맛집 바로가기**](/outing)`
        };
    }

    let lat = null;
    let lng = null;
    let address = '';
    let region = parsed.region || '';
    try {
        const kakao = await Promise.race([
            searchKakaoPlace(region ? `${region} ${parsed.name}` : parsed.name),
            new Promise((resolve) => setTimeout(() => resolve(null), 2500))
        ]);
        if (kakao) {
            lat = kakao.lat;
            lng = kakao.lng;
            address = kakao.address || '';
            if (!region && kakao.region) region = kakao.region;
        }
    } catch (_) {}

    const ins = await outingDbRun(
        `INSERT INTO outing_places
         (name, category, status, region, address, lat, lng, indoor_outdoor, tags_json, source_url, ai_summary, memo, estimated_cost, ai_enriched, created_by)
         VALUES (?, ?, 'wishlist', ?, ?, ?, ?, 'both', '[]', '', '', 'AI 비서로 찜 등록', 0, 0, ?)`,
        [parsed.name, parsed.category, region, address, lat, lng, userId]
    );

    try { invalidateSummaryCache(); } catch (_) {}
    return {
        success: true,
        actionType: 'OUTING_WISH',
        id: ins.lastID,
        undoMeta: {
            actionType: 'OUTING_WISH',
            id: ins.lastID,
            label: `나들이 찜 '${parsed.name}'`
        },
        message: `🗺️ **${parsed.name}**을(를) 나들이 찜 목록에 바로 담아뒀어요!\n\n- **분류**: ${parsed.category}${region ? `\n- **지역**: ${region}` : ''}${address ? `\n- **주소**: ${address}` : ''}\n\n👉 [**나들이·맛집 바로가기**](/outing)`
    };
}

/**
 * 📋 2-1. 위키 할일(Todo) 파서 (실행 전 확인 1단계)
 */
function parseWikiTodoAction(prompt) {
    const text = String(prompt || '').trim();
    if (!text || isCapabilityQuestion(text)) return null;
    if (/메모(?:장)?에/.test(text) && !/위키|투두|todo|루틴/i.test(text)) return null;
    if (/(알려\s*(줘|주세요)|보여\s*(줘|주세요)|뭐\s*있|조회|검색|목록|완료\s*됐|했어\?|있나요)/i.test(text)) return null;

    const hasWikiTodoTarget = /(?:위키|가족)\s*(?:할\s*일|투두|todo|루틴)|(?:할\s*일|투두|todo)\s*(?:목록)?\s*(?:에|으로)/i.test(text);
    const hasAddVerb = /(?:추가|등록|넣어|저장|작성|적어)\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|해|줘|줄래|부탁)?[.!]?$/i.test(text);
    if (!hasWikiTodoTarget || !hasAddVerb) return null;

    let assignee = '전체';
    if (/(?:엄마|아내)/.test(text)) assignee = '엄마';
    else if (/(?:아빠|남편)/.test(text)) assignee = '아빠';
    else if (/(?:아이|첫째|둘째)/.test(text)) assignee = '아이';

    const isRoutine = /(?:매주|매일|루틴|반복)/.test(text) ? 1 : 0;

    const content = text
        .replace(/(?:위키|가족)?\s*(?:할\s*일|투두|todo|루틴)\s*(?:목록)?\s*(?:에|으로)?/gi, ' ')
        .replace(/(?:추가|등록|넣어|저장|작성|적어)\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|해|줘|줄래|부탁)?[.!]?$/gi, ' ')
        .replace(/\s+(?:을|를)\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);

    if (!content || content.length < 2) return null;
    return { content, assignee, isRoutine, routineDays: isRoutine ? '0,1,2,3,4,5,6' : '' };
}

/**
 * ⏳ 2-2. 위키 D-Day 파서 (실행 전 확인 1단계)
 */
function parseWikiDdayAction(prompt, parseKoreanDateTimeFn) {
    const text = String(prompt || '').trim();
    if (!text || isCapabilityQuestion(text)) return null;
    if (!/(디데이|d-?day)/i.test(text)) return null;
    if (/(몇\s*일\s*남|얼마나\s*남|알려\s*(줘|주세요)|보여\s*(줘|주세요)|뭐\s*있|조회|목록|언제)/i.test(text)) return null;
    if (!/(?:등록|추가|넣어|저장|설정|작성)\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|해|줘|줄래|부탁)?/i.test(text)) return null;

    const dt = typeof parseKoreanDateTimeFn === 'function' ? parseKoreanDateTimeFn(text) : { dateFound: false };
    if (!dt || !dt.dateFound || !dt.dateStr) {
        return { missingDate: true };
    }

    let category = '생활';
    if (/(병원|검진|건강|예방접종|치과|약)/.test(text)) category = '건강';
    else if (/(차량|자동차|엔진오일|타이어|검사|세차)/.test(text)) category = '차량';
    else if (/(생일|기념일|결혼|명절|제사)/.test(text)) category = '기념일';
    else if (/(가족|여행|어린이집|유치원|학교)/.test(text)) category = '가족';

    let cycleDays = 0;
    const cycleMatch = text.match(/(\d{1,3})\s*일\s*마다/);
    if (cycleMatch) cycleDays = Math.min(3650, Math.max(0, parseInt(cycleMatch[1], 10) || 0));
    else if (/매년/.test(text)) cycleDays = 365;
    else if (/매월|매달/.test(text)) cycleDays = 30;

    const title = text
        .replace(/(\d{4})\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일/g, ' ')
        .replace(/\d{1,2}\s*월\s*\d{1,2}\s*일/g, ' ')
        .replace(/\d{4}-\d{1,2}-\d{1,2}/g, ' ')
        .replace(/(?:오늘|내일|모레|글피|\d+\s*일\s*(?:뒤|후)|(?:이번\s*주|다음\s*주)?\s*[월화수목금토일]요일)/g, ' ')
        .replace(/(?:위키|가족)?\s*(?:디데이|d-?day)\s*(?:에|로|으로)?/gi, ' ')
        .replace(/(?:등록|추가|넣어|저장|설정|작성)\s*(?:해\s*줘|해\s*주세요|해줘|해주세요|해|줘|줄래|부탁)?[.!]?$/gi, ' ')
        .replace(/(?:에|로|으로)\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);

    if (!title || title.length < 2) return null;
    return { title, targetDate: dt.dateStr, category, cycleDays, memo: 'AI 비서로 등록' };
}

function prepareWikiTodoPending(parsed, user) {
    if (!hasWikiAccess(user)) {
        return { success: false, blockedByPolicy: true, actionType: 'WIKI_TODO', message: '🔒 가족 위키 접근 권한이 없어 할 일을 등록할 수 없어요.' };
    }
    const summaryLines = [
        `할 일: ${parsed.content}`,
        `담당: ${parsed.assignee}`,
        `유형: ${parsed.isRoutine ? '반복 루틴' : '일반 할 일'}`
    ];
    const pendingAction = createPendingAction({
        userId: user.username,
        actionType: 'WIKI_TODO',
        title: '위키 할 일 등록 확인',
        summaryLines,
        confirmLabel: '등록 확인',
        cancelLabel: '취소',
        payload: parsed
    });
    return {
        success: true,
        requiresConfirmation: true,
        actionType: 'WIKI_TODO',
        pendingAction,
        message: `📋 아래 내용을 **가족 위키 할 일**에 추가할까요? 확인 버튼을 누르면 등록됩니다.`
    };
}

function prepareWikiDdayPending(parsed, user) {
    if (!hasWikiAccess(user)) {
        return { success: false, blockedByPolicy: true, actionType: 'WIKI_DDAY', message: '🔒 가족 위키 접근 권한이 없어 D-Day를 등록할 수 없어요.' };
    }
    if (parsed.missingDate) {
        return {
            success: false,
            actionType: 'WIKI_DDAY',
            message: 'D-Day로 등록할 **날짜**가 보이지 않아요. 예: **"정수기 필터 교체 D-Day 1월 15일로 등록해줘"**처럼 날짜를 함께 말씀해 주세요!'
        };
    }
    const summaryLines = [
        `제목: ${parsed.title}`,
        `날짜: ${parsed.targetDate}`,
        `분류: ${parsed.category}${parsed.cycleDays > 0 ? ` (${parsed.cycleDays}일 반복)` : ''}`
    ];
    const pendingAction = createPendingAction({
        userId: user.username,
        actionType: 'WIKI_DDAY',
        title: '위키 D-Day 등록 확인',
        summaryLines,
        confirmLabel: '등록 확인',
        cancelLabel: '취소',
        payload: parsed
    });
    return {
        success: true,
        requiresConfirmation: true,
        actionType: 'WIKI_DDAY',
        pendingAction,
        message: `⏳ 아래 내용을 **가족 위키 D-Day**에 등록할까요? 확인 버튼을 누르면 등록됩니다.`
    };
}

/**
 * 💊 3. 약 복용 체크 1단계 확인 준비
 */
async function prepareMedicationCheckPending(prompt, user) {
    if (!hasBloodAccess(user)) {
        return { success: false, blockedByPolicy: true, actionType: 'MEDICATION_CHECK', message: '🔒 건강 관리 서비스 접근 권한이 없어 약 복용을 기록할 수 없어요.' };
    }
    const candidate = await prepareMedicationCheckCandidate(prompt, user);
    if (!candidate.ok) {
        return { success: false, actionType: 'MEDICATION_CHECK', message: candidate.message };
    }
    if (candidate.alreadyTaken) {
        return {
            success: true,
            actionType: 'MEDICATION_CHECK',
            message: `✅ **${candidate.medName}** (${candidate.slotTime}) 복용은 오늘 이미 완료로 기록되어 있어요!`
        };
    }

    const targetTag = candidate.targetLabel && candidate.targetLabel !== '본인' ? `[${candidate.targetLabel}] ` : '';
    const summaryLines = [
        `대상 약: ${targetTag}${candidate.medName}`,
        `날짜·시각: ${candidate.dateStr} ${candidate.slotTime}`,
        ...(candidate.remainCount !== null && candidate.remainCount !== undefined ? [`현재 남은 횟수: ${candidate.remainCount}회 → 완료 시 ${Math.max(0, Number(candidate.remainCount) - 1)}회`] : [])
    ];
    const pendingAction = createPendingAction({
        userId: user.username,
        actionType: 'MEDICATION_CHECK',
        title: '약 복용 완료 확인',
        summaryLines,
        confirmLabel: '약 먹었어요 ✅',
        cancelLabel: '취소',
        payload: {
            medicationId: candidate.medicationId,
            medName: candidate.medName,
            targetLabel: candidate.targetLabel,
            slotTime: candidate.slotTime,
            dateStr: candidate.dateStr
        }
    });
    return {
        success: true,
        requiresConfirmation: true,
        actionType: 'MEDICATION_CHECK',
        pendingAction,
        message: `💊 **${targetTag}${candidate.medName}** 복용을 완료로 기록할까요? 아래 버튼을 눌러 확인해 주세요.`
    };
}

/**
 * ✅ 확인/취소 버튼 실행기 (POST /api/ai/action/confirm 및 텔레그램 콜백 공용)
 */
async function executeConfirmedAction({ user, confirmToken, decision = 'confirm' }) {
    const consumed = consumePendingAction({ user, confirmToken });
    if (!consumed.ok) {
        return { success: false, statusCode: consumed.statusCode, message: consumed.message };
    }

    const { entry } = consumed;
    if (decision === 'cancel') {
        return {
            success: true,
            cancelled: true,
            actionType: entry.actionType,
            message: '요청하신 작업을 취소했어요.'
        };
    }

    const cfg = getAiConfig();
    const userId = user.username;
    const wikiHeaders = {
        'X-User-Role': isAdminUser(user) ? 'admin' : 'family',
        'X-User-Name': encodeURIComponent(user.nickname || user.username || '가족')
    };

    if (entry.actionType === 'WIKI_TODO') {
        if (cfg.actionWikiEnabled === false) {
            return { success: false, statusCode: 403, actionType: 'WIKI_TODO', message: '⚙️ 관리자 설정에서 위키 등록 기능이 꺼져 있어요.' };
        }
        if (!hasWikiAccess(user)) {
            return { success: false, statusCode: 403, actionType: 'WIKI_TODO', message: '🔒 가족 위키 접근 권한이 없어요.' };
        }
        const res = await requestInternalJson({
            baseUrl: getInternalServiceUrls().wiki,
            path: '/api/wiki/todo/add',
            method: 'POST',
            headers: wikiHeaders,
            timeoutMs: 4000,
            body: {
                content: entry.payload.content,
                assignee: entry.payload.assignee || '전체',
                is_routine: entry.payload.isRoutine ? 1 : 0,
                routine_days: entry.payload.routineDays || ''
            }
        });
        if (!res.ok || !res.data || !res.data.success) {
            return { success: false, statusCode: 502, actionType: 'WIKI_TODO', message: '가족 위키에 할 일을 등록하지 못했어요. 잠시 후 다시 시도해 주세요.' };
        }
        invalidateWikiCalendarCache();
        try { invalidateSummaryCache(); } catch (_) {}
        const undoToken = res.data.id ? recordUndoableAction(userId, { actionType: 'WIKI_TODO', id: res.data.id, label: `위키 할 일 '${entry.payload.content}'` }) : null;
        return {
            success: true,
            actionType: 'WIKI_TODO',
            undoToken,
            message: `📋 **가족 위키 할 일**에 등록했어요!\n- 내용: **${entry.payload.content}** (${entry.payload.assignee || '전체'})\n👉 [가족 위키 바로가기](/wiki)`
        };
    }

    if (entry.actionType === 'WIKI_DDAY') {
        if (cfg.actionWikiEnabled === false) {
            return { success: false, statusCode: 403, actionType: 'WIKI_DDAY', message: '⚙️ 관리자 설정에서 위키 등록 기능이 꺼져 있어요.' };
        }
        if (!hasWikiAccess(user)) {
            return { success: false, statusCode: 403, actionType: 'WIKI_DDAY', message: '🔒 가족 위키 접근 권한이 없어요.' };
        }
        const res = await requestInternalJson({
            baseUrl: getInternalServiceUrls().wiki,
            path: '/api/wiki/dday/add',
            method: 'POST',
            headers: wikiHeaders,
            timeoutMs: 4000,
            body: {
                title: entry.payload.title,
                target_date: entry.payload.targetDate,
                category: entry.payload.category || '생활',
                cycle_days: Number(entry.payload.cycleDays || 0),
                memo: entry.payload.memo || 'AI 비서로 등록'
            }
        });
        if (!res.ok || !res.data || !res.data.success) {
            return { success: false, statusCode: 502, actionType: 'WIKI_DDAY', message: '가족 위키에 D-Day를 등록하지 못했어요. 잠시 후 다시 시도해 주세요.' };
        }
        invalidateWikiCalendarCache();
        try { invalidateSummaryCache(); } catch (_) {}
        const undoToken = res.data.id ? recordUndoableAction(userId, { actionType: 'WIKI_DDAY', id: res.data.id, label: `위키 D-Day '${entry.payload.title}'` }) : null;
        return {
            success: true,
            actionType: 'WIKI_DDAY',
            undoToken,
            message: `⏳ **가족 위키 D-Day**에 등록했어요!\n- 제목: **${entry.payload.title}**\n- 날짜: ${entry.payload.targetDate}\n👉 [가족 위키 바로가기](/wiki)`
        };
    }

    if (entry.actionType === 'MEDICATION_CHECK') {
        if (cfg.actionHealthEnabled === false) {
            return { success: false, statusCode: 403, actionType: 'MEDICATION_CHECK', message: '⚙️ 관리자 설정에서 건강 기록 기능이 꺼져 있어요.' };
        }
        const medRes = await executeConfirmedMedicationCheck(entry.payload, user);
        const undoToken = medRes.success && medRes.undoMeta ? recordUndoableAction(userId, medRes.undoMeta) : null;
        return { ...medRes, undoToken, statusCode: medRes.success ? 200 : 400 };
    }

    return { success: false, statusCode: 400, message: '지원하지 않는 확인 요청입니다.' };
}

module.exports = {
    hasOutingAccess,
    parseOutingWishAction,
    executeOutingWishAction,
    parseWikiTodoAction,
    parseWikiDdayAction,
    prepareWikiTodoPending,
    prepareWikiDdayPending,
    prepareMedicationCheckPending,
    executeConfirmedAction
};
