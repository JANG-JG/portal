/**
 * 🌐 JG 포털 - 실시간 이슈 수집·파싱·분류 헬퍼 (trendingCollector.service.js)
 * - 구글 트렌드 코리아 RSS 수집/파싱
 * - 뉴스룸(newsDb) 실시간 랭킹 & 오늘 기사 조회·매칭·폴백 이슈 생성
 * - 분야 자동 분류, HTML 엔티티 정제, 안전 URL 검증
 */

const axios = require('axios');
const { newsDb } = require('../db');

const EXTERNAL_RSS_URLS = [
    'https://trends.google.co.kr/trending/rss?geo=KR',
    'https://trends.google.com/trending/rss?geo=KR'
];
const EXTERNAL_TIMEOUT_MS = 4500;

const STOPWORDS = new Set([
    '단독', '속보', '종합', '포토', '영상', '인터뷰', '현장', '카드뉴스', '사설', '칼럼',
    '오늘', '내일', '어제', '올해', '내년', '최근', '결국', '다시', '어쩌다', '무슨',
    '어디', '누구', '어떻게', '논란', '파문', '주목', '충격', '눈길', '화제', '비상',
    '경고', '우려', '기대', '전망', '발표', '확인', '공개', '시작', '진행', '예정',
    '가능', '이유', '배경', '원인', '기자', '뉴스', '관련', '대한', '통해', '위해',
    '라며', '밝혀', '이후', '가장', '모두', '연속', '돌파', '기록', '도달', '출시',
    '도입', '상황', '결과', '영향', '직면', '최고', '최대', '진짜', '알고보니'
]);

const CATEGORY_RULES = [
    { label: '경제', re: /(코스피|코스닥|주가|증시|환율|달러|금리|삼성전자|SK하이닉스|반도체|부동산|아파트|투기|물가|수출|무역|비트코인|코인|나스닥|연준|한은|은행|배당|실적|영업이익|관세|유가|ETF|상장|채권|투자|경기침체|임금|가계부채)/i },
    { label: 'IT·과학', re: /(AI|인공지능|챗GPT|오픈AI|구글|애플|아이폰|갤럭시|네이버|카카오|테슬라|엔비디아|우주|로봇|자율주행|해킹|보안|앱|스마트폰|클라우드|통신|KT|SKT|LG전자|양자|배터리|전기차|광통신|데이터센터)/i },
    { label: '국제', re: /(미국|트럼프|백악관|G20|중국|일본|러시아|우크라이나|이스라엘|중동|유럽|EU|북한|김정은|정상회담|UN|나토|NATO|대만|이란|가자|주한미군|외교|밴스|세르비아|해외|글로벌)/i },
    { label: '정치·사회', re: /(대통령|국회|정부|여당|야당|민주당|국민의힘|장관|의원|검찰|경찰|법원|재판|헌재|탄핵|특검|선거|정책|예산|법안|파업|화재|지진|태풍|폭설|습설|폭염|우박|기후|미세먼지|사고|사건|살해|검거|구속|수능|정시|사퇴|실형|선동|엄벌|의혹|스폰서)/i },
    { label: '스포츠', re: /(손흥민|이강인|김민재|오타니|류현진|이정후|김하성|축구|야구|농구|배구|골프|올림픽|월드컵|KBO|K리그|EPL|MLB|NBA|UFC|토트넘|바이에른|PSG|우승|득점|경기|감독|선수|세이커스|프로농구|프로야구)/i },
    { label: '연예', re: /(드라마|영화|배우|가수|아이돌|콘서트|앨범|컴백|결혼|열애|이혼|예능|넷플릭스|방송|시청률|BTS|블랙핑크|뉴진스|아이브|에스파|임영웅|유재석|오징어게임|김종국|연예|다이어트|비주얼)/i }
];

function getTodayKst() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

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

function sanitizeSafeUrl(url) {
    const u = String(url || '').trim();
    if (u.startsWith('https://') || u.startsWith('http://') || u.startsWith('/')) {
        return u;
    }
    return '';
}

