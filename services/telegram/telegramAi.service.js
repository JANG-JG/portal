/**
 * ==============================================================================
 * 텔레그램 알림 비서 자연어 AI 대화 & 의도 실행 서비스 (telegramAi.service.js)
 * ------------------------------------------------------------------------------
 * - '/' 없는 일반 한국어 문장을 화이트리스트 + RBAC 권한 검증 후 처리
 * - 단순 실행("약 먹었어", "장보기 보여줘")은 즉시 처리, 복합 질문은 aiOrchestrator 연결
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 & XSS/HTML 안전 포맷팅
 * ==============================================================================
 */

const { runChatCompletion } = require('../ai/aiOrchestrator.service');
const { getSystemConfig } = require('../study/studyDb.service');
const { db } = require('../db');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { ADMIN_USERS } = require('../../config/constants');
const { logTelegramCommand } = require('./telegramAuth.service');
const {
    sendTelegramReply,
    editTelegramMessage,
    sendTelegramChatAction
} = require('./telegramTransport.service');
const {
    getBloodStatusPayload,
    recordQuickMedicationFromTelegram
} = require('./telegramBlood.service');
const {
    buildInteractiveShoppingReply,
    buildInteractiveTodoReply
} = require('./telegramWiki.service');

function resolveTelegramPortalUser(authUser) {
    const username = authUser?.portalUsername || 'upt0731';
    const fallback = {
        username,
        role: authUser?.role || 'family',
        allowed_services: null,
        nickname: authUser?.label || username,
        weather_city: 'Seoul'
    };
    return new Promise((resolve) => {
        db.get(
            'SELECT username, role, allowed_services, nickname, weather_city FROM users WHERE username = ? LIMIT 1',
            [username],
            (err, row) => {
                if (err || !row) return resolve(fallback);
                const role = (row.role === 'admin' || ADMIN_USERS.has(row.username)) ? 'admin' : (row.role || fallback.role);
                resolve({
                    username: row.username,
                    role,
                    allowed_services: row.allowed_services,
                    nickname: row.nickname || fallback.nickname,
                    weather_city: row.weather_city || 'Seoul'
                });
            }
        );
    });
}

const HISTORY_TTL_MS = 30 * 60 * 1000;
const conversationHistoryMap = new Map();

function getHistory(senderId) {
    const entry = conversationHistoryMap.get(senderId);
    if (!entry) return [];
    if (Date.now() - entry.updatedAt > HISTORY_TTL_MS) {
        conversationHistoryMap.delete(senderId);
        return [];
    }
    return entry.turns;
}

function pushHistory(senderId, userPrompt, assistantAnswer) {
    const prev = getHistory(senderId);
    const next = prev.concat([
        { role: 'user', content: String(userPrompt || '').slice(0, 400) },
        { role: 'assistant', content: String(assistantAnswer || '').slice(0, 600) }
    ]).slice(-6);
    conversationHistoryMap.set(senderId, { updatedAt: Date.now(), turns: next });
    if (conversationHistoryMap.size > 100) {
        const oldestKey = conversationHistoryMap.keys().next().value;
        conversationHistoryMap.delete(oldestKey);
    }
}

function formatMarkdownToTelegramHtml(rawText) {
    let escaped = String(rawText || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    escaped = escaped.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    escaped = escaped.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');
    escaped = escaped.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_, label, url) => {
        const fullUrl = url.startsWith('/') ? `${baseUrl}${url}` : url;
        return `<a href="${fullUrl}">${label}</a>`;
    });
    return escaped.trim();
}

function appendTelegramSourcesHtml(html, sources = []) {
    if (!Array.isArray(sources) || sources.length === 0) return html;
    if (/<a\s+href=/i.test(html)) return html;
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const lines = [];
    for (const src of sources.slice(0, 3)) {
        const rawUrl = String(src?.url || '').trim();
        if (!rawUrl || (!rawUrl.startsWith('https://') && !rawUrl.startsWith('http://') && !(rawUrl.startsWith('/') && !rawUrl.startsWith('//')))) continue;
        const fullUrl = rawUrl.startsWith('/') ? `${baseUrl}${rawUrl}` : rawUrl;
        const label = esc(src.source || '참고');
        const title = esc((src.title || rawUrl).slice(0, 50));
        lines.push(`• [${label}] <a href="${esc(fullUrl)}">${title}</a>`);
    }
    if (lines.length === 0) return html;
    return `${html}\n\n📎 <b>참고 출처</b>\n${lines.join('\n')}`;
}

