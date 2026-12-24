/**
 * ==============================================================================
 * 텔레그램 명령어 없는 Bare URL 스마트 라우터 (telegramUrlRouter.service.js)
 * ------------------------------------------------------------------------------
 * - 도메인·메타데이터(<title>, og:title, og:description) 기반 1순위 추천
 * - [나들이 찜] / [검색 클립] / [메모 저장] / [AI 3줄 요약] 4대 인라인 버튼
 * - [규칙 3] 500줄 이하 모듈화 | [규칙 12] SSRF 사설 IP 차단·소유자 검증·escapeHtml
 * ==============================================================================
 */

const crypto = require('crypto');
const net = require('net');
const { isInboxRouteEnabled } = require('./telegramInboxConfig.service');
const { validateSafePublicUrl } = require('../search/webBotFetcher.service');
const { saveParsedOutingFromTelegram } = require('./telegramOuting.service');
const { saveAndEnrichFromTelegram } = require('./telegramClip.service');
const { executeAction } = require('../aiActionAgent.service');
const { runChatCompletion } = require('../ai/aiOrchestrator.service');
const { resolveTelegramPortalUser } = require('./telegramAi.service');
const {
    sendTelegramReply,
    editTelegramMessage,
    answerCallbackQuery
} = require('./telegramTransport.service');

const URL_EXTRACT_REGEX = /(https?:\/\/[^\s<>"{}|\\^`\[\]]+)/i;
const MAP_HOST_RE = /(naver\.me|map\.naver\.com|m\.place\.naver\.com|place\.map\.kakao\.com|map\.kakao\.com|kko\.to|kko\.kakao\.com)/i;
const SUMMARY_HOST_RE = /(^|\.)(n\.news\.naver\.com|news\.naver\.com|news\.daum\.net|v\.daum\.net|blog\.naver\.com|m\.blog\.naver\.com|brunch\.co\.kr|tistory\.com|velog\.io|youtube\.com|youtu\.be|hani\.co\.kr|chosun\.com|joongang\.co\.kr|yna\.co\.kr|hankyung\.com|mk\.co\.kr)$/i;
const OUTING_KEYWORD_RE = /(맛집|카페|식당|키즈카페|놀이터|나들이|펜션|캠핑|박물관|동물원|수목원|공원|리조트|여행|호텔)/;

const DRAFT_TTL_MS = 15 * 60 * 1000;
const MAX_DRAFTS = 80;
const META_MAX_BYTES = 128 * 1024;
const urlDraftStore = new Map();

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function pruneDrafts() {
    const now = Date.now();
    for (const [k, v] of urlDraftStore.entries()) {
        if (!v || now - v.createdAt > DRAFT_TTL_MS) urlDraftStore.delete(k);
    }
    while (urlDraftStore.size > MAX_DRAFTS) {
        const oldest = urlDraftStore.keys().next().value;
        if (!oldest) break;
        urlDraftStore.delete(oldest);
    }
}

function isPrivateOrLocalHostname(rawHost) {
    const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        return true;
    }
    if (net.isIP(host) === 4) {
        const parts = host.split('.').map(Number);
        if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
        if (parts[0] === 169 && parts[1] === 254) return true;
        if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
        if (parts[0] === 192 && parts[1] === 168) return true;
        if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
        return false;
    }
    if (net.isIP(host) === 6) {
        if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
            return true;
        }
        if (host.startsWith('::ffff:')) {
            return isPrivateOrLocalHostname(host.slice(7));
        }
        return false;
    }
    return false;
}

function isSafePublicHttpUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || '').trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (isPrivateOrLocalHostname(u.hostname)) return false;
        return true;
    } catch (_) {
        return false;
    }
}

function decodeBasicEntities(s) {
    return String(s || '')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/\s+/g, ' ')
        .trim();
}