function classifyCategory(text, fallback = '이슈') {
    const combined = String(text || '');
    for (const rule of CATEGORY_RULES) {
        if (rule.re.test(combined)) return rule.label;
    }
    if (fallback && fallback !== '전체' && fallback !== '기타') {
        if (/연예/i.test(fallback)) return '연예';
        if (/스포츠/i.test(fallback)) return '스포츠';
        if (/경제|증권|금융/i.test(fallback)) return '경제';
        if (/IT|과학|테크/i.test(fallback)) return 'IT·과학';
        if (/국제|세계/i.test(fallback)) return '국제';
        if (/정치|사회/i.test(fallback)) return '정치·사회';
    }
    return '이슈';
}

function extractXmlTag(block, tagName) {
    const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = block.match(re);
    return m ? decodeHtmlEntities(m[1]) : '';
}

function parseGoogleTrendsRss(xmlText) {
    const results = [];
    const itemMatches = String(xmlText || '').match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
    for (const block of itemMatches) {
        const keyword = extractXmlTag(block, 'title');
        if (!keyword || keyword.length < 2) continue;
        const traffic = extractXmlTag(block, 'ht:approx_traffic');
        const newsBlocks = block.match(/<ht:news_item\b[^>]*>[\s\S]*?<\/ht:news_item>/gi) || [];
        const articles = [];
        for (const nb of newsBlocks.slice(0, 3)) {
            const title = extractXmlTag(nb, 'ht:news_item_title');
            const link = sanitizeSafeUrl(extractXmlTag(nb, 'ht:news_item_url'));
            const media = extractXmlTag(nb, 'ht:news_item_source');
            const snippet = extractXmlTag(nb, 'ht:news_item_snippet');
            if (title) {
                articles.push({ title, link, media: media || '뉴스', summary: snippet, publishedAt: '' });
            }
        }
        results.push({ keyword, traffic, source: 'trends', articles });
        if (results.length >= 20) break;
    }
    return results;
}

async function fetchExternalTrends(enabled) {
    if (!enabled) return { ok: false, items: [], error: 'disabled' };
    let lastErr = '';
    for (const url of EXTERNAL_RSS_URLS) {
        try {
            const res = await axios.get(url, {
                timeout: EXTERNAL_TIMEOUT_MS,
                responseType: 'text',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (compatible; JGPortalTrendBot/1.0)',
                    'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
                }
            });
            if (res.status === 200 && typeof res.data === 'string' && res.data.includes('<item')) {
                const parsed = parseGoogleTrendsRss(res.data);
                if (parsed.length > 0) return { ok: true, items: parsed, error: '' };
            }
        } catch (e) {
            lastErr = e && e.message ? e.message.slice(0, 120) : 'fetch_error';
        }
    }
    return { ok: false, items: [], error: lastErr || 'empty_rss' };
}

function queryNewsDb(sql, params = []) {
    return new Promise((resolve) => {
        if (!newsDb) return resolve([]);
        newsDb.all(sql, params, (err, rows) => {
            if (err || !Array.isArray(rows)) return resolve([]);
            resolve(rows);
        });
    });
}

async function fetchNewsRoomPool() {
    const today = getTodayKst();
    const [rankings, todayArticles] = await Promise.all([
        queryNewsDb(
            `SELECT rank, title, link, media_name, summary, category, updated_at
             FROM portal_ranking
             ORDER BY CASE category WHEN 'all' THEN 0 WHEN 'ent' THEN 1 ELSE 2 END, rank ASC
             LIMIT 45`
        ),
        queryNewsDb(
            `SELECT a.id, a.title, a.link, a.media_name, a.summary, a.published_at, c.name AS category_name
             FROM articles a
             LEFT JOIN categories c ON a.category_id = c.id
             WHERE a.briefing_date = ?
             ORDER BY a.id DESC
             LIMIT 160`,
            [today]
        )
    ]);

    let articles = todayArticles;
    if (articles.length < 15) {
        articles = await queryNewsDb(
            `SELECT a.id, a.title, a.link, a.media_name, a.summary, a.published_at, c.name AS category_name
             FROM articles a
             LEFT JOIN categories c ON a.category_id = c.id
             ORDER BY a.id DESC
             LIMIT 120`
        );
    }
    return { rankings, articles };
}

