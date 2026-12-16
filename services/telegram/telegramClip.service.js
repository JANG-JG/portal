/**
 * 📌 텔레그램 지식 인박스(내 스크랩함) 자동 수집 서비스 (telegramClip.service.js)
 * - 텔레그램 단독 URL 또는 '/스크랩 <URL 또는 텍스트>' 입력 시 내 스크랩함 저장 + E2B 자동 3줄 요약·태그
 * - 사용자별 portalUsername(user_id) 엄격 격리 + 삭제 인라인 버튼 지원
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 & HTML 이스케이프
 */

const { scrapeAndSaveUserClip } = require('../search/webBotScheduler.service');
const { removeUserClip } = require('../search/webBotStore.service');
const { enrichClipWithE2B, saveQuickNoteClip } = require('../knowledge/clipAiEnricher.service');

const URL_EXTRACT_REGEX = /(https?:\/\/[^\s<>"{}|\\^`\[\]]+)/i;
const MAP_HOST_REGEX = /(naver\.me|map\.naver\.com|place\.map\.kakao\.com|kko\.to|kko\.kakao\.com|map\.kakao\.com)/i;

function escapeTgHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function buildClipReplyPayload(clip) {
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');
    const tags = Array.isArray(clip.ai_tags) && clip.ai_tags.length
        ? clip.ai_tags.map((t) => `#${escapeTgHtml(t)}`).join(' ')
        : '';
    const cat = escapeTgHtml(clip.ai_category || '기타');
    const title = escapeTgHtml(clip.title || '제목 없음');
    const summary = escapeTgHtml(clip.ai_summary || clip.snippet || '요약을 생성하지 못했습니다.');
    const isNote = clip.source_type === 'note';

    const lines = [
        isNote ? `📝 <b>내 스크랩함에 메모를 보관했어요!</b>` : `📌 <b>내 스크랩함에 보관·요약했어요!</b>`,
        `• <b>제목</b>: ${title}`,
        `• <b>분류</b>: ${cat}`
    ];
    if (tags) lines.push(`• <b>태그</b>: ${tags}`);
    lines.push('', `💡 <b>AI 핵심 요약</b>\n${summary}`);

    const buttons = [];
    if (!isNote && clip.url && /^https?:\/\//i.test(clip.url)) {
        buttons.push({ text: '🔗 원문 보기', url: clip.url });
    }
    buttons.push({ text: '📚 스크랩함 열기', url: `${baseUrl}/search?tab=clips` });

    const replyMarkup = {
        inline_keyboard: [
            buttons,
            [{ text: '🗑️ 방금 스크랩 삭제', callback_data: `cb:clip:del:${clip.id}` }]
        ]
    };

    return {
        text: lines.join('\n'),
        replyMarkup
    };
}

async function saveAndEnrichFromTelegram(rawInput, userCtx) {
    const userId = userCtx?.username || userCtx?.portalUsername || 'admin';
    const text = String(rawInput || '').trim();
    if (!text) {
        return {
            text: '📌 보관할 <b>웹 주소(URL)</b>나 <b>메모 내용</b>을 함께 입력해 주세요.\n예) <code>/스크랩 https://example.com</code> 또는 <code>/스크랩 정수기 필터 교체 주기 6개월</code>'
        };
    }

    const urlMatch = URL_EXTRACT_REGEX.exec(text);
    if (urlMatch) {
        const url = urlMatch[1].replace(/[.,!?;:)\]]+$/, '');
        const memoHint = text.replace(urlMatch[0], '').trim().slice(0, 200);
        const savedRes = await scrapeAndSaveUserClip(userId, {
            url,
            title: memoHint || '',
            snippet: memoHint || '',
            category: 'web'
        });
        if (!savedRes.success || !savedRes.clip) {
            return { text: `⚠️ 스크랩 저장에 실패했어요: ${escapeTgHtml(savedRes.message || '접근할 수 없는 주소입니다.')}` };
        }
        const enriched = await enrichClipWithE2B(userId, savedRes.clip.id, { user: userCtx }).catch(() => null);
        return buildClipReplyPayload(enriched || savedRes.clip);
    }

    const noteRes = await saveQuickNoteClip(userId, {
        content: text,
        syncAi: true,
        user: userCtx
    });
    if (!noteRes.success || !noteRes.clip) {
        return { text: `⚠️ 메모 스크랩 저장에 실패했어요: ${escapeTgHtml(noteRes.message || '오류가 발생했습니다.')}` };
    }
    return buildClipReplyPayload(noteRes.clip);
}

