/**
 * 🌐 JG 통합 검색 & AI - 웹봇 즉석 본문 읽기 / 단기 캐시 / 폴백 서비스 (webBotLiveReader.service.js)
 * - AI 대화 URL 즉석 읽기 및 검색 브리핑 본문 보강
 * - 45분 단기 TTL 캐시 (webbot_documents 검색 DB 미오염)
 * - 서두 + 질문 키워드 연관 문단 우선 압축 (로컬 경량 LLM 최적화)
 * - robots.txt / 로그인 / JS 렌더링 차단 시 외부 검색 스니펫 자동 폴백
 */

const { isEngineEnabled, incrementUsage } = require('./externalSearchState.service');
const { validateSafePublicUrl, fetchPageDocument } = require('./webBotFetcher.service');

const CACHE_TTL_MS = 45 * 60 * 1000;
const MAX_CACHE_ITEMS = 120;
const livePageCache = new Map();

const liveStats = {
    liveReads: 0,
    liveCacheHits: 0,
    liveFallbacks: 0,
    wikiDrafts: 0,
    recentLogs: []
};

function pushLiveLog(entry) {
    liveStats.recentLogs.unshift({
        time: Date.now(),
        mode: entry.mode || 'ai_url',
        url: String(entry.url || '').slice(0, 180),
        title: String(entry.title || '').slice(0, 80),
        status: entry.status || 'ok',
        cached: Boolean(entry.cached),
        fallback: Boolean(entry.fallback),
        reason: String(entry.reason || '').slice(0, 60)
    });
    if (liveStats.recentLogs.length > 25) liveStats.recentLogs.length = 25;
}

function getLiveReaderStats() {
    return {
        cacheSize: livePageCache.size,
        liveReads: liveStats.liveReads,
        liveCacheHits: liveStats.liveCacheHits,
        liveFallbacks: liveStats.liveFallbacks,
        wikiDrafts: liveStats.wikiDrafts,
        recentLogs: liveStats.recentLogs.slice(0, 15)
    };
}

