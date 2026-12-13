/**
 * 🌐 JG 통합 검색 - 외부 검색 API 어댑터 & 쿼터 가드 (externalSearch.service.js)
 * - 위키백과 REST API (무키 즉시 활성)
 * - 네이버 오픈 API (웹·블로그·백과·뉴스·지역맛집, 일 25,000건 무료)
 * - 구글 Custom Search JSON API (영문/구글웹 탭 전용 · 일 90건 안전 차단)
 * - 15분 결과 캐시 + portal.db 일일 호출량 집계 + 관리자 ON/OFF 제어
 */

const axios = require('axios');
const {
    GOOGLE_DAILY_SAFE_LIMIT,
    ensureExternalSchema,
    incrementUsage,
    getTodayUsageMap,
    getCache,
    setCache,
    isNaverConfigured,
    isGoogleConfigured,
    isSubApiAuthBlocked,
    markSubApiAuthBlocked,
    getEngineToggles,
    getNaverSubApis,
    isSubApiEnabled,
    getSearchEngineStatus,
    isExternalSuggestEnabled,
    isEngineEnabled,
    setEngineToggle,
    setNaverSubApi,
    removeNaverSubApi,
    clearExternalCache
} = require('./externalSearchState.service');
const {
    isDaumConfigured,
    fetchDaumEndpoint,
    mergeDedupedDocuments,
    emptyDaumBucket
} = require('./daumSearch.service');
const { enrichSearchItemsWithMeta } = require('./webBotScheduler.service');
const { enqueueSearchAutoLearn } = require('./webBotTopics.service');
const { promoteOfficialSite } = require('./officialSiteRanker.service');
const {
    rankMergedDocuments,
    attachSnsAndScore,
    detectSnsSource
} = require('./searchRanker.service');
const {
    fetchGoogleNewsRss,
    mergeAndRankNews,
    clearGoogleNewsRssCache
} = require('./googleNewsRss.service');

const TAB_PAGE_SIZE = 15;
const MAX_NAVER_PAGE = 67;

function stripHtmlTags(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/<[^>]*>/g, '')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

function formatSearchDate(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (/^\d{8}$/.test(trimmed)) {
        return `${trimmed.slice(0, 4)}.${trimmed.slice(4, 6)}.${trimmed.slice(6, 8)}`;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
        const d = new Date(parsed);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}.${m}.${day}`;
    }
    return trimmed.slice(0, 16);
}

function extractCleanDomain(url) {
    if (!url || typeof url !== 'string') return '';
    try {
        const u = new URL(url);
        return u.hostname.replace(/^www\./i, '');
    } catch (_) {
        return '';
    }
}

async function fetchWikipediaSummary(rawQuery) {
    if (!getEngineToggles().wikipedia) return null;
    const cacheKey = `wiki:${rawQuery.toLowerCase()}`;
    const cached = getCache(cacheKey);
    if (cached !== null) return cached;

    const hasKorean = /[가-힣]/.test(rawQuery);
    const lang = hasKorean ? 'ko' : 'en';
    const base = `https://${lang}.wikipedia.org`;

    try {
        await incrementUsage('wikipedia', false);
        const searchRes = await axios.get(`${base}/w/api.php`, {
            params: { action: 'opensearch', search: rawQuery, limit: 1, namespace: 0, format: 'json' },
            headers: { 'User-Agent': 'JG-Portal-Search/1.0' },
            timeout: 3000
        });
        const topTitle = searchRes.data?.[1]?.[0];
        if (!topTitle) {
            setCache(cacheKey, null);
            return null;
        }

        const sumRes = await axios.get(`${base}/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`, {
            headers: { 'User-Agent': 'JG-Portal-Search/1.0' },
            timeout: 3000
        });
        const d = sumRes.data;
        if (!d || !d.extract) {
            setCache(cacheKey, null);
            return null;
        }

        const result = {
            title: d.title || topTitle,
            description: d.description || '',
            extract: d.extract.slice(0, 320) + (d.extract.length > 320 ? '...' : ''),
            thumbnail: d.thumbnail?.source || null,
            url: d.content_urls?.desktop?.page || `${base}/wiki/${encodeURIComponent(topTitle)}`,
            lang
        };
        setCache(cacheKey, result);
        return result;
    } catch (_) {
        await incrementUsage('wikipedia', true);
        return null;
    }
}

