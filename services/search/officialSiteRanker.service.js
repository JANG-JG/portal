/**
 * 🏛️ JG 통합 검색 - 공식 사이트 판별 및 최상단 승격 헬퍼 (officialSiteRanker.service.js)
 * - 네이버/다음/구글 웹문서 후보 중 검색어와 직접 일치하는 공식 홈페이지를 판별해 최상단(0번)으로 승격
 * - 블로그·카페·위키·커뮤니티·뉴스·쇼핑몰 등 비공식 UGC 플랫폼 오탐 차단 (단, 해당 플랫폼 자체 검색 시 예외 허용)
 */

const MIN_OFFICIAL_SCORE = 88;

const QUERY_SUFFIX_NOISE = /(공식\s*홈페이지|공식\s*사이트|홈페이지|공식|사이트|바로가기|웹사이트|official\s*site|official|homepage|website)$/gi;
const EXPLICIT_OFFICIAL_INTENT = /(공식\s*홈페이지|공식\s*사이트|홈페이지|official\s*(site|website|homepage))/i;
// 뉴스 사건·이슈·정보 질문형 검색어는 공식 사이트 승격 대상에서 제외
const NON_OFFICIAL_QUERY_PATTERN = /(탄핵|논란|사건|사고|체포|구속|속보|발언|사망|이혼|열애|결혼|실종|화재|지진|태풍|전망|가격|시세|주가|날씨|레시피|만드는\s*법|끓이는\s*법|후기|리뷰|추천|순위|비교|뜻|의미|원인|증상|효능|부작용)/i;

// 플랫폼 자체를 검색했을 때만 공식 사이트로 허용할 대표 호스트 별칭 맵
const PLATFORM_SELF_ALIASES = [
    { hostPattern: /(^|\.)naver\.com$/i, aliases: ['네이버', 'naver'] },
    { hostPattern: /(^|\.)daum\.net$/i, aliases: ['다음', 'daum'] },
    { hostPattern: /(^|\.)google\.co(\.kr|m)$/i, aliases: ['구글', 'google'] },
    { hostPattern: /(^|\.)youtube\.com$/i, aliases: ['유튜브', 'youtube'] },
    { hostPattern: /(^|\.)namu\.wiki$/i, aliases: ['나무위키', 'namuwiki'] },
    { hostPattern: /(^|\.)wikipedia\.org$/i, aliases: ['위키백과', '위키피디아', 'wikipedia'] },
    { hostPattern: /(^|\.)coupang\.com$/i, aliases: ['쿠팡', 'coupang'] },
    { hostPattern: /(^|\.)gmarket\.co\.kr$/i, aliases: ['지마켓', 'g마켓', 'gmarket'] },
    { hostPattern: /(^|\.)11st\.co\.kr$/i, aliases: ['11번가', '십일번가', '11st'] },
    { hostPattern: /(^|\.)auction\.co\.kr$/i, aliases: ['옥션', 'auction'] },
    { hostPattern: /(^|\.)danawa\.com$/i, aliases: ['다나와', 'danawa'] },
    { hostPattern: /(^|\.)instagram\.com$/i, aliases: ['인스타그램', '인스타', 'instagram'] },
    { hostPattern: /(^|\.)facebook\.com$/i, aliases: ['페이스북', '페북', 'facebook'] },
    { hostPattern: /(^|\.)(x|twitter)\.com$/i, aliases: ['트위터', 'twitter', '엑스'] },
    { hostPattern: /(^|\.)tistory\.com$/i, aliases: ['티스토리', 'tistory'] },
    { hostPattern: /(^|\.)brunch\.co\.kr$/i, aliases: ['브런치', 'brunch'] },
    { hostPattern: /(^|\.)velog\.io$/i, aliases: ['벨로그', 'velog'] },
    { hostPattern: /(^|\.)dcinside\.com$/i, aliases: ['디시인사이드', '디시', 'dcinside'] },
    { hostPattern: /(^|\.)clien\.net$/i, aliases: ['클리앙', 'clien'] },
    { hostPattern: /(^|\.)ruliweb\.com$/i, aliases: ['루리웹', 'ruliweb'] },
    { hostPattern: /(^|\.)ppomppu\.co\.kr$/i, aliases: ['뽐뿌', 'ppomppu'] },
    { hostPattern: /(^|\.)reddit\.com$/i, aliases: ['레딧', 'reddit'] }
];

