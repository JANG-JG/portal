/**
 * 🔥 JG 포털 - 실시간 이슈 하이브리드 수집·잡음필터·중요도 랭커 (trendingRanker.service.js)
 * - 구글 뉴스 한국 주요 헤드라인 RSS 수집
 * - 구글 트렌드 잡음(게임 패치·영어 전용 기사·저트래픽 단발어) 필터링
 * - 뉴스룸(랭킹·다수 보도) + 구글 뉴스 + 검증된 구글 트렌드 교차 병합 및 중요도 스코어링
 * - 전체 TOP 10 + 5개 주요 카테고리별 전용 풀 생성
 */

const axios = require('axios');
const {
    decodeHtmlEntities,
    sanitizeSafeUrl,
    classifyCategory,
    matchArticlesForKeyword,
    extractCleanIssueKeyword,
    STOPWORDS
} = require('./trendingCollector.service');

const GOOGLE_NEWS_TOP_URL = 'https://news.google.com/rss?hl=ko&gl=KR&ceid=KR:ko';
const GOOGLE_NEWS_TIMEOUT_MS = 3800;
const GOOGLE_NEWS_MAX_BYTES = 2 * 1024 * 1024;

const CATEGORY_TABS = ['전체', '정치·사회', '경제', 'IT·과학', '국제', '스포츠·연예'];
const FILTER_CATEGORIES = ['정치·사회', '경제', 'IT·과학', '국제', '스포츠·연예'];

const MAJOR_PRESS_RE = /(연합뉴스|뉴스1|뉴시스|KBS|MBC|SBS|JTBC|YTN|MBN|TV조선|채널A|조선일보|중앙일보|동아일보|한겨레|경향신문|한국일보|서울신문|국민일보|세계일보|매일경제|한국경제|서울경제|머니투데이|이데일리|파이낸셜뉴스|헤럴드경제|아시아경제|지디넷|전자신문)/i;

const NOISE_KEYWORD_RE = /(핫픽스|hotfix|패치\s?노트|patch\s?notes|업데이트\s?내역|티어표|공략|쿠폰\s?코드|리딤\s?코드|로또\s?\d*회|연금복권|오늘\s?날씨|내일\s?날씨|주간\s?날씨|운세|띠별\s?운세|사전예약)/i;
const GENERIC_SINGLE_NOUN_RE = /^(형사|민사|행정|사건|사고|이슈|뉴스|속보|단독|날씨|오늘|내일|어제|주말|방송|영화|드라마|경기|선수|감독|출시|공개|발표|논란|충격|화제)$/;

function hasKoreanText(text) {
    return /[가-힣]/.test(String(text || ''));
}

function mapToFilterCategory(cat) {
    const c = String(cat || '').trim();
    if (c === '스포츠' || c === '연예' || c === '스포츠·연예') return '스포츠·연예';
    if (FILTER_CATEGORIES.includes(c)) return c;
    return '기타';
}

function parseTrafficNumber(trafficStr) {
    const raw = String(trafficStr || '').replace(/,/g, '').trim();
    if (!raw) return 0;
    const manMatch = raw.match(/(\d+(?:\.\d+)?)\s*만/);
    if (manMatch) return Math.round(parseFloat(manMatch[1]) * 10000);
    const kMatch = raw.match(/(\d+(?:\.\d+)?)\s*k/i);
    if (kMatch) return Math.round(parseFloat(kMatch[1]) * 1000);
    const numMatch = raw.match(/(\d+)/);
    return numMatch ? parseInt(numMatch[1], 10) : 0;
}

function extractXmlTag(block, tagName) {
    const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = block.match(re);
    return m ? decodeHtmlEntities(m[1]) : '';
}

function stripTrailingMedia(title, media) {
    let clean = String(title || '').trim();
    if (media) {
        const escaped = media.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        clean = clean.replace(new RegExp(`\\s*[-–—|]\\s*${escaped}\\s*$`, 'i'), '').trim();
    }
    clean = clean.replace(/\s+-\s+[가-힣A-Za-z0-9.\s]{2,20}$/, '').trim();
    return clean || String(title || '').trim();
}

function extractHeadlineKeyword(title) {
    const base = extractCleanIssueKeyword(title);
    if (base && base.length >= 2) return base;
    return String(title || '').slice(0, 18).trim();
}

