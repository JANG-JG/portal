/**
 * ==============================================================================
 * 텔레그램 사진 AI 판독 및 일정·메모 원클릭 등록 서비스 (telegramVision.service.js)
 * ------------------------------------------------------------------------------
 * - 가정통신문·병원 예약증·안내문 사진을 로컬 Gemma3 4B로 판독 (외부 전송 없음)
 * - 4GB VRAM 보호 규격: num_ctx 4096, keep_alive 5m, 텔레그램 적정 해상도(<=1280px)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 소유자 검증·디스크 미저장
 * ==============================================================================
 */

const crypto = require('crypto');
const {
    downloadTelegramFileBuffer,
    sendTelegramReply,
    editTelegramMessage,
    answerCallbackQuery,
    sendTelegramChatAction
} = require('./telegramTransport.service');
const { logTelegramCommand } = require('./telegramAuth.service');
const { resolveTelegramPortalUser, isTelegramAiEnabled } = require('./telegramAi.service');
const { addFamilyTodo } = require('./telegramWiki.service');
const { executeAction } = require('../aiActionAgent.service');
const { getNotifyTimingDisplay } = require('../calendarTimingParser.util');
const { getAiConfig } = require('../aiConfig.service');
const { OLLAMA_HOST, ensureModelSlot, restoreResidentModel } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { getTelegramInboxConfig } = require('./telegramInboxConfig.service');
const {
    isInboxDocType,
    sanitizeInboxExtraFields,
    buildInboxCardHtml,
    buildInboxReplyMarkup,
    handleInboxVisionCallback
} = require('./telegramVisionInbox.service');

const VISION_MODEL = (process.env.OLLAMA_VISION_MODEL || '').trim() || 'qwen3-vl:2b-instruct';
const VISION_NUM_CTX = 3072;
const VISION_KEEP_ALIVE = '30s';
const VISION_TIMEOUT_MS = 85000;
const DRAFT_TTL_MS = 15 * 60 * 1000;
const MAX_DRAFTS = 60;

const visionDraftStore = new Map();

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getKstTodayStr() {
    const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return now.toISOString().slice(0, 10);
}

function pruneExpiredDrafts() {
    const now = Date.now();
    for (const [k, v] of visionDraftStore.entries()) {
        if (!v || now - v.createdAt > DRAFT_TTL_MS) {
            visionDraftStore.delete(k);
        }
    }
    while (visionDraftStore.size > MAX_DRAFTS) {
        const oldestKey = visionDraftStore.keys().next().value;
        if (!oldestKey) break;
        visionDraftStore.delete(oldestKey);
    }
}

function pickOptimalTelegramPhoto(photos) {
    if (!Array.isArray(photos) || photos.length === 0) return null;
    const sorted = [...photos].sort((a, b) => (Number(a.width) || 0) - (Number(b.width) || 0));
    // 4GB VRAM 및 인코딩 속도 최적화: 800~1280px 범위 중 가장 큰 사진 선택
    const preferred = sorted.filter((p) => (Number(p.width) || 0) <= 1280);
    return preferred.length > 0 ? preferred[preferred.length - 1] : sorted[sorted.length - 1];
}

function pickHighResTelegramPhoto(photos) {
    if (!Array.isArray(photos) || photos.length === 0) return null;
    const sorted = [...photos].sort((a, b) => (Number(a.file_size || a.width) || 0) - (Number(b.file_size || b.width) || 0));
    const underLimit = sorted.filter((p) => !p.file_size || Number(p.file_size) <= 9 * 1024 * 1024);
    return underLimit.length > 0 ? underLimit[underLimit.length - 1] : sorted[0];
}

