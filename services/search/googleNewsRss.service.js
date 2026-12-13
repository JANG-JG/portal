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

const MAJOR_PRESS_PATTERN = /(연합뉴스|뉴시스|뉴스1|KBS|MBC|SBS|YTN|JTBC|MBN|채널A|TV조선|조선일보|중앙일보|동아일보|한겨레|경향신문|한국일보|서울신문|국민일보|세계일보|매일경제|한국경제|서울경제|머니투데이|이데일리|파이낸셜뉴스|아시아경제|헤럴드경제|지디넷코리아|전자신문|디지털타임스|블로터)/i;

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
            description: source ? `${source} · 구글 뉴스 주요 보도` : '구글 뉴스 주요 보도',
            link,
            domain,
            source: source || '구글 뉴스',
            date,
            publishedAtMs,
            sourceRank: items.length,
            provider: 'google_news_rss'
        });

        if (items.length >= maxItems) break;
    }

    // 구글 뉴스 RSS가 제공하는 주요 뉴스(관련도·중요도) 원본 순서를 그대로 보존
    return items;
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
    if (ageHours <= 24) return 18;
    if (ageHours <= 72) return 14;
    if (ageHours <= 24 * 7) return 9;
    if (ageHours <= 24 * 14) return 3;
    if (ageHours <= 24 * 30) return 0;
    if (ageHours <= 24 * 180) return -12;
    if (ageHours <= 24 * 365) return -24;
    return -34;
}

function normalizeInternalNewsItem(n, idx) {
    if (!n || !n.title) return null;
    const rawLink = n.link ? sanitizeSafeUrl(n.link) : '/go/news';
    const safeLink = rawLink || '/go/news';
    const rawDate = n.published_at || n.date || '';
    const pubMs = parseDateMs(rawDate);
    return {
        title: String(n.title).trim(),
        description: String(n.summary || '').trim().slice(0, 160),
        link: safeLink,
        domain: extractCleanDomain(safeLink) || 'newsroom',
        source: String(n.media_name || 'JG 뉴스룸').trim(),
        tag: String(n.category_name || '').trim(),
        date: pubMs ? formatKstDateTime(pubMs) : String(n.date || '').trim(),
        publishedAtMs: pubMs,
        sourceRank: idx,
        provider: 'newsroom',
        isNewsroom: true
    };
}

/**
 * 구글 뉴스 RSS + 네이버 뉴스 API (+ 뉴스룸) 중복 제거 및 주요 뉴스순+최신성 결합 정렬
 */