function extractMetaFromHtml(html) {
    const pick = (re) => {
        const m = re.exec(html);
        return m && m[1] ? decodeBasicEntities(m[1]) : '';
    };
    const ogTitle = pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
        || pick(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const titleTag = pick(/<title[^>]*>([^<]+)<\/title>/i);
    const ogDesc = pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
        || pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
    return {
        title: (ogTitle || titleTag || '').slice(0, 100),
        description: (ogDesc || '').slice(0, 220)
    };
}

async function fetchUrlPreviewMeta(targetUrl) {
    let parsedHost = '';
    try { parsedHost = new URL(targetUrl).hostname; } catch (_) {}
    const fallback = { host: parsedHost, title: parsedHost || '웹 링크', description: '' };
    if (!isSafePublicHttpUrl(targetUrl)) return fallback;

    try {
        let currentUrl = targetUrl;
        let res = null;
        for (let hop = 0; hop <= 3; hop += 1) {
            if (!isSafePublicHttpUrl(currentUrl)) return fallback;
            try {
                await validateSafePublicUrl(currentUrl);
            } catch (_) {
                return fallback;
            }
            res = await fetch(currentUrl, {
                method: 'GET',
                redirect: 'manual',
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JGPortalInbox/1.0)' },
                signal: AbortSignal.timeout(4000)
            });
            if (res.status >= 300 && res.status < 400) {
                const loc = res.headers.get('location');
                if (!loc || hop === 3) return fallback;
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
            }
            break;
        }
        if (!res || !res.ok || !isSafePublicHttpUrl(res.url || currentUrl)) return fallback;
        const contentType = String(res.headers.get('content-type') || '').toLowerCase();
        if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) return fallback;

        const reader = res.body && res.body.getReader ? res.body.getReader() : null;
        let text = '';
        if (reader) {
            let received = 0;
            const decoder = new TextDecoder('utf-8');
            while (received < META_MAX_BYTES) {
                const { done, value } = await reader.read();
                if (done) break;
                received += value.byteLength;
                text += decoder.decode(value, { stream: true });
                if (/<\/head>/i.test(text)) break;
            }
            reader.cancel().catch(() => {});
        } else {
            text = (await res.text()).slice(0, META_MAX_BYTES);
        }
        const meta = extractMetaFromHtml(text);
        return {
            host: parsedHost,
            title: meta.title || fallback.title,
            description: meta.description || ''
        };
    } catch (_) {
        return fallback;
    }
}

function recommendRouteForUrl({ url, title = '', description = '', memoHint = '' }) {
    let host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch (_) {}
    const combinedText = `${title} ${description} ${memoHint}`;

    if (MAP_HOST_RE.test(host) || OUTING_KEYWORD_RE.test(combinedText)) {
        return { key: 'outing', label: '나들이 찜' };
    }
    if (SUMMARY_HOST_RE.test(host) || host.startsWith('news.')) {
        return { key: 'summary', label: 'AI 3줄 요약' };
    }
    return { key: 'clip', label: '검색 클립' };
}

function buildRouterReplyMarkup(draftToken, recommendedKey) {
    const defs = {
        outing: { text: '🗺️ 나들이 찜', data: `cb:url:outing:${draftToken}` },
        clip: { text: '📌 검색 클립', data: `cb:url:clip:${draftToken}` },
        memo: { text: '📝 메모 저장', data: `cb:url:memo:${draftToken}` },
        summary: { text: '✨ AI 3줄 요약', data: `cb:url:summary:${draftToken}` }
    };
    const primary = defs[recommendedKey] || defs.clip;
    const others = Object.keys(defs).filter((k) => k !== recommendedKey).map((k) => defs[k]);

    return {
        inline_keyboard: [
            [{ text: `⭐ ${primary.text} (추천)`, callback_data: primary.data }],
            [
                { text: others[0].text, callback_data: others[0].data },
                { text: others[1].text, callback_data: others[1].data }
            ],
            [
                { text: others[2].text, callback_data: others[2].data },
                { text: '❌ 닫기', callback_data: `cb:url:cancel:${draftToken}` }
            ]
        ]
    };
}