// 일반 검색 시 공식 사이트로 오인되기 쉬운 비공식/UGC/포털/뉴스/위키/쇼핑 호스트
const NON_OFFICIAL_HOSTS = [
    /(^|\.)namu\.wiki$/i,
    /(^|\.)wikipedia\.org$/i,
    /(^|\.)wiktionary\.org$/i,
    /(^|\.)blog\.naver\.com$/i,
    /(^|\.)cafe\.naver\.com$/i,
    /(^|\.)post\.naver\.com$/i,
    /(^|\.)kin\.naver\.com$/i,
    /(^|\.)terms\.naver\.com$/i,
    /(^|\.)news\.naver\.com$/i,
    /(^|\.)n\.news\.naver\.com$/i,
    /(^|\.)entertain\.naver\.com$/i,
    /(^|\.)sports\.naver\.com$/i,
    /(^|\.)shopping\.naver\.com$/i,
    /(^|\.)smartstore\.naver\.com$/i,
    /(^|\.)brand\.naver\.com$/i,
    /(^|\.)map\.naver\.com$/i,
    /(^|\.)v\.daum\.net$/i,
    /(^|\.)cafe\.daum\.net$/i,
    /(^|\.)blog\.daum\.net$/i,
    /(^|\.)100\.daum\.net$/i,
    /(^|\.)news\.nate\.com$/i,
    /(^|\.)tistory\.com$/i,
    /(^|\.)brunch\.co\.kr$/i,
    /(^|\.)velog\.io$/i,
    /(^|\.)medium\.com$/i,
    /(^|\.)blogspot\.com$/i,
    /(^|\.)wordpress\.com$/i,
    /(^|\.)youtube\.com$/i,
    /(^|\.)youtu\.be$/i,
    /(^|\.)instagram\.com$/i,
    /(^|\.)facebook\.com$/i,
    /(^|\.)(x|twitter)\.com$/i,
    /(^|\.)tiktok\.com$/i,
    /(^|\.)threads\.net$/i,
    /(^|\.)dcinside\.com$/i,
    /(^|\.)fmkorea\.com$/i,
    /(^|\.)clien\.net$/i,
    /(^|\.)ruliweb\.com$/i,
    /(^|\.)ppomppu\.co\.kr$/i,
    /(^|\.)theqoo\.net$/i,
    /(^|\.)instiz\.net$/i,
    /(^|\.)inven\.co\.kr$/i,
    /(^|\.)reddit\.com$/i,
    /(^|\.)quora\.com$/i,
    /(^|\.)coupang\.com$/i,
    /(^|\.)gmarket\.co\.kr$/i,
    /(^|\.)11st\.co\.kr$/i,
    /(^|\.)auction\.co\.kr$/i,
    /(^|\.)danawa\.com$/i,
    /(^|\.)enuri\.com$/i,
    /(^|\.)jobkorea\.co\.kr$/i,
    /(^|\.)saramin\.co\.kr$/i,
    /(^|\.)wanted\.co\.kr$/i,
    /(^|\.)incruit\.com$/i,
    /(^|\.)catch\.co\.kr$/i,
    /(^|\.)blind\.com$/i,
    /(^|\.)teamblind\.com$/i,
    /(^|\.)(chosun|joongang|donga|hani|khan|yna|yonhapnewstv|kbs|imbc|sbs|jtbc|ytn|mbn|mk|hankyung|sedaily|edaily|fnnews|newsis|news1|nocutnews|ohmynews|kmib|seoul|munhwa|segye|hankookilbo|heraldcorp|asiae|etnews|zdnet|bloter|ddaily|inews24|mt|osen|dispatch|koreaherald|koreatimes)\.(co\.kr|com|or\.kr|kr|net)$/i
];

// 일반 언론/미디어/뉴스 도메인 패턴 (해당 언론사 자체 검색이 아닐 때 차단)
const GENERIC_MEDIA_HOST_PATTERN = /(^|\.)[a-z0-9-]*(news|press|times|daily|ilbo|shinmun|herald|journal|media|post|tv|sports|entertain)[a-z0-9-]*\./i;