function mergeAndRankNews(query, googleItems = [], naverItems = [], options = {}) {
    const sort = options.sort === 'date' ? 'date' : 'relevance';
    const maxCount = Math.max(1, Math.min(30, parseInt(options.maxCount, 10) || 15));
    const internalItems = Array.isArray(options.internalItems) ? options.internalItems : [];

    const byHeadline = new Map();
    const seenLinks = new Set();

    const ingest = (rawItem, rankIdx, defaultProvider) => {
        if (!rawItem || !rawItem.title || !rawItem.link) return;
        const safeLink = rawItem.link === '/go/news' ? '/go/news' : sanitizeSafeUrl(rawItem.link);
        if (!safeLink) return;
        if (safeLink !== '/go/news' && seenLinks.has(safeLink)) return;

        const headlineKey = normalizeHeadlineKey(rawItem.title);
        if (!headlineKey) return;

        const pubMs = Number(rawItem.publishedAtMs) || parseDateMs(rawItem.date || rawItem.pubDate || '');
        const provider = rawItem.provider || defaultProvider;
        const sourceRank = Number.isFinite(rawItem.sourceRank) ? rawItem.sourceRank : rankIdx;
        const item = {
            ...rawItem,
            link: safeLink,
            provider,
            sourceRank,
            publishedAtMs: pubMs,
            isNewsroom: Boolean(rawItem.isNewsroom || provider === 'newsroom')
        };
        const snsInfo = detectSnsSource(safeLink);
        if (snsInfo) item.sns = snsInfo;

        const existing = byHeadline.get(headlineKey);
        if (!existing) {
            if (safeLink !== '/go/news') seenLinks.add(safeLink);
            byHeadline.set(headlineKey, {
                item,
                ranks: [sourceRank],
                providers: new Set([provider])
            });
            return;
        }

        existing.providers.add(provider);
        existing.ranks.push(sourceRank);
        if (item.isNewsroom) {
            existing.item.isNewsroom = true;
            if (item.tag && !existing.item.tag) existing.item.tag = item.tag;
        }
        // 본문 요약이 풍부한 기사(뉴스룸 요약·네이버 요약)로 설명 보강
        const existingIsGeneric = !existing.item.description || existing.item.description.includes('구글 뉴스 주요 보도');
        if (existingIsGeneric && item.description && !item.description.includes('구글 뉴스 주요 보도') && item.description.length > 20) {
            existing.item.description = item.description;
        }
        if ((!existing.item.source || existing.item.source === '구글 뉴스') && item.source) {
            existing.item.source = item.source;
        }
        if (pubMs > (existing.item.publishedAtMs || 0)) {
            existing.item.publishedAtMs = pubMs;
            if (item.date) existing.item.date = item.date;
        }
    };

    (googleItems || []).forEach((it, idx) => ingest(it, idx, 'google_news_rss'));
    (internalItems || []).forEach((it, idx) => {
        const norm = it && it.provider === 'newsroom' ? it : normalizeInternalNewsItem(it, idx);
        if (norm) ingest(norm, idx, 'newsroom');
    });
    (naverItems || []).forEach((it, idx) => ingest(it, idx, 'naver_news'));

    const merged = Array.from(byHeadline.values()).map(({ item, ranks, providers }) => {
        const baseScore = scoreDocument(query, item, {
            ranks,
            engineCount: providers.size,
            freshIntent: false
        });
        const recencyAdj = computeNewsRecencyAdjustment(item.publishedAtMs);
        // 구글 뉴스 RSS 원본 주요 뉴스 순위 가중치 (상위 기사일수록 주요 뉴스)
        const googleTopBoost = providers.has('google_news_rss')
            ? Math.round((50 / (4 + (item.sourceRank || 0))) * 10) / 10
            : 0;
        // 우리 뉴스룸 브리핑 선정 기사 & 주요 언론사 가점
        const newsroomBoost = item.isNewsroom ? 6 : 0;
        const majorPressBoost = MAJOR_PRESS_PATTERN.test(item.source || '') ? 5 : 0;
        // 구글 뉴스 RSS의 짧은 고정 설명 감점(+4) 보정
        const rssDescNeutralizer = item.provider === 'google_news_rss' && item.description.includes('구글 뉴스 주요 보도') ? 4 : 0;

        const relevanceScore = Math.round(
            (baseScore + recencyAdj + googleTopBoost + newsroomBoost + majorPressBoost + rssDescNeutralizer) * 10
        ) / 10;

        return {
            ...item,
            relevanceScore
        };
    });

    if (sort === 'date') {
        merged.sort((a, b) => ((b.publishedAtMs || 0) - (a.publishedAtMs || 0)) || (b.relevanceScore - a.relevanceScore));
    } else {
        // 기본(정확도·주요 뉴스순): 주요 뉴스 중요도 + 검색어 정확도 + 최신성 결합 점수 우선
        merged.sort((a, b) => (b.relevanceScore - a.relevanceScore) || ((b.publishedAtMs || 0) - (a.publishedAtMs || 0)));
    }

    return merged.slice(0, maxCount).map((it) => {
        const clean = { ...it };
        delete clean.publishedAtMs;
        delete clean.sourceRank;
        return clean;
    });
}

/**
 * 이미 병합된 외부 뉴스 목록에 우리 뉴스룸 브리핑 기사를 통합·재랭킹
 */
function mergeNewsroomIntoNews(query, externalNews = [], internalNews = [], options = {}) {
    const googlePart = [];
    const naverPart = [];
    (externalNews || []).forEach((it) => {
        if (!it) return;
        if (it.provider === 'google_news_rss') googlePart.push(it);
        else naverPart.push(it);
    });
    return mergeAndRankNews(query, googlePart, naverPart, {
        ...options,
        internalItems: internalNews || []
    });
}

module.exports = {
    fetchGoogleNewsRss,
    mergeAndRankNews,
    mergeNewsroomIntoNews,
    clearGoogleNewsRssCache
};