function parseGoogleNewsTopRss(xmlText) {
    const results = [];
    const blocks = String(xmlText || '').match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
    for (const block of blocks) {
        const rawTitle = extractXmlTag(block, 'title');
        const media = extractXmlTag(block, 'source') || '구글뉴스';
        const title = stripTrailingMedia(rawTitle, media);
        const link = sanitizeSafeUrl(extractXmlTag(block, 'link'));
        const pubDate = extractXmlTag(block, 'pubDate');
        if (!title || title.length < 6 || !hasKoreanText(title)) continue;

        const keyword = extractHeadlineKeyword(title);
        if (!keyword || keyword.length < 2) continue;

        results.push({
            keyword,
            title,
            link,
            media,
            publishedAt: pubDate,
            rankIndex: results.length
        });
        if (results.length >= 36) break;
    }
    return results;
}

async function fetchGoogleNewsTopStories(enabled) {
    if (!enabled) return { ok: false, items: [], error: 'disabled' };
    try {
        const res = await axios.get(GOOGLE_NEWS_TOP_URL, {
            timeout: GOOGLE_NEWS_TIMEOUT_MS,
            maxContentLength: GOOGLE_NEWS_MAX_BYTES,
            responseType: 'text',
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; JGPortalTrendBot/1.0)',
                'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
            }
        });
        if (res.status === 200 && typeof res.data === 'string' && res.data.includes('<item')) {
            const items = parseGoogleNewsTopRss(res.data);
            if (items.length > 0) return { ok: true, items, error: '' };
        }
        return { ok: false, items: [], error: 'empty_rss' };
    } catch (e) {
        return { ok: false, items: [], error: e && e.message ? e.message.slice(0, 100) : 'fetch_error' };
    }
}

function isNoisyTrendCandidate(trendItem, matchedArts, hasNewsroomMatch) {
    const kw = String(trendItem.keyword || '').trim();
    if (!kw || kw.length < 2) return true;
    if (NOISE_KEYWORD_RE.test(kw)) return true;

    const leadTitle = matchedArts[0]?.title || '';
    if (leadTitle && NOISE_KEYWORD_RE.test(leadTitle)) return true;

    const trafficNum = parseTrafficNumber(trendItem.traffic);
    const hasKoreanArticle = matchedArts.some((a) => hasKoreanText(a.title));

    // 한국어 뉴스 기사 뒷받침이 전혀 없으면(영어 게임 패치/해외 중계 등) 제외
    if (!hasKoreanArticle && !hasNewsroomMatch) return true;

    // 너무 모호한 2글자 일반명사 + 낮은 검색량('형사 100+' 등) 제외
    if (GENERIC_SINGLE_NOUN_RE.test(kw) && trafficNum < 1000 && !hasNewsroomMatch) return true;

    // 검색량이 500 미만이고 뉴스룸 보도에도 없으면 단발성 노이즈로 제외
    if (trafficNum > 0 && trafficNum < 500 && !hasNewsroomMatch && matchedArts.length < 2) return true;

    return false;
}

function tokenizeForSimilarity(text) {
    const clean = decodeHtmlEntities(text).toLowerCase().replace(/[^\w가-힣\s]/g, ' ');
    return new Set(
        (clean.match(/[가-힣a-z0-9]{2,}/g) || [])
            .filter((t) => !STOPWORDS.has(t) && !/^\d+$/.test(t))
    );
}

function isSimilarCandidate(a, b) {
    if (a.normKey === b.normKey) return true;
    if (a.normKey.length >= 3 && b.normKey.length >= 3) {
        if (a.normKey.includes(b.normKey) || b.normKey.includes(a.normKey)) return true;
    }
    let kwOverlap = 0;
    for (const tok of a.kwTokens) {
        if (b.kwTokens.has(tok)) {
            kwOverlap += 1;
            if (tok.length >= 3 && (a.kwTokens.size === 1 || b.kwTokens.size === 1)) return true;
        }
    }
    if (kwOverlap >= 2) return true;

    let headOverlap = 0;
    for (const tok of a.headTokens) {
        if (b.headTokens.has(tok)) headOverlap += 1;
    }
    return headOverlap >= 3;
}