// 공식 홈페이지가 아닌 하위 기사/게시글/문서 경로 패턴
const ARTICLE_PATH_PATTERN = /(\/news\/|\/article\/|\/articles\/|\/board\/|\/bbs\/|\/view\/|\/post\/|\/posts\/|\/entry\/|\/watch|\/w\/|\/wiki\/|\/product\/|\/products\/|\/item\/|\/goods\/|\/dp\/|\/\d{5,})/i;

// 루트/메인 랜딩 페이지로 인정되는 얕은 경로 패턴
const ROOT_LANDING_PATH_PATTERN = /^\/((ko|kr|en|ja|zh|sec|ko-kr|ko_kr|en-us|kr\/ko|kr\/en)(\/(main|home|index|e))?|(main|home|index|portal|default)(\.(html|htm|do|jsp|asp|aspx|php))?)?\/?$/i;

// 공공기관·정부·대학 공식 TLD
const PUBLIC_OFFICIAL_TLD = /\.(go\.kr|or\.kr|ac\.kr|re\.kr|gov|edu)$/i;

// 제목/설명 내 명시적 공식 표기
const OFFICIAL_TITLE_HINT = /(공식\s*홈페이지|공식\s*사이트|대표\s*홈페이지|공식\s*쇼핑몰|공식\s*스토어|official\s*(site|website|homepage|store)|홈페이지)/i;

function normalizeCompact(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '');
}

function extractCoreQuery(rawQuery) {
    const cleaned = String(rawQuery || '')
        .trim()
        .replace(QUERY_SUFFIX_NOISE, '')
        .trim();
    const base = cleaned || String(rawQuery || '').trim();
    const rawWords = base.toLowerCase().split(/\s+/).filter(Boolean);
    const tokens = rawWords
        .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ''))
        .filter((t) => t.length >= 2);
    return {
        raw: base,
        compact: normalizeCompact(base),
        wordCount: rawWords.length,
        tokens
    };
}

function extractSecondLevelLabel(hostname) {
    const clean = String(hostname || '').toLowerCase().replace(/^(www|m|kr|ko)\./, '');
    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 1) return clean;
    const lastTwo = parts.slice(-2).join('.');
    if (/^(co|or|go|ac|ne|re|pe)\.(kr|jp|uk)$/i.test(lastTwo) && parts.length >= 3) {
        return parts[parts.length - 3];
    }
    return parts[parts.length - 2];
}

function isPlatformSelfQuery(hostname, coreCompact) {
    if (!coreCompact) return false;
    for (const entry of PLATFORM_SELF_ALIASES) {
        if (entry.hostPattern.test(hostname)) {
            return entry.aliases.some((alias) => {
                const a = normalizeCompact(alias);
                return a && (coreCompact === a || coreCompact.startsWith(a) && coreCompact.length <= a.length + 2);
            });
        }
    }
    return false;
}

function isBlockedNonOfficialHost(hostname, coreCompact) {
    if (isPlatformSelfQuery(hostname, coreCompact)) {
        // 플랫폼 자체를 검색했더라도 하위 서비스(blog.naver.com 등)가 아닌 루트 호스트만 허용
        const parts = hostname.replace(/^www\./i, '').split('.');
        if (/^(blog|cafe|post|kin|terms|news|n|entertain|sports|shopping|smartstore|brand|map|v|100)\./i.test(hostname)) {
            return true;
        }
        return parts.length > 3;
    }
    return NON_OFFICIAL_HOSTS.some((re) => re.test(hostname));
}

function parseUrlSafe(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        const u = new URL(rawUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        return u;
    } catch (_) {
        return null;
    }
}

