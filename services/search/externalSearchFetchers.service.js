/**
 * 🌐 JG 통합 검색 - 외부 검색 API 개별 호출기 유틸 (externalSearchFetchers.service.js)
 * - externalSearch.service.js에서 분리된 위키백과·네이버·구글·SNS 온디맨드 페처
 */

const axios = require('axios');
const {
    GOOGLE_DAILY_SAFE_LIMIT,
    incrementUsage,
    getTodayUsageMap,
    getCache,
    setCache,
    isGoogleConfigured,
    isSubApiAuthBlocked,
    markSubApiAuthBlocked,
    getEngineToggles,
    isSubApiEnabled
} = require('./externalSearchState.service');
const {
    fetchDaumEndpoint,
    emptyDaumBucket
} = require('./daumSearch.service');
const { enrichSearchItemsWithMeta } = require('./webBotScheduler.service');
const {
    rankMergedDocuments,
    detectSnsSource
} = require('./searchRanker.service');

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

module.exports = {
    TAB_PAGE_SIZE,
    MAX_NAVER_PAGE,
    stripHtmlTags,
    formatSearchDate,
    extractCleanDomain,
    fetchWikipediaSummary,
    emptyNaverBucket,
    fetchNaverEndpoint,
    fetchGoogleSearch,
    fetchSnsOnDemand
};