async function tryHandleBareUrlSmartRouter(normalizedText, portalUser, senderId = '') {
    const text = String(normalizedText || '').trim();
    if (!text) return { handled: false };
    if (!(await isInboxRouteEnabled('url_router'))) return { handled: false };
    // 명시적 스크랩 명령은 기존 즉시 저장 경로를 존중
    if (/^(?:스크랩|보관)(?:해줘|해|저장)?[\s:]+/i.test(text)) return { handled: false };

    const urlMatch = URL_EXTRACT_REGEX.exec(text);
    if (!urlMatch) return { handled: false };
    const cleanUrl = urlMatch[1].replace(/[.,!?;:)\]]+$/, '');
    const memoHint = text.replace(urlMatch[0], '').trim();
    if (/[?？]$/.test(memoHint) || memoHint.length > 80) return { handled: false };
    if (!isSafePublicHttpUrl(cleanUrl)) return { handled: false };

    const meta = await fetchUrlPreviewMeta(cleanUrl);
    const rec = recommendRouteForUrl({
        url: cleanUrl,
        title: meta.title,
        description: meta.description,
        memoHint
    });

    pruneDrafts();
    const draftToken = crypto.randomBytes(4).toString('hex');
    urlDraftStore.set(draftToken, {
        senderId: String(senderId || ''),
        url: cleanUrl,
        rawText: text,
        memoHint,
        meta,
        recommended: rec.key,
        createdAt: Date.now()
    });

    const lines = [
        '🔗 <b>링크를 확인했어요! 어디로 보관할까요?</b>',
        `• <b>제목</b>: ${escapeHtml(meta.title || meta.host || '웹 링크')}`,
        `• <b>출처</b>: ${escapeHtml(meta.host || cleanUrl)}`
    ];
    if (meta.description) {
        lines.push(`• <b>미리보기</b>: ${escapeHtml(meta.description.slice(0, 120))}`);
    }
    if (memoHint) {
        lines.push(`• <b>메모</b>: ${escapeHtml(memoHint)}`);
    }
    lines.push(`\n💡 추천: <b>${escapeHtml(rec.label)}</b>`);

    return {
        handled: true,
        text: lines.join('\n'),
        replyMarkup: buildRouterReplyMarkup(draftToken, rec.key)
    };
}