/**
 * 텔레그램 자연어 메시지에서 일반 URL 또는 "스크랩해줘 ..." 자동 감지
 * (네이버/카카오맵 링크는 telegramOuting.service가 먼저 처리하므로 제외)
 */
async function tryAutoDetectClipMessage(normalizedText, portalUser) {
    const text = String(normalizedText || '').trim();
    if (!text) return { handled: false };

    const explicitMatch = /^(?:스크랩|보관)(?:해줘|해|저장)?[\s:]+(.+)$/i.exec(text);
    if (explicitMatch && explicitMatch[1].trim().length >= 4) {
        const res = await saveAndEnrichFromTelegram(explicitMatch[1].trim(), portalUser);
        return { handled: true, text: res.text, replyMarkup: res.replyMarkup };
    }

    const urlMatch = URL_EXTRACT_REGEX.exec(text);
    if (urlMatch && !MAP_HOST_REGEX.test(urlMatch[1])) {
        const withoutUrl = text.replace(urlMatch[0], '').trim();
        // 질문형 문장("이 링크 분석해줘?" 등)이 아닌 단순 링크 공유/짧은 메모 첨부일 때 자동 스크랩
        if (!/[?？]$/.test(withoutUrl) && withoutUrl.length <= 60) {
            const res = await saveAndEnrichFromTelegram(text, portalUser);
            return { handled: true, text: res.text, replyMarkup: res.replyMarkup };
        }
    }

    return { handled: false };
}

async function handleClipCommand(argText, authUser) {
    const userCtx = {
        username: authUser?.portalUsername || 'upt0731',
        role: authUser?.role || 'family'
    };
    return saveAndEnrichFromTelegram(argText, userCtx);
}

async function handleClipCallback(token, cbQuery, action, arg1, authUser, { answerCallbackQuery, editTelegramMessage }) {
    const userId = authUser?.portalUsername || 'upt0731';
    if (action === 'del') {
        const clipId = parseInt(arg1, 10);
        if (!Number.isInteger(clipId) || clipId <= 0) {
            await answerCallbackQuery(token, cbQuery.id, '유효하지 않은 항목이에요.', true);
            return { status: 'error', detail: 'invalid_clip_id' };
        }
        const removed = await removeUserClip(userId, { id: clipId });
        if (!removed) {
            await answerCallbackQuery(token, cbQuery.id, '이미 삭제되었거나 본인 항목이 아니에요.', true);
            return { status: 'error', detail: `clip_del_miss:${clipId}` };
        }
        await answerCallbackQuery(token, cbQuery.id, '🗑️ 스크랩을 삭제했어요.');
        if (cbQuery.message?.chat?.id && cbQuery.message?.message_id) {
            await editTelegramMessage(
                token,
                String(cbQuery.message.chat.id),
                cbQuery.message.message_id,
                '🗑️ <b>해당 스크랩 항목이 보관함에서 삭제되었어요.</b>'
            );
        }
        return { status: 'ok', detail: `clip_del:${clipId}` };
    }
    await answerCallbackQuery(token, cbQuery.id, '지원하지 않는 버튼이에요.');
    return { status: 'ignored', detail: `clip_${action}` };
}

module.exports = {
    tryAutoDetectClipMessage,
    handleClipCommand,
    handleClipCallback
};