async function isTelegramAiEnabled() {
    try {
        const val = await getSystemConfig('telegram_ai_enabled', '1');
        return val !== '0';
    } catch (_) {
        return true;
    }
}

async function tryFastShortcutIntent(text, portalUser, senderId = '') {
    const normalized = text.replace(/\s+/g, ' ').trim();
    const isAdminUser = portalUser?.role === 'admin';
    const hasBlood = isAdminUser || isServiceAllowed(portalUser, 'blood');

    if (/^(?:오늘\s*)?(?:혈압)?약\s*(?:먹었어|먹었다|먹음|먹었어요|챙겼어|복용\s*완료)[.!]?$/.test(normalized)) {
        if (!hasBlood) {
            return { handled: true, text: '🔒 건강 관리 서비스 접근 권한이 허용되어 있지 않아요.' };
        }
        if (isAdminUser) {
            const res = await recordQuickMedicationFromTelegram();
            return { handled: true, text: res.messageHtml, replyMarkup: res.replyMarkup };
        }
        return { handled: false };
    }

    if (/^(?:오늘\s*)?(?:혈압|복약|약\s*복용)\s*(?:어때|알려줘|현황|상태|체크)[?？!]?$/.test(normalized)) {
        if (!hasBlood) {
            return { handled: true, text: '🔒 건강 관리 서비스 접근 권한이 허용되어 있지 않아요.' };
        }
        if (isAdminUser) {
            const card = await getBloodStatusPayload();
            return { handled: true, text: card.text, replyMarkup: card.replyMarkup };
        }
        return { handled: false };
    }

    if (/^(?:장보기\s*(?:목록|리스트|보여줘|뭐야|알려줘)|뭐\s*사야\s*돼)[?？!]?$/.test(normalized)) {
        const res = await buildInteractiveShoppingReply();
        return { handled: true, text: res.text, replyMarkup: res.replyMarkup };
    }

    if (/^(?:오늘\s*)?(?:할일|루틴)\s*(?:목록|리스트|보여줘|뭐야|알려줘)[?？!]?$/.test(normalized)) {
        const res = await buildInteractiveTodoReply();
        return { handled: true, text: res.text, replyMarkup: res.replyMarkup };
    }

    // 🔗 명령어 없는 Bare URL 스마트 라우터 (1순위 추천 + 나들이/클립/메모/AI 3줄 요약)
    const { tryHandleBareUrlSmartRouter } = require('./telegramUrlRouter.service');
    const urlRoute = await tryHandleBareUrlSmartRouter(normalized, portalUser, senderId);
    if (urlRoute.handled) {
        return urlRoute;
    }

    // 🗺️ 네이버·카카오맵 링크 감지 시 나들이·맛집 위시리스트 자동 저장 (스마트 라우터 OFF 폴백)
    const { tryAutoDetectOutingUrl, handleWeekendRecommendCommand } = require('./telegramOuting.service');
    const urlDrop = await tryAutoDetectOutingUrl(normalized, portalUser);
    if (urlDrop.handled) {
        return urlDrop;
    }

    // 📌 일반 웹 링크 또는 '스크랩해줘 ...' 감지 시 내 스크랩함 자동 저장 + E2B 요약
    const { tryAutoDetectClipMessage } = require('./telegramClip.service');
    const clipDrop = await tryAutoDetectClipMessage(normalized, portalUser);
    if (clipDrop.handled) {
        return clipDrop;
    }

    // 🌤️ 주말 나들이·맛집 추천 빠른 응답
    if (/^(?:이번\s*)?주말\s*(?:나들이|맛집|어디\s*갈까|추천|어디가)[?？!]?$/.test(normalized)) {
        const recText = await handleWeekendRecommendCommand({ portalUsername: portalUser?.username || 'upt0731' });
        return { handled: true, text: recText };
    }

    return { handled: false };
}