function emptyNaverBucket(display = 5, page = 1) {
    return {
        items: [],
        meta: { total: 0, page, display, totalPages: 0, hasMore: false }
    };
}

async function fetchNaverEndpoint(type, rawQuery, display = 5, page = 1) {
    const safePage = Math.max(1, Math.min(MAX_NAVER_PAGE, parseInt(page, 10) || 1));
    const safeDisplay = Math.max(1, Math.min(30, parseInt(display, 10) || 5));
    if (isSubApiAuthBlocked(type)) {
        return emptyNaverBucket(safeDisplay, safePage);
    }

    const cacheKey = `naver:${type}:${rawQuery.toLowerCase()}:${safeDisplay}:p${safePage}`;
    const cached = getCache(cacheKey);
    if (cached !== null) return cached;

    const clientId = (process.env.NAVER_CLIENT_ID || '').trim();
    const clientSecret = (process.env.NAVER_CLIENT_SECRET || '').trim();
    const isLegacyDev = clientId.length === 20 && clientSecret.length === 10 && process.env.NAVER_API_MODE !== 'ncp';
    const start = Math.min(1000, (safePage - 1) * safeDisplay + 1);

    const url = isLegacyDev
        ? `https://openapi.naver.com/v1/search/${type}.json`
        : `https://naverapihub.apigw.ntruss.com/search/v1/${type}`;
    const headers = isLegacyDev
        ? { 'X-Naver-Client-Id': clientId, 'X-Naver-Client-Secret': clientSecret }
        : { 'X-NCP-APIGW-API-KEY-ID': clientId, 'X-NCP-APIGW-API-KEY': clientSecret };
    const sortParam = type === 'local' ? 'comment' : (type === 'news' ? 'date' : 'sim');
    const params = isLegacyDev
        ? { query: rawQuery, display: safeDisplay, start, sort: sortParam }
        : { query: rawQuery, display: safeDisplay, start, format: 'json', sort: sortParam };

    try {
        const res = await axios.get(url, { params, headers, timeout: 3500 });
        await incrementUsage('naver', false);
        const items = (res.data?.items || []).map((item) => {
            const link = item.originallink || item.link || '';
            return {
                title: stripHtmlTags(item.title),
                description: stripHtmlTags(item.description || item.roadAddress || item.address || ''),
                link: item.link || item.originallink || '',
                domain: extractCleanDomain(link || item.link || ''),
                source: stripHtmlTags(item.bloggername || item.category || ''),
                date: formatSearchDate(item.postdate || item.pubDate || ''),
                address: stripHtmlTags(item.roadAddress || item.address || ''),
                telephone: item.telephone || ''
            };
        });
        const total = Math.max(items.length, Number(res.data?.total) || 0);
        const totalPages = Math.min(MAX_NAVER_PAGE, Math.ceil(total / safeDisplay));
        const bucket = {
            items,
            meta: {
                total,
                page: safePage,
                display: safeDisplay,
                totalPages,
                hasMore: safePage < totalPages && items.length > 0
            }
        };
        setCache(cacheKey, bucket);
        return bucket;
    } catch (err) {
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
            markSubApiAuthBlocked(type);
            return emptyNaverBucket(safeDisplay, safePage);
        }
        await incrementUsage('naver', true);
        return emptyNaverBucket(safeDisplay, safePage);
    }
}