async function handleUrlRouterCallback(token, cbQuery, action, draftToken, authUser) {
    const senderId = String(cbQuery.from?.id || '');
    const chatId = String(cbQuery.message?.chat?.id || '');
    const msgId = cbQuery.message?.message_id;

    pruneDrafts();
    const draft = urlDraftStore.get(String(draftToken || ''));
    if (!draft) {
        await answerCallbackQuery(token, cbQuery.id, '⏰ 임시 링크 카드가 만료되었어요. 다시 보내 주세요.', true);
        return { status: 'ignored', detail: 'url_draft_expired' };
    }
    if (draft.senderId && draft.senderId !== senderId) {
        await answerCallbackQuery(token, cbQuery.id, '🔒 링크를 보낸 본인만 처리할 수 있어요.', true);
        return { status: 'denied', detail: 'url_owner_mismatch' };
    }

    if (action === 'cancel') {
        urlDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '닫았어요.');
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, `🗑️ 링크 처리를 닫았어요.\n• ${escapeHtml(draft.meta.title || draft.url)}`);
        return { status: 'ok', detail: 'url_cancel' };
    }

    const userCtx = await resolveTelegramPortalUser(authUser);

    if (action === 'outing') {
        await answerCallbackQuery(token, cbQuery.id, '🗺️ 나들이 위시리스트에 저장 중...');
        try {
            const html = await saveParsedOutingFromTelegram(draft.rawText, userCtx.username || 'upt0731');
            urlDraftStore.delete(draftToken);
            if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, html);
            return { status: 'ok', detail: 'url_outing' };
        } catch (err) {
            await sendTelegramReply(token, chatId, `⚠️ 나들이 저장 중 오류가 발생했어요: ${escapeHtml(err.message)}`);
            return { status: 'error', detail: 'url_outing_failed' };
        }
    }

    if (action === 'clip') {
        await answerCallbackQuery(token, cbQuery.id, '📌 검색 클립에 저장·요약 중...');
        const clipRes = await saveAndEnrichFromTelegram(draft.rawText, userCtx);
        urlDraftStore.delete(draftToken);
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, clipRes.text, clipRes.replyMarkup ? { replyMarkup: clipRes.replyMarkup } : {});
        return { status: 'ok', detail: 'url_clip' };
    }

    if (action === 'memo') {
        const title = String(draft.meta.title || draft.meta.host || '링크 메모').slice(0, 60);
        const content = [draft.memoHint, draft.meta.description, draft.url].filter(Boolean).join('\n').slice(0, 900);
        const execRes = await executeAction({
            action: { type: 'MEMO', title, content, category: 'general', color: '#fef08a' },
            user: userCtx,
            userName: userCtx.nickname || userCtx.username
        });
        if (!execRes.success) {
            await answerCallbackQuery(token, cbQuery.id, '⚠️ 메모 저장에 실패했어요.', true);
            return { status: 'error', detail: 'url_memo_failed' };
        }
        urlDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, '📝 포털 메모장에 저장했어요!');
        const replyMarkup = execRes.undoToken
            ? { inline_keyboard: [[{ text: '↩️ 방금 등록 취소', callback_data: `cb:ai:undo:${execRes.undoToken}` }]] }
            : undefined;
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, `📝 <b>링크를 포털 메모장에 저장했어요!</b>\n• <b>제목</b>: ${escapeHtml(title)}`, replyMarkup ? { replyMarkup } : {});
        return { status: 'ok', detail: 'url_memo' };
    }

    if (action === 'summary') {
        await answerCallbackQuery(token, cbQuery.id, '✨ AI 3줄 요약을 만들고 있어요...');
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, '⏳ <b>링크 내용을 3줄로 요약하고 있어요...</b>');
        const prompt = [
            '아래 웹 링크 정보를 바탕으로 핵심만 자연스러운 한국어 3줄(불릿 3개)로 짧고 쉽게 요약해 주세요.',
            `제목: ${draft.meta.title || ''}`,
            `설명: ${draft.meta.description || ''}`,
            `메모: ${draft.memoHint || ''}`,
            `주소: ${draft.url}`
        ].join('\n');
        try {
            const aiRes = await runChatCompletion({ prompt, history: [], user: userCtx, preference: 'auto', requestType: 'telegram_url_summary' });
            const summaryText = escapeHtml(String(aiRes?.answer || draft.meta.description || '요약을 생성하지 못했어요.').replace(/\*\*/g, '').slice(0, 900));
            const html = `✨ <b>AI 3줄 요약</b>\n• <b>${escapeHtml(draft.meta.title || draft.meta.host)}</b>\n\n${summaryText}\n\n🔗 <a href="${escapeHtml(draft.url)}">원문 보기</a>`;
            const replyMarkup = {
                inline_keyboard: [
                    [{ text: '📌 검색 클립에도 저장하기', callback_data: `cb:url:clip:${draftToken}` }],
                    [{ text: '❌ 닫기', callback_data: `cb:url:cancel:${draftToken}` }]
                ]
            };
            if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, html, { replyMarkup });
            return { status: 'ok', detail: 'url_summary' };
        } catch (err) {
            if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, `⚠️ 요약 중 오류가 발생했어요. 링크: ${escapeHtml(draft.url)}`);
            return { status: 'error', detail: 'url_summary_failed' };
        }
    }

    await answerCallbackQuery(token, cbQuery.id, '지원하지 않는 버튼이에요.');
    return { status: 'ignored', detail: action };
}

module.exports = {
    isSafePublicHttpUrl,
    recommendRouteForUrl,
    buildRouterReplyMarkup,
    tryHandleBareUrlSmartRouter,
    handleUrlRouterCallback
};