async function handleNaturalTelegramMessage({ token, chatId, senderId, text, authUser }) {
    const clean = String(text || '').trim();
    if (!clean) return;

    const userCtx = await resolveTelegramPortalUser(authUser);
    const fast = await tryFastShortcutIntent(clean, userCtx, senderId);
    if (fast.handled) {
        await sendTelegramReply(token, chatId, fast.text, fast.replyMarkup ? { replyMarkup: fast.replyMarkup } : {});
        await logTelegramCommand({ senderId, command: 'natural_quick', status: 'ok', detail: clean.slice(0, 60) });
        return;
    }

    if (!(await isTelegramAiEnabled())) {
        await sendTelegramReply(
            token,
            chatId,
            '🤖 현재 일반 대화 AI 비서가 잠시 꺼져 있어요.\n<code>/도움말</code>을 입력하시면 빠른 명령어를 바로 쓰실 수 있어요!'
        );
        await logTelegramCommand({ senderId, command: 'ai_disabled', status: 'ok', detail: clean.slice(0, 40) });
        return;
    }

    await sendTelegramChatAction(token, chatId, 'typing');
    const placeholder = await sendTelegramReply(token, chatId, '🤔 <b>잠시만요, 확인하고 있어요...</b>');
    const typingInterval = setInterval(() => {
        sendTelegramChatAction(token, chatId, 'typing').catch(() => {});
    }, 4500);
    let noticeUpdated = false;
    let finished = false;
    const slowNoticeTimer = setTimeout(() => {
        if (!finished && !noticeUpdated && placeholder && placeholder.message_id) {
            noticeUpdated = true;
            editTelegramMessage(
                token,
                chatId,
                placeholder.message_id,
                '⏳ <b>AI가 포털 데이터를 읽고 답변을 정리하고 있어요...</b>\n(처음 답할 때는 30초~1분 이상 걸릴 수 있어요 😊)'
            ).catch(() => {});
        }
    }, 18000);

    try {
        const result = await runChatCompletion({
            prompt: clean,
            history: getHistory(senderId),
            user: userCtx,
            preference: 'auto',
            requestType: 'telegram_chat',
            onStatus: async (evt) => {
                if (!finished && evt?.type === 'model_loading' && !noticeUpdated && placeholder?.message_id) {
                    noticeUpdated = true;
                    await editTelegramMessage(
                        token,
                        chatId,
                        placeholder.message_id,
                        '⏳ <b>AI 대화 모델을 메모리에 새로 불러오는 중이에요...</b>\n(모델 준비에 약 30~60초 정도 걸릴 수 있어요 😊)'
                    ).catch(() => {});
                }
            }
        });

        finished = true;
        clearTimeout(slowNoticeTimer);
        clearInterval(typingInterval);

        const baseHtml = formatMarkdownToTelegramHtml(result.answer || '답변을 준비하지 못했어요.');
        const formattedHtml = result.blocked ? baseHtml : appendTelegramSourcesHtml(baseHtml, result.sources);
        if (!result.blocked && !result.fallback && result.ok) {
            pushHistory(senderId, clean, result.answer);
        }

        let replyOpts = {};
        if (result.pendingAction && result.pendingAction.confirmToken && !result.blocked) {
            replyOpts = {
                replyMarkup: {
                    inline_keyboard: [[
                        { text: `✅ ${result.pendingAction.confirmLabel || '확인'}`, callback_data: `cb:ai:confirm:${result.pendingAction.confirmToken}` },
                        { text: '취소', callback_data: `cb:ai:cancel:${result.pendingAction.confirmToken}` }
                    ]]
                }
            };
        } else if (result.undoToken && !result.blocked) {
            replyOpts = { replyMarkup: { inline_keyboard: [[{ text: '↩️ 방금 등록 취소', callback_data: `cb:ai:undo:${result.undoToken}` }]] } };
        }

        if (placeholder && placeholder.message_id && formattedHtml.length <= 3800) {
            const edited = await editTelegramMessage(token, chatId, placeholder.message_id, formattedHtml, replyOpts);
            if (!edited) {
                await sendTelegramReply(token, chatId, formattedHtml, replyOpts);
            }
        } else {
            await sendTelegramReply(token, chatId, formattedHtml, replyOpts);
        }

        await logTelegramCommand({
            senderId,
            command: 'ai_chat',
            status: result.ok ? (result.fallback ? 'fallback' : 'ok') : 'error',
            detail: `${result.model || 'ai'}:${clean.slice(0, 45)}`
        });
    } catch (err) {
        clearTimeout(slowNoticeTimer);
        clearInterval(typingInterval);
        console.error('⚠️ [Telegram AI] 자연어 처리 오류:', err.message);
        await logTelegramCommand({ senderId, command: 'ai_chat', status: 'error', detail: err.message });
        const errMsg = '⚠️ 답변을 만드는 중 일시적인 문제가 생겼어요. 잠시 후 다시 말씀해 주세요!';
        if (placeholder && placeholder.message_id) {
            await editTelegramMessage(token, chatId, placeholder.message_id, errMsg);
        } else {
            await sendTelegramReply(token, chatId, errMsg);
        }
    }
}

module.exports = {
    resolveTelegramPortalUser,
    isTelegramAiEnabled,
    handleNaturalTelegramMessage
};
