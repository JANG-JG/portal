/**
 * 🌐 JG 통합 검색 - 외부 검색 API 어댑터 & 쿼터 가드 (externalSearch.service.js)
 * - 위키백과 REST API (무키 즉시 활성)
 * - 네이버 오픈 API (웹·블로그·백과·뉴스·지역맛집, 일 25,000건 무료)
 * - 구글 Custom Search JSON API (영문/구글웹 탭 전용 · 일 90건 안전 차단)
 * - 15분 결과 캐시 + portal.db 일일 호출량 집계 + 관리자 ON/OFF 제어
 */

const {
    ensureExternalSchema,
    incrementUsage,
    isNaverConfigured,
    isGoogleConfigured,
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
    attachSnsAndScore
} = require('./searchRanker.service');
const {
    fetchGoogleNewsRss,
    mergeAndRankNews,
    clearGoogleNewsRssCache
} = require('./googleNewsRss.service');
const {
    TAB_PAGE_SIZE,
    MAX_NAVER_PAGE,
    fetchWikipediaSummary,
    emptyNaverBucket,
    fetchNaverEndpoint,
    fetchGoogleSearch,
    fetchSnsOnDemand
} = require('./externalSearchFetchers.service');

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
