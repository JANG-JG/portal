/**
 * 🗞️ JG 통합 검색 - 구글 뉴스 RSS 어댑터 & 최신 뉴스 병합·랭커 (googleNewsRss.service.js)
 * - API 키 없이 구글 뉴스 한국어 RSS(news.google.com/rss/search)에서 실시간 최신 기사 수집
 * - 10분 메모리 캐시 + 2.5~3.2초 타임아웃 + 장애 시 빈 배열 안전 폴백
 * - 기존 네이버 뉴스 API 결과와 제목/URL 중복 제거 후 정확도·최신성 결합 정렬
 */

const axios = require('axios');
const { incrementUsage } = require('./externalSearchState.service');
const {
    scoreDocument,
    detectSnsSource,
    parseDateMs
} = require('./searchRanker.service');

const GOOGLE_NEWS_RSS_URL = 'https://news.google.com/rss/search';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 200;
const rssCache = new Map();

function decodeHtmlEntities(str) {
    if (!str) return '';
    return String(str)
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#(\d+);/g, (_, num) => {
            const code = parseInt(num, 10);
            return Number.isFinite(code) ? String.fromCharCode(code) : '';
        })
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function sanitizeSafeUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (u.startsWith('https://') || u.startsWith('http://')) {
        return u;
    }
    return '';
}

function extractCleanDomain(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
        return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
    } catch (_) {
        return '';
    }
}

function extractXmlTag(block, tagName) {
    const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = block.match(re);
    return m ? decodeHtmlEntities(m[1]) : '';
}

function extractSourceUrl(block) {
    const m = block.match(/<source\b[^>]*url=["']([^"']+)["'][^>]*>/i);
    return m ? sanitizeSafeUrl(decodeHtmlEntities(m[1])) : '';
}

function formatKstDateTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(d);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}.${get('month')}.${get('day')} ${hh}:${get('minute')}`;
}

function stripPublisherSuffix(title, source) {
    const cleanTitle = String(title || '').trim();
    const cleanSource = String(source || '').trim();
    if (!cleanTitle || !cleanSource) return cleanTitle;
    const suffix = ` - ${cleanSource}`;
    if (cleanTitle.endsWith(suffix) && cleanTitle.length > suffix.length + 3) {
        return cleanTitle.slice(0, -suffix.length).trim();
    }
    return cleanTitle;
}

function parseGoogleNewsRss(xmlText, maxItems = 15) {
    const items = [];
    const blocks = String(xmlText || '').match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
    for (const block of blocks) {
        const rawTitle = extractXmlTag(block, 'title');
        const link = sanitizeSafeUrl(extractXmlTag(block, 'link'));
        if (!rawTitle || !link) continue;

        const source = extractXmlTag(block, 'source');
        const sourceUrl = extractSourceUrl(block);
        const title = stripPublisherSuffix(rawTitle, source);
        if (!title) continue;

        const pubDateRaw = extractXmlTag(block, 'pubDate');
        const parsedMs = pubDateRaw ? Date.parse(pubDateRaw) : 0;
        const publishedAtMs = Number.isFinite(parsedMs) ? parsedMs : 0;
        const date = publishedAtMs ? formatKstDateTime(publishedAtMs) : '';
        const domain = extractCleanDomain(sourceUrl) || 'news.google.com';

        items.push({
            title,
            description: source ? `${source} · 구글 뉴스 최신 보도` : '구글 뉴스 최신 보도',
            link,
            domain,
            source: source || '구글 뉴스',
            date,
            publishedAtMs,
            provider: 'google_news_rss'
        });

        if (items.length >= maxItems * 2) break;
    }

    // 최신 발행일 우선 정렬 후 상한 적용
    items.sort((a, b) => (b.publishedAtMs || 0) - (a.publishedAtMs || 0));
    return items.slice(0, maxItems);
}

function getRssCache(key) {
    const entry = rssCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        rssCache.delete(key);
        return null;
    }
    return entry.value;
}

function setRssCache(key, value) {
    if (rssCache.size >= MAX_CACHE_SIZE) {
        const oldestKey = rssCache.keys().next().value;
        if (oldestKey !== undefined) rssCache.delete(oldestKey);
    }
    rssCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

function clearGoogleNewsRssCache() {
    const prev = rssCache.size;
    rssCache.clear();
    return prev;
}

async function fetchGoogleNewsRss(rawQuery, options = {}) {
    const q = String(rawQuery || '').trim();
    const maxItems = Math.max(1, Math.min(20, parseInt(options.maxItems, 10) || 15));
    const timeoutMs = Math.max(1000, Math.min(5000, parseInt(options.timeoutMs, 10) || 2500));

    if (!q) {
        return { items: [], total: 0 };
    }

    const cacheKey = `gnews:${q.toLowerCase()}:${maxItems}`;
    const cached = getRssCache(cacheKey);
    if (cached !== null) return cached;

    try {
        const res = await axios.get(GOOGLE_NEWS_RSS_URL, {
            params: {
                q,
                hl: 'ko',
                gl: 'KR',
                ceid: 'KR:ko'
            },
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; JGPortalSearch/1.0)',
                'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
            },
            timeout: timeoutMs,
            responseType: 'text',
            maxContentLength: 2 * 1024 * 1024
        });
        await incrementUsage('googleNewsRss', false);
        const items = parseGoogleNewsRss(res.data, maxItems);
        const result = { items, total: items.length };
        setRssCache(cacheKey, result);
        return result;
    } catch (_) {
        await incrementUsage('googleNewsRss', true);
        return { items: [], total: 0 };
    }
}

function normalizeHeadlineKey(title) {
    return String(title || '')
        .toLowerCase()
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^\p{L}\p{N}]/gu, '')
        .slice(0, 36);
}

function computeNewsRecencyAdjustment(publishedAtMs) {
    if (!publishedAtMs || !Number.isFinite(publishedAtMs)) return -4;
    const ageHours = Math.max(0, (Date.now() - publishedAtMs) / (1000 * 60 * 60));
    if (ageHours <= 24) return 22;
    if (ageHours <= 72) return 16;
    if (ageHours <= 24 * 7) return 10;
    if (ageHours <= 24 * 14) return 4;
    if (ageHours <= 24 * 30) return 0;
    if (ageHours <= 24 * 180) return -10;
    if (ageHours <= 24 * 365) return -20;
    return -30;
}

/**
 * 구글 뉴스 RSS + 네이버 뉴스 API 결과 중복 제거 및 정확도+최신성 결합 정렬
 */
function mergeAndRankNews(query, googleItems = [], naverItems = [], options = {}) {
    const mode = options.mode || 'all';
    const sort = options.sort === 'date' ? 'date' : 'relevance';
    const maxCount = Math.max(1, Math.min(30, parseInt(options.maxCount, 10) || 15));

    const byHeadline = new Map();
    const seenLinks = new Set();

    const ingest = (rawItem, rankIdx, defaultProvider) => {
        if (!rawItem || !rawItem.title || !rawItem.link) return;
        const safeLink = sanitizeSafeUrl(rawItem.link);
        if (!safeLink || seenLinks.has(safeLink)) return;

        const headlineKey = normalizeHeadlineKey(rawItem.title);
        if (!headlineKey) return;

        const pubMs = Number(rawItem.publishedAtMs) || parseDateMs(rawItem.date || rawItem.pubDate || '');
        const item = {
            ...rawItem,
            link: safeLink,
            provider: rawItem.provider || defaultProvider,
            publishedAtMs: pubMs
        };
        const snsInfo = detectSnsSource(safeLink);
        if (snsInfo) item.sns = snsInfo;

        const existing = byHeadline.get(headlineKey);
        if (!existing) {
            seenLinks.add(safeLink);
            byHeadline.set(headlineKey, { item, rankIdx });
            return;
        }

        // 중복 기사일 경우 더 최신 기사 또는 본문 요약이 풍부한 네이버 기사 우선 보강
        const existingIsGoogle = existing.item.provider === 'google_news_rss';
        const incomingIsNaver = item.provider === 'naver_news';
        if (incomingIsNaver && existingIsGoogle && item.description && item.description.length > 25) {
            existing.item.description = item.description;
            if (!existing.item.source && item.source) existing.item.source = item.source;
        }
        if (pubMs > (existing.item.publishedAtMs || 0)) {
            existing.item.publishedAtMs = pubMs;
            if (item.date) existing.item.date = item.date;
        }
    };

    (googleItems || []).forEach((it, idx) => ingest(it, idx, 'google_news_rss'));
    (naverItems || []).forEach((it, idx) => ingest(it, idx, 'naver_news'));

    const merged = Array.from(byHeadline.values()).map(({ item, rankIdx }) => {
        const baseScore = scoreDocument(query, item, {
            ranks: [rankIdx],
            engineCount: 1,
            freshIntent: false
        });
        const recencyAdj = computeNewsRecencyAdjustment(item.publishedAtMs);
        // 구글 뉴스 RSS의 짧은 고정 설명에 의한 과도한 감점(+4) 보정
        const rssDescNeutralizer = item.provider === 'google_news_rss' ? 4 : 0;
        const relevanceScore = Math.round((baseScore + recencyAdj + rssDescNeutralizer) * 10) / 10;
        return {
            ...item,
            relevanceScore
        };
    });

    if (mode === 'wikiNews' || sort === 'date') {
        merged.sort((a, b) => (b.publishedAtMs || 0) - (a.publishedAtMs || 0) || (b.relevanceScore - a.relevanceScore));
    } else {
        // 통합검색('all') 정확도순: 정확도+최신성 결합 점수 우선, 동점 시 최신 기사 우선
        merged.sort((a, b) => (b.relevanceScore - a.relevanceScore) || ((b.publishedAtMs || 0) - (a.publishedAtMs || 0)));
    }

    return merged.slice(0, maxCount).map((it) => {
        const clean = { ...it };
        delete clean.publishedAtMs;
        return clean;
    });
}

module.exports = {
    fetchGoogleNewsRss,
    mergeAndRankNews,
    clearGoogleNewsRssCache
};