function sanitizeDateStr(val) {
    const s = String(val || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function sanitizeTimeStr(val) {
    const s = String(val || '').trim();
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseVisionJson(rawText) {
    let text = String(rawText || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
    if (text.startsWith('```')) {
        text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    const startIdx = text.indexOf('{');
    const endIdx = text.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
        text = text.slice(startIdx, endIdx + 1);
    }
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed.items)
        ? parsed.items.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
        : [];

    const allowedTypes = ['notice', 'appointment', 'receipt', 'memo', 'prescription', 'bp_monitor', 'family_photo', 'other'];
    const { prescription, bp } = sanitizeInboxExtraFields(parsed);

    return {
        docType: allowedTypes.includes(parsed.docType) ? parsed.docType : 'other',
        title: String(parsed.title || '').trim().slice(0, 40) || '사진 안내문 정리',
        summary: String(parsed.summary || '').trim().slice(0, 260),
        eventDate: sanitizeDateStr(parsed.eventDate),
        eventTime: sanitizeTimeStr(parsed.eventTime),
        location: String(parsed.location || '').trim().slice(0, 60) || null,
        items,
        prescription,
        bp
    };
}

async function analyzePhotoWithGemma3(imageBuffer, caption = '') {
    const todayStr = getKstTodayStr();
    const userHint = caption ? `\n사용자 추가 메모: "${caption.slice(0, 120)}"` : '';
    const prompt = [
        `오늘 날짜는 ${todayStr}입니다.`,
        '첨부된 한국어 사진(처방전/약봉투, 혈압계 액정, 가족·아이 일상 사진, 가정통신문, 병원 예약증, 안내문, 영수증, 메모 등)을 정확히 분류하고 핵심 정보를 JSON으로만 추출하세요.',
        '사진에 없는 날짜·시간·수치는 절대 추측하지 말고 null로 두세요.',
        userHint,
        '',
        '반드시 아래 JSON 스키마만 출력하세요:',
        '{',
        '  "docType": "prescription | bp_monitor | family_photo | notice | appointment | receipt | memo | other",',
        '  "title": "짧고 명확한 한국어 제목 (최대 30자)",',
        '  "summary": "핵심 내용 2~3줄 한국어 요약",',
        '  "eventDate": "YYYY-MM-DD 또는 null",',
        '  "eventTime": "HH:MM (24시간제) 또는 null",',
        '  "location": "장소/병원명 또는 null",',
        '  "items": ["준비물 또는 주요 확인사항 최대 5개"],',
        '  "prescription": { "targetLabel": "본인/첫째 등 또는 null", "hospitalName": "병원·약국명 또는 null", "prescriptionDays": 숫자_또는_null, "drugs": [{ "name": "약명", "dosageNote": "복용법", "timesPerDay": 1~4 }] },',
        '  "bp": { "systolic": 수축기정수_또는_null, "diastolic": 이완기정수_또는_null, "pulse": 맥박정수_또는_null }',
        '}'
    ].join('\n');

    const slot = await ensureModelSlot(VISION_MODEL);
    if (slot && (slot.offline || slot.forcedFallback)) throw new Error('OLLAMA_OFFLINE');
    const reqBody = {
        model: VISION_MODEL,
        prompt,
        images: [imageBuffer.toString('base64')],
        format: 'json',
        stream: false,
        keep_alive: VISION_KEEP_ALIVE,
        options: { num_ctx: VISION_NUM_CTX, num_predict: 700, temperature: 0.1 }
    };
    if (/gemma4|qwen3/i.test(VISION_MODEL)) reqBody.think = false;
    try {
        const res = await fetch(new URL('/api/generate', OLLAMA_HOST), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(reqBody),
            signal: AbortSignal.timeout(VISION_TIMEOUT_MS)
        });
        if (!res.ok) throw new Error(`OLLAMA_VISION_HTTP_${res.status}`);
        const data = await res.json();
        const rawResponse = String(data?.response || '').trim();
        if (!rawResponse) throw new Error('OLLAMA_VISION_EMPTY');
        return parseVisionJson(rawResponse);
    } finally {
        void restoreResidentModel(VISION_MODEL).catch(() => {});
    }
}

function buildResultCardHtml(result) {
    if (isInboxDocType(result.docType)) return buildInboxCardHtml(result);
    const typeLabelMap = {
        notice: '📄 안내문·통신문',
        appointment: '🏥 예약·방문 안내',
        receipt: '🧾 영수증·고지서',
        memo: '📝 메모·기록',
        other: '🖼️ 사진 분석'
    };
    const badge = typeLabelMap[result.docType] || '🖼️ 사진 분석';
    const lines = [
        `${badge} <b>분석 완료</b>`,
        `• <b>제목</b>: ${escapeHtml(result.title)}`
    ];
    if (result.eventDate) {
        lines.push(`• <b>일시</b>: ${escapeHtml(result.eventDate)}${result.eventTime ? ` ${escapeHtml(result.eventTime)}` : ' (종일)'}`);
    }
    if (result.location) {
        lines.push(`• <b>장소</b>: ${escapeHtml(result.location)}`);
    }
    if (result.summary) {
        lines.push(`• <b>요약</b>: ${escapeHtml(result.summary)}`);
    }
    if (result.items.length > 0) {
        lines.push(`• <b>주요 항목</b>:\n${result.items.map((it) => `  - ${escapeHtml(it)}`).join('\n')}`);
    }
    lines.push('\n👇 아래 버튼으로 포털에 바로 저장할 수 있어요!');
    return lines.join('\n');
}

function buildResultReplyMarkup(draftToken, result, inboxCfg = {}) {
    if (isInboxDocType(result.docType)) return buildInboxReplyMarkup(draftToken, result, inboxCfg);
    const rows = [];
    if (result.eventDate) {
        rows.push([
            { text: '📅 가족 일정 등록', callback_data: `cb:vision:cal_fam:${draftToken}` },
            { text: '🔒 내 일정 등록', callback_data: `cb:vision:cal_priv:${draftToken}` }
        ]);
    }
    rows.push([
        { text: '📝 메모로 저장', callback_data: `cb:vision:memo:${draftToken}` },
        { text: '✅ 가족 할일 추가', callback_data: `cb:vision:todo:${draftToken}` }
    ]);
    if (inboxCfg.family_photo !== false) {
        rows.push([{ text: '📸 가족 사진첩에 올리기', callback_data: `cb:vision:album_save:${draftToken}` }]);
    }
    rows.push([{ text: '❌ 닫기', callback_data: `cb:vision:cancel:${draftToken}` }]);
    return { inline_keyboard: rows };
}

async function handleTelegramPhotoMessage({ token, chatId, senderId, photos, caption = '', authUser }) {
    const startedAt = Date.now();
    const userCtx = await resolveTelegramPortalUser(authUser);

    if (!(await isTelegramAiEnabled())) {
        await sendTelegramReply(
            token,
            chatId,
            '🤖 현재 텔레그램 AI 비서가 잠시 꺼져 있어 사진 분석을 진행할 수 없어요.'
        );
        await logTelegramCommand({ senderId, command: 'photo_vision', status: 'denied', detail: 'ai_disabled' });
        return;
    }

    const picked = pickOptimalTelegramPhoto(photos);
    if (!picked || !picked.file_id) return;

    await sendTelegramChatAction(token, chatId, 'typing');
    const placeholder = await sendTelegramReply(
        token,
        chatId,
        '🔍 <b>사진을 읽고 핵심 내용을 정리하고 있어요...</b>\n(로컬 AI가 안전하게 분석 중이며 약 20~40초 걸릴 수 있어요 😊)'
    );
    const typingInterval = setInterval(() => {
        sendTelegramChatAction(token, chatId, 'typing').catch(() => {});
    }, 4500);

    try {
        const imgBuf = await downloadTelegramFileBuffer(token, picked.file_id);
        const result = await analyzePhotoWithGemma3(imgBuf, caption);
        clearInterval(typingInterval);

        pruneExpiredDrafts();
        const highRes = pickHighResTelegramPhoto(photos);
        const draftToken = crypto.randomBytes(4).toString('hex');
        visionDraftStore.set(draftToken, {
            senderId: String(senderId),
            analysisFileId: picked.file_id,
            highResFileId: highRes ? highRes.file_id : picked.file_id,
            result,
            caption: String(caption || '').slice(0, 120),
            createdAt: Date.now()
        });

        const inboxCfg = await getTelegramInboxConfig();
        const html = buildResultCardHtml(result);
        const replyMarkup = buildResultReplyMarkup(draftToken, result, inboxCfg);

        if (placeholder && placeholder.message_id) {
            await editTelegramMessage(token, chatId, placeholder.message_id, html, { replyMarkup });
        } else {
            await sendTelegramReply(token, chatId, html, { replyMarkup });
        }

        const elapsed = Date.now() - startedAt;
        recordAiAuditLog({
            user: userCtx.user,
            requestType: 'telegram_vision',
            routedMode: 'vision',
            model: VISION_MODEL,
            toolsUsed: ['gemma3_vision', result.docType],
            prompt: caption || result.title,
            durationMs: elapsed,
            status: 'SUCCESS'
        });
        await logTelegramCommand({
            senderId,
            command: 'photo_vision',
            status: 'ok',
            detail: `${VISION_MODEL}:${result.docType}:${Math.round(elapsed / 1000)}s`
        });
    } catch (err) {
        clearInterval(typingInterval);
        const elapsed = Date.now() - startedAt;
        console.error('⚠️ [Telegram Vision] 사진 분석 오류:', err.message);
        recordAiAuditLog({
            user: userCtx.user,
            requestType: 'telegram_vision',
            routedMode: 'vision',
            model: VISION_MODEL,
            toolsUsed: ['gemma3_vision'],
            prompt: caption || 'photo_vision',
            durationMs: elapsed,
            status: 'ERROR'
        });
        await logTelegramCommand({
            senderId,
            command: 'photo_vision',
            status: 'error',
            detail: String(err.message || 'vision_error').slice(0, 80)
        });
        const failMsg = '⚠️ 사진 내용을 읽는 중 시간이 초과되었거나 오류가 발생했어요. 글씨가 잘 보이게 다시 찍어 보내 주세요!';
        if (placeholder && placeholder.message_id) {
            await editTelegramMessage(token, chatId, placeholder.message_id, failMsg);
        } else {
            await sendTelegramReply(token, chatId, failMsg);
        }
    }
}

async function handleVisionCallback(token, cbQuery, action, draftToken, authUser) {
    const senderId = String(cbQuery.from?.id || '');
    const chatId = String(cbQuery.message?.chat?.id || '');
    const msgId = cbQuery.message?.message_id;

    pruneExpiredDrafts();
    const draft = visionDraftStore.get(String(draftToken || ''));
    if (!draft) {
        await answerCallbackQuery(token, cbQuery.id, '⏰ 임시 분석 결과가 만료되었어요. 사진을 다시 보내 주세요.', true);
        return { status: 'ignored', detail: 'draft_expired' };
    }
    if (draft.senderId !== senderId) {
        await answerCallbackQuery(token, cbQuery.id, '🔒 사진을 보낸 본인만 저장할 수 있어요.', true);
        return { status: 'denied', detail: 'draft_owner_mismatch' };
    }

    if (action === 'cancel') {
        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '닫았어요.');
        if (chatId && msgId) {
            await editTelegramMessage(token, chatId, msgId, `🗑️ <b>사진 분석 결과를 닫았어요.</b>\n• ${escapeHtml(draft.result.title)}`);
        }
        return { status: 'ok', detail: 'vision_cancel' };
    }

    const userCtx = await resolveTelegramPortalUser(authUser);
    if (action === 'rx_save' || action === 'bp_save' || action === 'album_save') {
        const inboxRes = await handleInboxVisionCallback({
            token, cbQuery, action, draftToken, draft, userCtx, visionDraftStore
        });
        if (inboxRes) return inboxRes;
    }
    const cfg = getAiConfig() || {};
    const r = draft.result;
    const detailLines = [
        r.location ? `장소: ${r.location}` : '',
        r.summary || '',
        r.items.length > 0 ? `항목: ${r.items.join(', ')}` : ''
    ].filter(Boolean).join('\n');

    if (action === 'cal_fam' || action === 'cal_priv') {
        if (cfg.actionCalendarEnabled === false) {
            await answerCallbackQuery(token, cbQuery.id, '⚙️ 관리자 설정에서 캘린더 자동 등록이 꺼져 있어요.', true);
            return { status: 'denied', detail: 'calendar_disabled' };
        }
        if (!r.eventDate) {
            await answerCallbackQuery(token, cbQuery.id, '날짜 정보가 없어 일정으로 등록할 수 없어요.', true);
            return { status: 'ignored', detail: 'no_event_date' };
        }
        const isFamily = action === 'cal_fam' ? 1 : 0;
        const notifyTiming = r.eventTime ? '1h' : 'exact';
        const execRes = await executeAction({
            action: {
                type: 'CALENDAR',
                title: r.title,
                eventDate: r.eventDate,
                eventTime: r.eventTime || '',
                isAllDay: !r.eventTime,
                isFamily,
                category: isFamily ? '가족' : (r.docType === 'appointment' ? '중요' : '개인'),
                notifyTiming,
                memo: detailLines.slice(0, 400)
            },
            user: userCtx.user,
            userName: userCtx.userName
        });
        if (!execRes.success) {
            await answerCallbackQuery(token, cbQuery.id, '⚠️ 일정 등록에 실패했어요.', true);
            return { status: 'error', detail: 'cal_insert_failed' };
        }
        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '📅 캘린더에 등록했어요!');
        const doneHtml = [
            `📅 <b>사진 일정이 캘린더에 등록되었어요!</b>`,
            `• <b>제목</b>: ${escapeHtml(r.title)} (${isFamily ? '가족 공유 👨‍👩‍👧‍👦' : '내 개인 일정 🔒'})`,
            `• <b>일시</b>: ${escapeHtml(r.eventDate)}${r.eventTime ? ` ${escapeHtml(r.eventTime)}` : ' (종일)'}`,
            `• <b>알림</b>: ${escapeHtml(getNotifyTimingDisplay(notifyTiming))}`,
            r.location ? `• <b>장소</b>: ${escapeHtml(r.location)}` : ''
        ].filter(Boolean).join('\n');
        const replyMarkup = execRes.undoToken
            ? { inline_keyboard: [[{ text: '↩️ 방금 등록 취소', callback_data: `cb:ai:undo:${execRes.undoToken}` }]] }
            : undefined;
        if (chatId && msgId) {
            await editTelegramMessage(token, chatId, msgId, doneHtml, { replyMarkup });
        }
        return { status: 'ok', detail: `vision_cal:${r.eventDate}` };
    }

    if (action === 'memo') {
        if (cfg.actionMemoEnabled === false) {
            await answerCallbackQuery(token, cbQuery.id, '⚙️ 관리자 설정에서 메모 자동 저장이 꺼져 있어요.', true);
            return { status: 'denied', detail: 'memo_disabled' };
        }
        const memoContent = [
            r.eventDate ? `일시: ${r.eventDate}${r.eventTime ? ` ${r.eventTime}` : ''}` : '',
            detailLines
        ].filter(Boolean).join('\n') || r.title;
        const execRes = await executeAction({
            action: {
                type: 'MEMO',
                title: r.title,
                content: memoContent.slice(0, 900),
                category: 'general',
                color: '#fef08a'
            },
            user: userCtx.user,
            userName: userCtx.userName
        });
        if (!execRes.success) {
            await answerCallbackQuery(token, cbQuery.id, '⚠️ 메모 저장에 실패했어요.', true);
            return { status: 'error', detail: 'memo_insert_failed' };
        }
        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '📝 포털 메모장에 저장했어요!');
        const doneHtml = `📝 <b>사진 내용이 포털 메모장에 저장되었어요!</b>\n• <b>제목</b>: ${escapeHtml(r.title)}`;
        const replyMarkup = execRes.undoToken
            ? { inline_keyboard: [[{ text: '↩️ 방금 등록 취소', callback_data: `cb:ai:undo:${execRes.undoToken}` }]] }
            : undefined;
        if (chatId && msgId) {
            await editTelegramMessage(token, chatId, msgId, doneHtml, { replyMarkup });
        }
        return { status: 'ok', detail: 'vision_memo' };
    }

    if (action === 'todo') {
        const todoText = `${r.title}${r.eventDate ? ` (${r.eventDate})` : ''}`.slice(0, 80);
        await addFamilyTodo(todoText, { assignee: '전체' });
        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '✅ 가족 할일에 추가했어요!');
        if (chatId && msgId) {
            await editTelegramMessage(token, chatId, msgId, `✅ <b>가족 할일에 추가되었어요!</b>\n• ${escapeHtml(todoText)}`);
        }
        return { status: 'ok', detail: 'vision_todo' };
    }

    await answerCallbackQuery(token, cbQuery.id, '지원하지 않는 버튼이에요.');
    return { status: 'ignored', detail: action };
}

module.exports = {
    handleTelegramPhotoMessage,
    handleVisionCallback,
    parseVisionJson,
    buildResultReplyMarkup
};