function splitTitleSegments(title) {
    return String(title || '')
        .split(/\s*[-|:·—–]\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
}

/**
 * 단일 웹문서 후보의 공식 사이트 점수 계산 (엄격 검증)
 */
function scoreOfficialSiteCandidate(item, core, crossHostSet, originalIndex) {
    if (!item || !item.link || !core.compact || core.compact.length < 2) return 0;

    // 4어절 이상 문장형 질문(예: "김치찌개 맛있게 끓이는 법")은 공식 사이트 승격 대상 아님
    if (core.wordCount >= 4) return 0;

    // 뉴스 사건·이슈·정보 질문형 검색어는 명시적 공식 의도가 없으면 승격 차단
    if (!core.hasExplicitOfficialIntent && NON_OFFICIAL_QUERY_PATTERN.test(core.raw)) return 0;

    const u = parseUrlSafe(item.link);
    if (!u) return 0;

    const hostname = u.hostname.toLowerCase();
    const cleanHost = hostname.replace(/^www\./, '');
    const pathname = u.pathname || '/';
    const search = u.search || '';

    if (isBlockedNonOfficialHost(cleanHost, core.compact)) return 0;

    // 게시글/뉴스/상품 상세 URL은 공식 홈페이지 후보에서 제외
    if (ARTICLE_PATH_PATTERN.test(pathname)) return 0;
    if (/[?&](id|no|idx|seq|article|post|page|p|q|query|search)=/i.test(search)) return 0;

    const sld = extractSecondLevelLabel(cleanHost);
    const title = String(item.title || '');
    const titleCompact = normalizeCompact(title);
    const siteNameCompact = normalizeCompact(item.siteName || '');
    const segments = splitTitleSegments(title);
    const firstSegCompact = normalizeCompact(segments[0] || '');

    const hostParts = cleanHost.split('.').filter(Boolean);
    const isMultiPartTld = /\.(co|or|go|ac|ne|re|pe)\.(kr|jp|uk)$/i.test(cleanHost);
    const isApexHost = isMultiPartTld ? hostParts.length === 3 : hostParts.length === 2;
    const isRootLanding = ROOT_LANDING_PATH_PATTERN.test(pathname) && !search;
    const isPublicTld = PUBLIC_OFFICIAL_TLD.test(cleanHost);

    // 1. 강력한 브랜드/도메인 직접 일치 여부 판별
    const isPlatformSelf = isPlatformSelfQuery(cleanHost, core.compact);
    const isExactDomainMatch = Boolean(
        sld && (
            core.compact === sld ||
            (sld.length >= 4 && core.tokens.some((t) => /^[a-z0-9]{3,}$/i.test(t) && sld === t))
        )
    );
    const isPartialDomainMatch = Boolean(
        !isExactDomainMatch && sld && sld.length >= 4 && core.compact.length >= 4 &&
        (sld.includes(core.compact) || core.compact.includes(sld))
    );
    // 긴 기사 제목("지예은 최신 근황 모음")을 브랜드명으로 오인하지 않도록 정확 일치 또는 공식 접미사만 허용
    const BRAND_SUFFIX_RE = /^(공식|홈페이지|공식홈페이지|공식사이트|코리아|korea|kr|official|대표|센터|그룹|본점|메인|main|home)?$/i;
    const isBrandTitleMatch = (seg) => {
        if (!seg) return false;
        if (seg === core.compact) return true;
        if (seg.startsWith(core.compact)) {
            const rest = seg.slice(core.compact.length);
            return BRAND_SUFFIX_RE.test(rest);
        }
        return false;
    };
    const isExactBrandTitle = isBrandTitleMatch(firstSegCompact) || isBrandTitleMatch(siteNameCompact);

    // 일반 언론/미디어 도메인은 해당 언론사 자체 검색(도메인 일치 또는 루트 메인+정확 브랜드명)이 아니면 차단
    if (GENERIC_MEDIA_HOST_PATTERN.test(cleanHost)) {
        const isSelfMedia = isPlatformSelf || isExactDomainMatch ||
            (isApexHost && isRootLanding && (firstSegCompact === core.compact || siteNameCompact === core.compact));
        if (!isSelfMedia) return 0;
    }

    // 3가지 엄격 앵커 중 하나도 만족하지 못하면 공식 사이트가 아님 (단순 제목 부분일치 오탐 원천 차단)
    const hasKoreanChar = /[가-힣]/.test(core.raw);
    const hasStrongAnchor =
        isPlatformSelf ||
        isExactDomainMatch ||
        (isPartialDomainMatch && isRootLanding && isApexHost) ||
        (isPublicTld && isExactBrandTitle) ||
        (hasKoreanChar && isExactBrandTitle && isApexHost && isRootLanding &&
            (OFFICIAL_TITLE_HINT.test(title) || Boolean(crossHostSet && crossHostSet.has(cleanHost)) || originalIndex === 0));

    if (!hasStrongAnchor) return 0;

    // 2. 관련성 점수 계산
    let relevanceScore = 0;
    if (isExactDomainMatch) relevanceScore += 55;
    else if (isPartialDomainMatch) relevanceScore += 34;

    if (isExactBrandTitle) {
        relevanceScore += 36;
    } else if (titleCompact.includes(core.compact)) {
        relevanceScore += 18;
    }

    if (isPlatformSelf) {
        relevanceScore = Math.max(relevanceScore, 55);
    }

    if (relevanceScore < 32) return 0;

    let score = relevanceScore;

    // 3. URL 경로 깊이 (루트/랜딩 페이지 가산)
    const pathSegments = pathname.split('/').filter(Boolean);
    if (isRootLanding) {
        score += 42;
    } else if (pathSegments.length <= 1 && !search) {
        score += 18;
    } else if (pathSegments.length === 2 && !search) {
        score += 4;
    } else {
        score -= 26;
    }

    // 4. 루트(Apex/www) 호스트 우선 vs 비메인 서브도메인 감점
    if (isApexHost) {
        score += 20;
    } else if (/^(partners|partner|careers|career|recruit|help|support|cs|docs|dev|developer|developers|ir|newsroom|about|shop|mall|m)\./i.test(cleanHost)) {
        score -= 25;
    } else {
        score -= 10;
    }

    // 5. 공공기관/정부/대학 공식 도메인 가산
    if (isPublicTld) {
        score += 22;
    }

    // 6. 제목에 명시적 "공식 홈페이지/사이트" 표현 포함
    if (OFFICIAL_TITLE_HINT.test(title)) {
        score += 18;
    }

    // 7. 네이버 + 다음 양쪽 검색엔진 교차 등장 보너스
    if (crossHostSet && crossHostSet.has(cleanHost)) {
        score += 18;
    }

    // 8. 원본 검색엔진 상위 순위 소폭 보너스
    if (originalIndex === 0) score += 8;
    else if (originalIndex <= 2) score += 4;

    return score;
}

function buildCrossHostSet(primaryItems = [], secondaryItems = []) {
    const primaryHosts = new Set();
    for (const it of primaryItems) {
        const u = parseUrlSafe(it?.link);
        if (u) primaryHosts.add(u.hostname.toLowerCase().replace(/^www\./, ''));
    }
    const cross = new Set();
    for (const it of secondaryItems) {
        const u = parseUrlSafe(it?.link);
        if (!u) continue;
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (primaryHosts.has(host)) cross.add(host);
    }
    return cross;
}

/**
 * 웹문서 목록에서 공식 사이트를 찾아 isOfficial=true 마킹 후 맨 앞(0번)으로 승격
 * @param {string} rawQuery
 * @param {Array<object>} items
 * @param {{ primaryItems?: Array<object>, secondaryItems?: Array<object> }} [opts]
 * @returns {Array<object>}
 */
function promoteOfficialSite(rawQuery, items = [], opts = {}) {
    if (!Array.isArray(items) || items.length === 0) return items || [];
    const core = extractCoreQuery(rawQuery);
    core.hasExplicitOfficialIntent = EXPLICIT_OFFICIAL_INTENT.test(String(rawQuery || ''));
    if (!core.compact || core.compact.length < 2) return items;

    const crossHostSet = buildCrossHostSet(opts.primaryItems, opts.secondaryItems);

    let bestIndex = -1;
    let bestScore = 0;

    for (let i = 0; i < items.length; i += 1) {
        const score = scoreOfficialSiteCandidate(items[i], core, crossHostSet, i);
        if (score >= MIN_OFFICIAL_SCORE && score > bestScore) {
            bestScore = score;
            bestIndex = i;
        }
    }

    if (bestIndex === -1) return items;

    const promoted = { ...items[bestIndex], isOfficial: true };
    const rest = items.filter((_, idx) => idx !== bestIndex);
    return [promoted, ...rest];
}

module.exports = {
    promoteOfficialSite,
    scoreOfficialSiteCandidate,
    extractCoreQuery,
    normalizeCompact,
    isBlockedNonOfficialHost,
    parseUrlSafe
};