function matchArticlesForKeyword(keyword, poolArticles, existingArticles = []) {
    const out = [];
    const seenTitle = new Set();
    const pushArt = (a) => {
        const t = decodeHtmlEntities(a.title);
        if (!t) return;
        const norm = t.replace(/\s+/g, '').slice(0, 28);
        if (seenTitle.has(norm)) return;
        seenTitle.add(norm);
        out.push({
            title: t,
            link: sanitizeSafeUrl(a.link),
            media: decodeHtmlEntities(a.media || a.media_name || '뉴스'),
            summary: decodeHtmlEntities(a.summary || ''),
            publishedAt: a.publishedAt || a.published_at || ''
        });
    };

    const tokens = String(keyword || '').toLowerCase().split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2);
    const fullLower = String(keyword || '').toLowerCase();

    for (const art of poolArticles) {
        const titleLower = String(art.title || '').toLowerCase();
        const hit = titleLower.includes(fullLower) ||
            (tokens.length >= 2 && tokens.filter((t) => titleLower.includes(t)).length >= 2) ||
            (tokens.length === 1 && titleLower.includes(tokens[0]));
        if (hit) {
            pushArt(art);
            if (out.length >= 3) break;
        }
    }
    for (const art of existingArticles) {
        if (out.length >= 3) break;
        pushArt(art);
    }
    return out.slice(0, 3);
}

const MULTI_PARTICLE_RE = /(에서는|으로는|에서도|로부터|부터|까지|에서|으로|에게|한테|처럼|보다|마다|밖에|조차|마저)$/;
const SINGLE_PARTICLE_RE = /(은|는|이|가|을|를|에|의|도|로|와|과|엔|서|선)$/;
const WEAK_FRAGMENT_RE = /(맞아|휘둘러|꺼내|담다|바꾸는|시름하는|울린|꺾는다|날아갔다|숨져|해야|없어|있는가|됐다|했다|한다|된다|이다|라며|라고|에서|으로)$/;
const NUM_UNIT_RE = /^\d+(명|건|시간|분|초|일|월|년|세|대|억|만|천|원|cm|㎝|km|%|배|회|위|차|호|곳|개|뷰|만뷰)?$/i;

function stripKoreanParticle(word) {
    if (!word || word.length < 3) return word;
    let stem = word;
    if (MULTI_PARTICLE_RE.test(stem)) {
        const next = stem.replace(MULTI_PARTICLE_RE, '');
        if (next.length >= 2) stem = next;
    } else if (SINGLE_PARTICLE_RE.test(stem)) {
        const next = stem.replace(SINGLE_PARTICLE_RE, '');
        if (next.length >= 2) stem = next;
    }
    return stem;
}