async function fetchGoogleSearch(rawQuery, num = 6, page = 1) {
    const engineToggles = getEngineToggles();
    if (!engineToggles.google || !isGoogleConfigured()) {
        return { items: [], blockedReason: !isGoogleConfigured() ? 'not_configured' : 'disabled' };
    }

    const safePage = Math.max(1, Math.min(10, parseInt(page, 10) || 1));
    const safeNum = Math.max(1, Math.min(10, parseInt(num, 10) || 6));
    const start = (safePage - 1) * safeNum + 1;
    const cacheKey = `google:${rawQuery.toLowerCase()}:${safeNum}:p${safePage}`;
    const cached = getCache(cacheKey);
    if (cached !== null) return { ...cached, cached: true };

    const usageMap = await getTodayUsageMap();
    const todayCalls = usageMap.google?.calls || 0;
    if (todayCalls >= GOOGLE_DAILY_SAFE_LIMIT) {
        return { items: [], blockedReason: 'daily_quota_guard' };
    }

    try {
        await incrementUsage('google', false);
        const res = await axios.get('https://www.googleapis.com/customsearch/v1', {
            params: {
                key: process.env.GOOGLE_CSE_API_KEY,
                cx: process.env.GOOGLE_CSE_CX,
                q: rawQuery,
                num: safeNum,
                start
            },
            timeout: 4500
        });
        const items = (res.data?.items || []).map((it) => ({
            title: it.title || '',
            description: it.snippet || '',
            link: it.link || '',
            displayLink: (it.displayLink || '').replace(/^www\./i, '')
        }));
        const total = Math.max(items.length, Number(res.data?.searchInformation?.totalResults) || 0);
        const totalPages = Math.min(10, Math.ceil(total / safeNum));
        const payload = {
            items,
            blockedReason: null,
            meta: { total, page: safePage, display: safeNum, totalPages, hasMore: safePage < totalPages && items.length > 0 }
        };
        setCache(cacheKey, payload);
        return payload;
    } catch (_) {
        await incrementUsage('google', true);
        return { items: [], blockedReason: 'api_error' };
    }
}

async function fetchSnsOnDemand(q, page, sort, { naverActive, daumActive }) {
    const daumPage = Math.min(50, page);
    const [daumYt, daumIg, daumRd, daumCm, naverYt] = await Promise.all([
        daumActive && page <= 50
            ? fetchDaumEndpoint('web', `${q} 유튜브`, 10, daumPage)
            : Promise.resolve(emptyDaumBucket(10, daumPage)),
        daumActive && page <= 50
            ? fetchDaumEndpoint('web', `${q} 인스타그램`, 8, daumPage)
            : Promise.resolve(emptyDaumBucket(8, daumPage)),
        daumActive && page <= 50
            ? fetchDaumEndpoint('web', `${q} 레딧`, 8, daumPage)
            : Promise.resolve(emptyDaumBucket(8, daumPage)),
        daumActive && page <= 50
            ? fetchDaumEndpoint('web', `${q} 커뮤니티`, 8, daumPage)
            : Promise.resolve(emptyDaumBucket(8, daumPage)),
        naverActive && isSubApiEnabled('webkr')
            ? fetchNaverEndpoint('webkr', `${q} 유튜브`, 10, page)
            : Promise.resolve(emptyNaverBucket(10, page))
    ]);

    const onlySns = (items) => (items || []).filter((it) => it && it.link && Boolean(detectSnsSource(it.link)));
    const daumCombined = [
        ...onlySns(daumYt.items),
        ...onlySns(daumIg.items),
        ...onlySns(daumRd.items),
        ...onlySns(daumCm.items)
    ];
    const naverFiltered = onlySns(naverYt.items);
    const ranked = rankMergedDocuments(q, daumCombined, naverFiltered, {
        maxCount: TAB_PAGE_SIZE,
        sort,
        hostCap: 4
    });

    await enrichSearchItemsWithMeta(ranked, { quickFetchMax: 3, quickBudgetMs: 650 });
    await incrementUsage('snsTab', false);

    const total = Math.max(ranked.length, ranked.length * 3);
    const hasMore = Boolean((daumYt.meta.hasMore || daumRd.meta.hasMore) && ranked.length >= 4 && page < 15);
    return {
        items: ranked,
        enabled: true,
        meta: {
            total,
            page,
            display: TAB_PAGE_SIZE,
            totalPages: hasMore ? Math.min(15, page + 3) : page,
            hasMore
        }
    };
}