function extractUrlsFromText(text, maxUrls = 2) {
    if (!text || typeof text !== 'string') return [];
    const matches = text.match(/https?:\/\/[^\s<>"'`)\]]+/gi) || [];
    const seen = new Set();
    const out = [];
    for (const raw of matches) {
        const cleaned = raw.replace(/[.,!?;:]+$/, '');
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        out.push(cleaned);
        if (out.length >= maxUrls) break;
    }
    return out;
}

function tokenizeQuery(query) {
    return String(query || '')
        .toLowerCase()
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .slice(0, 10);
}

/**
 * 긴 본문을 서두 + 질문 키워드 연관 문단 우선으로 압축
 */
function condenseBodyForPrompt(bodyText, query = '', maxChars = 2500) {
    const clean = String(bodyText || '').trim();
    if (!clean) return '';
    if (clean.length <= maxChars) return clean;

    const paragraphs = clean
        .split(/\n+/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 15);

    if (paragraphs.length === 0) return clean.slice(0, maxChars);

    const tokens = tokenizeQuery(query);
    const chosenIndices = new Set();
    const selected = [];
    let totalLen = 0;

    // 1) 서두 2문단(최대 ~700자) 우선 확보
    for (let i = 0; i < paragraphs.length && i < 2; i++) {
        if (totalLen + paragraphs[i].length > Math.min(750, maxChars * 0.4)) break;
        chosenIndices.add(i);
        selected.push({ idx: i, text: paragraphs[i] });
        totalLen += paragraphs[i].length + 1;
    }

    // 2) 질문 키워드 매칭 점수 순 문단 선별
    if (tokens.length > 0) {
        const scored = [];
        for (let i = 0; i < paragraphs.length; i++) {
            if (chosenIndices.has(i)) continue;
            const low = paragraphs[i].toLowerCase();
            let score = 0;
            for (const tok of tokens) {
                if (low.includes(tok)) score += 1;
            }
            if (score > 0) scored.push({ idx: i, score, text: paragraphs[i] });
        }
        scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
        for (const item of scored) {
            if (totalLen + item.text.length + 1 > maxChars) continue;
            chosenIndices.add(item.idx);
            selected.push({ idx: item.idx, text: item.text });
            totalLen += item.text.length + 1;
        }
    }

    // 3) 남은 공간은 앞부분 순서대로 채움
    for (let i = 0; i < paragraphs.length; i++) {
        if (chosenIndices.has(i)) continue;
        if (totalLen + paragraphs[i].length + 1 > maxChars) {
            if (totalLen < maxChars - 80) {
                const remain = maxChars - totalLen - 4;
                selected.push({ idx: i, text: `${paragraphs[i].slice(0, remain)}...` });
            }
            break;
        }
        chosenIndices.add(i);
        selected.push({ idx: i, text: paragraphs[i] });
        totalLen += paragraphs[i].length + 1;
    }

    selected.sort((a, b) => a.idx - b.idx);
    return selected.map((s) => s.text).join('\n').slice(0, maxChars).trim();
}

function getCachedPage(url) {
    const entry = livePageCache.get(url);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
        livePageCache.delete(url);
        return null;
    }
    return entry;
}

function setCachedPage(url, payload) {
    if (livePageCache.size >= MAX_CACHE_ITEMS) {
        const oldestKey = livePageCache.keys().next().value;
        if (oldestKey) livePageCache.delete(oldestKey);
    }
    livePageCache.set(url, { ...payload, cachedAt: Date.now() });
}

function buildUrlFallbackQuery(rawUrl, titleHint = '') {
    if (titleHint && titleHint.trim().length >= 3) {
        return titleHint.trim().slice(0, 80);
    }
    try {
        const u = new URL(rawUrl);
        const pathWords = decodeURIComponent(u.pathname || '')
            .replace(/[/_.-]+/g, ' ')
            .replace(/\b(html|htm|php|asp|jsp|index)\b/gi, ' ')
            .trim();
        const host = u.hostname.replace(/^www\./, '');
        return `${host} ${pathWords}`.trim().slice(0, 80);
    } catch (_) {
        return String(rawUrl || '').slice(0, 80);
    }
}

async function fetchExternalSnippetFallback(rawUrl, titleHint = '', snippetHint = '') {
    const snippets = [];
    if (snippetHint && snippetHint.trim()) {
        snippets.push(snippetHint.trim());
    }
    try {
        // 순환 참조 방지를 위해 지연 로드
        const { searchExternal } = require('./externalSearch.service');
        const fbQuery = buildUrlFallbackQuery(rawUrl, titleHint);
        if (fbQuery) {
            const ext = await searchExternal(fbQuery, 'web', 1);
            const webItems = [
                ...(ext?.naver?.web || []).slice(0, 2),
                ...(ext?.google?.items || []).slice(0, 2),
                ...(ext?.naver?.news || []).slice(0, 1)
            ];
            for (const item of webItems) {
                const desc = String(item.description || '').trim();
                const t = String(item.title || '').trim();
                if (desc || t) snippets.push(`${t ? `${t}: ` : ''}${desc}`);
            }
        }
    } catch (_) {}

    return snippets.filter(Boolean).join('\n').slice(0, 1200).trim();
}

/**
 * 단일 URL 즉석 크롤링 + 단기 캐시 + 차단/실패 시 외부 검색 스니펫 폴백
 */
async function readUrlForAi(rawUrl, query = '', options = {}) {
    const {
        mode = 'ai_url',
        maxChars = 2500,
        timeoutMs = 2800,
        fallbackTitle = '',
        fallbackSnippet = '',
        allowFallback = true
    } = options;

    liveStats.liveReads += 1;
    if (mode === 'wiki_draft') liveStats.wikiDrafts += 1;

    const safeParsed = await validateSafePublicUrl(rawUrl);
    if (!safeParsed) {
        pushLiveLog({ mode, url: rawUrl, status: 'blocked', reason: 'unsafe_or_invalid_url' });
        return { ok: false, blocked: true, reason: 'unsafe_or_invalid_url', url: rawUrl };
    }
    const targetUrl = safeParsed.toString();

    const botEnabled = await isEngineEnabled('webBot');
    if (!botEnabled) {
        return { ok: false, reason: 'webbot_disabled', url: targetUrl };
    }

    const cached = getCachedPage(targetUrl);
    if (cached && cached.bodyText && cached.bodyText.length >= 80) {
        liveStats.liveCacheHits += 1;
        pushLiveLog({ mode, url: targetUrl, title: cached.title, status: 'ok', cached: true });
        return {
            ok: true,
            cached: true,
            fallback: false,
            url: targetUrl,
            finalUrl: cached.finalUrl || targetUrl,
            title: cached.title || fallbackTitle,
            description: cached.description || fallbackSnippet,
            siteName: cached.siteName || '',
            content: condenseBodyForPrompt(cached.bodyText, query, maxChars)
        };
    }

    const res = await fetchPageDocument(targetUrl, {
        fullBody: true,
        timeoutMs,
        skipWaitIfBusy: false
    });
    await incrementUsage('webBot', !res.ok);

    const rawBody = res.ok ? String(res.bodyText || '').trim() : '';
    if (res.ok && rawBody.length >= 80) {
        setCachedPage(targetUrl, {
            finalUrl: res.finalUrl,
            title: res.title,
            description: res.description,
            siteName: res.siteName,
            bodyText: rawBody
        });
        pushLiveLog({ mode, url: targetUrl, title: res.title, status: 'ok', cached: false });
        return {
            ok: true,
            cached: false,
            fallback: false,
            url: targetUrl,
            finalUrl: res.finalUrl || targetUrl,
            title: res.title || fallbackTitle,
            description: res.description || fallbackSnippet,
            siteName: res.siteName || '',
            content: condenseBodyForPrompt(rawBody, query, maxChars)
        };
    }

    // 크롤링 실패/차단/빈 본문(JS 렌더링) -> 외부 검색 스니펫 자동 폴백
    if (!allowFallback) {
        pushLiveLog({
            mode,
            url: targetUrl,
            title: res.title || fallbackTitle,
            status: 'skipped',
            reason: res.reason || 'empty_body'
        });
        return { ok: false, reason: res.reason || 'empty_body', url: targetUrl };
    }

    liveStats.liveFallbacks += 1;
    const titleHint = (res.ok && res.title) || fallbackTitle || '';
    const descHint = (res.ok && res.description) || fallbackSnippet || '';
    const fallbackText = await fetchExternalSnippetFallback(targetUrl, titleHint, descHint);
    const reasonCode = !res.ok ? res.reason : 'empty_body';
    pushLiveLog({
        mode,
        url: targetUrl,
        title: titleHint,
        status: fallbackText ? 'fallback' : 'failed',
        fallback: Boolean(fallbackText),
        reason: reasonCode
    });

    return {
        ok: Boolean(fallbackText),
        cached: false,
        fallback: true,
        reason: reasonCode,
        fallbackNotice: '본문 직접 열람이 제한되어 공개 요약 정보 기준으로 답변합니다.',
        url: targetUrl,
        finalUrl: res.finalUrl || targetUrl,
        title: titleHint || targetUrl,
        description: descHint,
        siteName: (res.ok && res.siteName) || '',
        content: fallbackText
    };
}

const NEWS_PRIORITY_REGEX = /(뉴스|최신|속보|오늘|요즘|최근|근황|이슈|소식)/i;
const NOISY_COMMUNITY_HOST_REGEX = /(?:^|\.)(dcinside\.com|fmkorea\.com|theqoo\.net|instiz\.net|ilbe\.com|arca\.live|dogdrip\.net|etoland\.co\.kr|pann\.nate\.com|bobaedream\.co\.kr|ruliweb\.com|ppomppu\.co\.kr|clien\.net)$/i;
const SOFT_FORUM_HOST_REGEX = /(?:^|\.)(cafe\.naver\.com|cafe\.daum\.net|kin\.naver\.com|reddit\.com)$/i;

function classifyCandidateHost(rawUrl) {
    try {
        const host = new URL(rawUrl).hostname.toLowerCase();
        if (NOISY_COMMUNITY_HOST_REGEX.test(host)) return 'skip';
        if (SOFT_FORUM_HOST_REGEX.test(host)) return 'low';
        return 'high';
    } catch (_) {
        return 'skip';
    }
}

/**
 * 검색 AI 브리핑용 상위 1~2개 문서 본문 보강
 * @returns {Promise<{ text: string, count: number, items: Array<{ title: string, url: string, content: string }> }>}
 */
async function enrichBriefingContextWithLiveBody(query, external, currentPublicText = '', options = {}) {
    const { maxUrls = 2, timeoutMs = 3500 } = options;
    const empty = { text: '', count: 0, items: [] };
    const botEnabled = await isEngineEnabled('webBot');
    if (!botEnabled) return empty;

    const textLen = String(currentPublicText || '').trim().length;
    const hasRichWiki = Boolean(external?.wikipedia?.extract && external.wikipedia.extract.length > 260);
    const targetMaxUrls = (textLen >= 1050 && hasRichWiki) ? Math.min(1, maxUrls) : maxUrls;
    if (targetMaxUrls <= 0) return empty;

    const isNewsQuery = NEWS_PRIORITY_REGEX.test(String(query || ''));
    const candidates = isNewsQuery
        ? [
            ...(external?.naver?.news || []),
            ...(external?.naver?.web || []),
            ...(external?.google?.items || []),
            ...(external?.naver?.blog || [])
        ]
        : [
            ...(external?.naver?.web || []),
            ...(external?.naver?.news || []),
            ...(external?.google?.items || []),
            ...(external?.naver?.blog || [])
        ];
    const highPicked = [];
    const lowPicked = [];
    const seen = new Set();
    for (const item of candidates) {
        const u = String(item?.link || '').trim();
        if (!u || !/^https?:\/\//i.test(u) || seen.has(u)) continue;
        seen.add(u);
        const tier = classifyCandidateHost(u);
        if (tier === 'skip') continue;
        const entry = { url: u, title: item.title || '', pubDate: item.pubDate || '' };
        if (tier === 'high') highPicked.push(entry);
        else lowPicked.push(entry);
    }
    const picked = [...highPicked, ...lowPicked].slice(0, targetMaxUrls);
    if (picked.length === 0) return empty;

    const results = await Promise.all(
        picked.map((p) =>
            readUrlForAi(p.url, query, {
                mode: 'briefing',
                maxChars: 450,
                timeoutMs,
                fallbackTitle: p.title,
                allowFallback: false
            }).catch(() => ({ ok: false }))
        )
    );

    const blocks = [];
    const items = [];
    for (let i = 0; i < results.length; i += 1) {
        const r = results[i];
        const meta = picked[i];
        if (r && r.ok && r.content) {
            const title = r.title || r.url;
            const dateTag = meta?.pubDate ? ` (${String(meta.pubDate).slice(0, 16)})` : '';
            blocks.push(`[웹봇 본문: ${title}${dateTag}] ${r.content}`);
            items.push({ title, url: r.finalUrl || r.url, content: r.content });
        }
    }
    return {
        text: blocks.join('\n').slice(0, 900).trim(),
        count: items.length,
        items
    };
}

module.exports = {
    extractUrlsFromText,
    condenseBodyForPrompt,
    readUrlForAi,
    enrichBriefingContextWithLiveBody,
    getLiveReaderStats
};