function mergeArticles(existing, incoming) {
    const out = [];
    const seen = new Set();
    for (const art of [...(existing || []), ...(incoming || [])]) {
        const t = decodeHtmlEntities(art.title);
        if (!t) continue;
        const key = t.replace(/\s+/g, '').slice(0, 26);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            title: t,
            link: sanitizeSafeUrl(art.link),
            media: decodeHtmlEntities(art.media || art.media_name || '뉴스'),
            summary: decodeHtmlEntities(art.summary || ''),
            publishedAt: art.publishedAt || art.published_at || ''
        });
        if (out.length >= 3) break;
    }
    return out;
}

function computePressBonus(articles) {
    if (!Array.isArray(articles) || !articles.length) return 0;
    const majorCount = articles.filter((a) => MAJOR_PRESS_RE.test(a.media || '')).length;
    return majorCount >= 2 ? 10 : (majorCount === 1 ? 6 : 0);
}

function buildRankedTrendingPool({
    extTrends = [],
    googleNewsItems = [],
    newsPool = { rankings: [], articles: [] },
    isExcludedFn = () => false,
    topLimit = 10,
    perCategoryLimit = 10
}) {
    const rawCandidates = [];

    const pushCandidate = (cand) => {
        const kw = String(cand.keyword || '').trim();
        if (!kw || kw.length < 2) return;
        if (isExcludedFn(kw)) return;
        const leadTitle = cand.articles?.[0]?.title || '';
        if (leadTitle && isExcludedFn(leadTitle)) return;

        const normKey = kw.toLowerCase().replace(/\s+/g, '');
        rawCandidates.push({
            ...cand,
            keyword: kw,
            normKey,
            kwTokens: tokenizeForSimilarity(kw),
            headTokens: tokenizeForSimilarity(`${kw} ${leadTitle}`),
            sources: new Set([cand.source])
        });
    };

    // 1. 구글 뉴스 한국 주요 헤드라인 (실시간 주요 시사·경제·국제·IT 중심축)
    for (const g of googleNewsItems) {
        const matched = matchArticlesForKeyword(g.keyword, newsPool.articles, [{
            title: g.title,
            link: g.link,
            media: g.media,
            summary: '',
            publishedAt: g.publishedAt
        }]);
        const catText = `${g.keyword} ${g.title} ${matched.map((a) => a.title).join(' ')}`;
        const baseScore = Math.max(24, 62 - g.rankIndex * 1.1) + computePressBonus(matched);
        pushCandidate({
            keyword: g.keyword,
            source: 'google_news',
            traffic: '주요 뉴스',
            category: classifyCategory(catText),
            articles: matched,
            score: baseScore
        });
    }

    // 2. 우리 뉴스룸 오늘 기사 다수 보도 클러스터
    const freq = new Map();
    for (const art of newsPool.articles || []) {
        const clean = decodeHtmlEntities(art.title).replace(/\[.*?\]|\(.*?\)/g, ' ');
        const tokens = new Set(
            (clean.match(/[가-힣A-Za-z0-9]{2,}/g) || [])
                .filter((w) => !STOPWORDS.has(w) && !/^\d+$/.test(w) && !GENERIC_SINGLE_NOUN_RE.test(w))
        );
        tokens.forEach((tok) => freq.set(tok, (freq.get(tok) || 0) + 1));
    }
    const hotWords = [...freq.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 24);

    for (const [kw, cnt] of hotWords) {
        const matched = matchArticlesForKeyword(kw, newsPool.articles, []);
        if (!matched.length) continue;
        const catText = `${kw} ${matched.map((a) => a.title).join(' ')}`;
        const baseScore = 46 + Math.min(34, cnt * 7) + computePressBonus(matched);
        pushCandidate({
            keyword: kw,
            source: 'newsroom',
            traffic: `뉴스 ${cnt}건`,
            category: classifyCategory(catText, matched[0].category_name),
            articles: matched,
            score: baseScore
        });
    }

    // 3. 우리 뉴스룸 포털 랭킹
    for (const r of (newsPool.rankings || []).slice(0, 35)) {
        const title = decodeHtmlEntities(r.title);
        if (!title || NOISE_KEYWORD_RE.test(title)) continue;
        const kw = extractCleanIssueKeyword(title);
        if (!kw) continue;
        const matched = matchArticlesForKeyword(kw, newsPool.articles, [r]);
        const arts = matched.length ? matched : [{
            title,
            link: sanitizeSafeUrl(r.link),
            media: decodeHtmlEntities(r.media_name || '뉴스'),
            summary: decodeHtmlEntities(r.summary || ''),
            publishedAt: r.updated_at || ''
        }];
        const rankNum = parseInt(r.rank, 10) || 20;
        const baseScore = Math.max(26, 56 - Math.min(30, rankNum * 1.1)) + computePressBonus(arts);
        pushCandidate({
            keyword: kw,
            source: 'ranking',
            traffic: r.rank ? `랭킹 ${r.rank}위` : '',
            category: classifyCategory(`${kw} ${title}`, r.category),
            articles: arts,
            score: baseScore
        });
    }

    // 4. 구글 트렌드 코리아 RSS (한국어 뉴스 보도 & 잡음 필터 검증 통과 항목만)
    for (const item of extTrends) {
        const newsroomMatches = matchArticlesForKeyword(item.keyword, newsPool.articles, []);
        const matched = matchArticlesForKeyword(item.keyword, newsPool.articles, item.articles);
        if (isNoisyTrendCandidate(item, matched, newsroomMatches.length > 0)) continue;

        const trafficNum = parseTrafficNumber(item.traffic);
        let trafficBonus = 2;
        if (trafficNum >= 10000) trafficBonus = 34;
        else if (trafficNum >= 5000) trafficBonus = 28;
        else if (trafficNum >= 2000) trafficBonus = 22;
        else if (trafficNum >= 1000) trafficBonus = 15;
        else if (trafficNum >= 500) trafficBonus = 8;

        const newsMatchBonus = newsroomMatches.length > 0 ? 12 : 0;
        const catText = `${item.keyword} ${matched.map((a) => a.title).join(' ')}`;
        pushCandidate({
            keyword: item.keyword,
            source: 'trends',
            traffic: item.traffic || '',
            category: classifyCategory(catText),
            articles: matched,
            score: 34 + trafficBonus + newsMatchBonus + computePressBonus(matched)
        });
    }

    // 교차 소스 중복 병합 (점수 높은 후보 기준)
    rawCandidates.sort((a, b) => b.score - a.score);
    const merged = [];
    for (const cand of rawCandidates) {
        const existing = merged.find((m) => isSimilarCandidate(m, cand));
        if (existing) {
            const hadSource = existing.sources.has(cand.source);
            existing.sources.add(cand.source);
            if (!hadSource) {
                const extraSources = Math.min(2, existing.sources.size - 1);
                existing.score = Math.max(existing.score, cand.score) + extraSources * 22;
            } else {
                existing.score += 4;
            }
            existing.articles = mergeArticles(existing.articles, cand.articles);
            // 트렌드 키워드가 더 짧고 명확하면 대표 키워드 유지, 아니면 기존 유지
            if (existing.category === '이슈' && cand.category !== '이슈') {
                existing.category = cand.category;
            }
            if (!existing.traffic && cand.traffic) existing.traffic = cand.traffic;
        } else {
            merged.push(cand);
        }
    }

    merged.sort((a, b) => b.score - a.score);

    const topItems = merged.slice(0, topLimit);
    const categoryItems = {};
    const categoryCounts = {};
    for (const cat of FILTER_CATEGORIES) {
        const list = merged.filter((m) => mapToFilterCategory(m.category) === cat).slice(0, perCategoryLimit);
        categoryItems[cat] = list;
        categoryCounts[cat] = list.length;
    }

    const countBySource = (src) => topItems.filter((it) => it.sources.has(src)).length;
    return {
        topItems,
        categoryItems,
        stats: {
            googleNewsCount: countBySource('google_news'),
            newsroomCount: topItems.filter((it) => it.sources.has('newsroom') || it.sources.has('ranking')).length,
            trendsCount: countBySource('trends'),
            totalPool: merged.length,
            categoryCounts
        }
    };
}

module.exports = {
    CATEGORY_TABS,
    FILTER_CATEGORIES,
    mapToFilterCategory,
    fetchGoogleNewsTopStories,
    buildRankedTrendingPool
};