async function searchExternal(rawQuery, rawMode = 'all', rawPage = 1, rawSort = 'relevance') {
    await ensureExternalSchema();
    const q = (rawQuery || '').trim();
    if (!q) return { wikipedia: null, naver: {}, images: { items: [] }, google: { items: [] }, sns: { items: [], meta: { total: 0, page: 1, display: TAB_PAGE_SIZE, totalPages: 0, hasMore: false } } };

    const mode = rawMode === 'webBlog' ? 'web' : (rawMode === 'news' ? 'wikiNews' : rawMode);
    const sort = rawSort === 'date' ? 'date' : 'relevance';
    const page = Math.max(1, Math.min(MAX_NAVER_PAGE, parseInt(rawPage, 10) || 1));
    const daumPage = Math.min(50, page);
    const engineToggles = getEngineToggles();
    const snsTabEnabled = engineToggles.snsTab !== false;
    const googleNewsRssActive = engineToggles.googleNewsRss !== false;
    const naverSubApis = getNaverSubApis();
    const naverActive = engineToggles.naver && isNaverConfigured();
    const daumActive = engineToggles.daumSearch !== false && isDaumConfigured();
    const isEnglishOnly = /^[a-zA-Z0-9\s.,?!'"-]+$/.test(q) && /[a-zA-Z]{2,}/.test(q);
    const shouldCallGoogle = mode === 'google' || (mode === 'all' && isEnglishOnly);

    const coreCodes = new Set(['webkr', 'blog', 'encyc', 'news', 'local']);
    const extraSubApis = naverActive
        ? naverSubApis.filter((s) => s.enabled && !coreCodes.has(s.code) && (mode === 'all' || mode === s.tab))
        : [];

    const tasks = {
        wikipedia: ((mode === 'all' || mode === 'encyc') && page === 1) ? fetchWikipediaSummary(q) : Promise.resolve(null),
        naverWeb: naverActive && isSubApiEnabled('webkr') && (mode === 'all' || mode === 'web')
            ? fetchNaverEndpoint('webkr', q, mode === 'web' ? TAB_PAGE_SIZE : 8, mode === 'web' ? page : 1)
            : Promise.resolve(emptyNaverBucket(mode === 'web' ? TAB_PAGE_SIZE : 8, mode === 'web' ? page : 1)),
        daumWeb: daumActive && (mode === 'all' || mode === 'web') && page <= 50
            ? fetchDaumEndpoint('web', q, mode === 'web' ? 12 : 8, mode === 'web' ? daumPage : 1)
            : Promise.resolve(emptyDaumBucket(mode === 'web' ? 12 : 8, mode === 'web' ? daumPage : 1)),
        naverBlog: naverActive && isSubApiEnabled('blog') && (mode === 'all' || mode === 'blog')
            ? fetchNaverEndpoint('blog', q, mode === 'blog' ? TAB_PAGE_SIZE : 6, mode === 'blog' ? page : 1)
            : Promise.resolve(emptyNaverBucket(mode === 'blog' ? TAB_PAGE_SIZE : 6, mode === 'blog' ? page : 1)),
        daumBlog: daumActive && (mode === 'all' || mode === 'blog') && page <= 50
            ? fetchDaumEndpoint('blog', q, mode === 'blog' ? 10 : 5, mode === 'blog' ? daumPage : 1)
            : Promise.resolve(emptyDaumBucket(mode === 'blog' ? 10 : 5, mode === 'blog' ? daumPage : 1)),
        daumCafe: daumActive && (mode === 'all' || mode === 'blog') && page <= 50
            ? fetchDaumEndpoint('cafe', q, mode === 'blog' ? 8 : 4, mode === 'blog' ? daumPage : 1)
            : Promise.resolve(emptyDaumBucket(mode === 'blog' ? 8 : 4, mode === 'blog' ? daumPage : 1)),
        daumImage: daumActive && (mode === 'all' || mode === 'image') && page <= 50
            ? fetchDaumEndpoint('image', q, mode === 'image' ? 24 : 8, mode === 'image' ? daumPage : 1)
            : Promise.resolve(emptyDaumBucket(mode === 'image' ? 24 : 8, mode === 'image' ? daumPage : 1)),
        naverEncyc: naverActive && isSubApiEnabled('encyc') && (mode === 'all' || mode === 'encyc')
            ? fetchNaverEndpoint('encyc', q, mode === 'encyc' ? TAB_PAGE_SIZE : 3, mode === 'encyc' ? page : 1)
            : Promise.resolve(emptyNaverBucket(mode === 'encyc' ? TAB_PAGE_SIZE : 3, mode === 'encyc' ? page : 1)),
        naverNews: naverActive && isSubApiEnabled('news') && (mode === 'all' || mode === 'wikiNews')
            ? fetchNaverEndpoint('news', q, mode === 'wikiNews' ? TAB_PAGE_SIZE : 6, mode === 'wikiNews' ? page : 1)
            : Promise.resolve(emptyNaverBucket(mode === 'wikiNews' ? TAB_PAGE_SIZE : 6, mode === 'wikiNews' ? page : 1)),
        googleNewsRss: googleNewsRssActive && (mode === 'all' || mode === 'wikiNews') && page === 1
            ? fetchGoogleNewsRss(q, {
                maxItems: mode === 'wikiNews' ? TAB_PAGE_SIZE : 8,
                timeoutMs: mode === 'wikiNews' ? 3200 : 2500
            })
            : Promise.resolve({ items: [], total: 0 }),
        naverLocal: naverActive && isSubApiEnabled('local') && (mode === 'all' || mode === 'local')
            ? fetchNaverEndpoint('local', q, mode === 'local' ? TAB_PAGE_SIZE : 4, mode === 'local' ? page : 1)
            : Promise.resolve(emptyNaverBucket(mode === 'local' ? TAB_PAGE_SIZE : 4, mode === 'local' ? page : 1)),
        google: shouldCallGoogle
            ? fetchGoogleSearch(q, mode === 'google' ? 10 : 5, mode === 'google' ? page : 1)
            : Promise.resolve({ items: [], skipped: true }),
        sns: (mode === 'sns' && snsTabEnabled)
            ? fetchSnsOnDemand(q, page, sort, { naverActive, daumActive })
            : Promise.resolve({
                items: [],
                enabled: snsTabEnabled,
                meta: { total: 0, page: 1, display: TAB_PAGE_SIZE, totalPages: 0, hasMore: false }
            }),
        extras: Promise.all(extraSubApis.map(async (sub) => {
            const subBucket = await fetchNaverEndpoint(sub.code, q, mode === 'all' ? 5 : TAB_PAGE_SIZE, mode === 'all' ? 1 : page);
            return {
                code: sub.code,
                label: sub.label,
                tab: sub.tab || 'web',
                items: subBucket.items,
                meta: subBucket.meta
            };
        }))
    };

    const [
        wikipedia,
        naverWeb,
        daumWeb,
        naverBlog,
        daumBlog,
        daumCafe,
        daumImage,
        naverEncyc,
        naverNews,
        googleNewsRss,
        naverLocal,
        google,
        sns,
        naverExtras
    ] = await Promise.all([
        tasks.wikipedia,
        tasks.naverWeb,
        tasks.daumWeb,
        tasks.naverBlog,
        tasks.daumBlog,
        tasks.daumCafe,
        tasks.daumImage,
        tasks.naverEncyc,
        tasks.naverNews,
        tasks.googleNewsRss,
        tasks.naverLocal,
        tasks.google,
        tasks.sns,
        tasks.extras
    ]);

    const webDisplayLimit = mode === 'web' ? TAB_PAGE_SIZE : 8;
    const rawMergedWeb = rankMergedDocuments(q, naverWeb.items, daumWeb.items, {
        maxCount: mode === 'web' ? TAB_PAGE_SIZE : 12,
        sort
    });
    const rankedWeb = page === 1 && sort !== 'date'
        ? promoteOfficialSite(q, rawMergedWeb, { primaryItems: naverWeb.items, secondaryItems: daumWeb.items })
        : rawMergedWeb;
    const mergedWeb = rankedWeb.slice(0, webDisplayLimit);
    if (Array.isArray(google?.items) && google.items.length > 0) {
        google.items = attachSnsAndScore(q, google.items);
        if (page === 1 && sort !== 'date') {
            google.items = promoteOfficialSite(q, google.items);
        }
    }
    const daumBlogCafe = mergeDedupedDocuments(daumBlog.items, daumCafe.items, mode === 'blog' ? TAB_PAGE_SIZE : 8);
    const mergedBlog = rankMergedDocuments(q, naverBlog.items, daumBlogCafe, {
        maxCount: mode === 'blog' ? TAB_PAGE_SIZE : 8,
        sort
    });
    const scoredEncyc = attachSnsAndScore(q, naverEncyc.items);
    const scoredNews = mergeAndRankNews(q, googleNewsRss.items, naverNews.items, {
        mode,
        sort,
        maxCount: mode === 'wikiNews' ? TAB_PAGE_SIZE : 8
    });

    await Promise.all([
        enrichSearchItemsWithMeta(mergedWeb, { quickFetchMax: 4, quickBudgetMs: 800 }),
        enrichSearchItemsWithMeta(mergedBlog, { quickFetchMax: 2, quickBudgetMs: 600 })
    ]);
    if (page === 1) {
        enqueueSearchAutoLearn(q, [...mergedWeb.slice(0, 2), ...mergedBlog.slice(0, 1)]);
    }

    const webMeta = {
        total: Math.max(naverWeb.meta.total || 0, daumWeb.meta.total || 0, mergedWeb.length),
        page,
        display: mode === 'web' ? TAB_PAGE_SIZE : 8,
        totalPages: Math.max(naverWeb.meta.totalPages || 0, daumWeb.meta.totalPages || 0),
        hasMore: Boolean(naverWeb.meta.hasMore || daumWeb.meta.hasMore)
    };
    const blogMeta = {
        total: (naverBlog.meta.total || 0) + (daumBlog.meta.total || 0) + (daumCafe.meta.total || 0),
        page,
        display: mode === 'blog' ? TAB_PAGE_SIZE : 8,
        totalPages: Math.max(naverBlog.meta.totalPages || 0, daumBlog.meta.totalPages || 0, daumCafe.meta.totalPages || 0),
        hasMore: Boolean(naverBlog.meta.hasMore || daumBlog.meta.hasMore || daumCafe.meta.hasMore)
    };
    const newsMeta = {
        total: Math.max(naverNews.meta.total || 0, scoredNews.length),
        page,
        display: mode === 'wikiNews' ? TAB_PAGE_SIZE : 8,
        totalPages: Math.max(naverNews.meta.totalPages || 0, scoredNews.length > 0 ? 1 : 0),
        hasMore: Boolean(naverNews.meta.hasMore)
    };

    return {
        configured: {
            wikipedia: true,
            naver: isNaverConfigured(),
            daum: isDaumConfigured(),
            google: isGoogleConfigured(),
            googleNewsRss: true
        },
        toggles: { ...engineToggles },
        page,
        sort,
        wikipedia,
        images: daumImage,
        sns,
        naver: {
            web: mergedWeb,
            blog: mergedBlog,
            encyc: scoredEncyc,
            news: scoredNews,
            local: naverLocal.items,
            extras: naverExtras,
            meta: {
                web: webMeta,
                blog: blogMeta,
                encyc: naverEncyc.meta,
                news: newsMeta,
                local: naverLocal.meta
            }
        },
        google
    };
}

function clearAllExternalCaches() {
    const baseCleared = clearExternalCache();
    const rssCleared = clearGoogleNewsRssCache();
    return (Number(baseCleared) || 0) + (Number(rssCleared) || 0);
}

module.exports = {
    searchExternal,
    getSearchEngineStatus,
    setEngineToggle,
    setNaverSubApi,
    removeNaverSubApi,
    clearExternalCache: clearAllExternalCaches,
    isExternalSuggestEnabled,
    isEngineEnabled,
    incrementUsage
};