function extractCleanIssueKeyword(title) {
    const clean = decodeHtmlEntities(title)
        .replace(/\[.*?\]|\(.*?\)|【.*?】|['"‘’“”·…!?—–]/g, ' ')
        .trim();
    const rawTokens = (clean.match(/[가-힣A-Za-z0-9]{2,}/g) || [])
        .map((w) => stripKoreanParticle(w))
        .filter((w) => w.length >= 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

    const strongTokens = rawTokens.filter((w) => !NUM_UNIT_RE.test(w) && !WEAK_FRAGMENT_RE.test(w));
    const picked = strongTokens.length >= 2 ? strongTokens : rawTokens;

    if (picked.length >= 3 && (picked[0].length <= 3 && picked[1].length <= 3)) {
        return `${picked[0]} ${picked[1]} ${picked[2]}`.slice(0, 20);
    }
    if (picked.length >= 2) return `${picked[0]} ${picked[1]}`.slice(0, 20);
    if (picked.length === 1) return picked[0].slice(0, 20);
    return clean.slice(0, 18);
}

function extractCleanDisplayTitle(title) {
    let text = decodeHtmlEntities(title || '')
        .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ')
        .replace(/^\s*['"‘’“”][^'"‘’“”]{2,14}['"‘’“”]\s+/, '')
        .trim();
    if (!text) return '';

    const segments = text
        .split(/\s*(?:…|\.{2,}|‥|—|–|\s-\s|\s\|\s)\s*/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4);
    if (segments.length > 0) {
        text = segments[0];
        if (text.length < 9 && segments.length > 1) {
            text = `${text} ${segments[1]}`;
        }
    }

    text = text
        .replace(/['"‘’“”`]/g, '')
        .replace(/\s*[,·]\s*/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/[?!.]+$/, '')
        .trim();

    if (text.length <= 28) return text;
    const words = text.split(' ');
    let out = '';
    for (const w of words) {
        const next = out ? `${out} ${w}` : w;
        if (next.length > 28) break;
        out = next;
    }
    return (out.length >= 6 ? out : text.slice(0, 28).trim()).replace(/\s+(등|및|와|과|의|에)$/, '').trim();
}

function buildInternalFallbackIssues(rankings, articles, isExcludedFn) {
    const out = [];
    const seen = new Set();

    const freq = new Map();
    for (const art of articles) {
        const clean = decodeHtmlEntities(art.title).replace(/\[.*?\]|\(.*?\)/g, ' ');
        const tokens = new Set(
            (clean.match(/[가-힣A-Za-z0-9]{2,}/g) || [])
                .filter((w) => !STOPWORDS.has(w) && !/^\d+$/.test(w))
        );
        tokens.forEach((tok) => freq.set(tok, (freq.get(tok) || 0) + 1));
    }
    const hotWords = [...freq.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16);

    for (const [kw, cnt] of hotWords) {
        const key = kw.toLowerCase();
        if (seen.has(key) || isExcludedFn(kw)) continue;
        const matched = matchArticlesForKeyword(kw, articles, []);
        if (!matched.length) continue;
        seen.add(key);
        out.push({
            keyword: kw,
            source: 'newsroom',
            traffic: `뉴스 ${cnt}건`,
            category: classifyCategory(`${kw} ${matched[0].title}`, matched[0].category_name),
            articles: matched
        });
    }

    for (const r of rankings) {
        if (out.length >= 18) break;
        const title = decodeHtmlEntities(r.title);
        if (!title || isExcludedFn(title)) continue;
        const kw = extractCleanIssueKeyword(title);
        const key = kw.toLowerCase();
        if (!kw || seen.has(key) || isExcludedFn(kw)) continue;
        seen.add(key);
        const matched = matchArticlesForKeyword(kw, articles, [r]);
        out.push({
            keyword: kw,
            source: 'ranking',
            traffic: r.rank ? `랭킹 ${r.rank}위` : '',
            category: classifyCategory(`${kw} ${title}`, r.category),
            articles: matched.length ? matched : [{
                title,
                link: sanitizeSafeUrl(r.link),
                media: decodeHtmlEntities(r.media_name || '뉴스'),
                summary: decodeHtmlEntities(r.summary || ''),
                publishedAt: r.updated_at || ''
            }]
        });
    }
    return out;
}

function buildInstantSummary(keyword, articles) {
    for (const a of articles || []) {
        const s = decodeHtmlEntities(a.summary);
        if (s && s.length >= 24) {
            return s.length > 140 ? `${s.slice(0, 137)}...` : s;
        }
    }
    if (articles && articles.length > 0) {
        const lead = articles[0];
        const mediaPrefix = lead.media ? `[${lead.media}] ` : '';
        return `${mediaPrefix}${lead.title}`;
    }
    return `'${keyword}' 관련 최신 뉴스와 반응을 통합검색에서 바로 확인할 수 있습니다.`;
}

module.exports = {
    STOPWORDS,
    decodeHtmlEntities,
    sanitizeSafeUrl,
    classifyCategory,
    extractCleanIssueKeyword,
    extractCleanDisplayTitle,
    fetchExternalTrends,
    fetchNewsRoomPool,
    matchArticlesForKeyword,
    buildInternalFallbackIssues,
    buildInstantSummary
};
