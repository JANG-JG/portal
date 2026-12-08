/**
 * 🔎 전 서비스 통합 지식 검색기 (unifiedKnowledgeRetriever.service.js)
 * - [Phase 2] SQLite FTS5(스크랩함 BM25 + AI 요약/태그) + 가족 위키 + 개인 암호화 메모 + 뉴스룸 + 캘린더 통합 조회
 * - [보안 원칙] 모든 개인 데이터(스크랩·메모·개인일정)는 user_id 강제 격리, 서비스 권한(RBAC) 준수
 * - [확장성] Phase 2.5 CPU 임베딩(bge-m3 등) 리랭커를 꽂을 수 있는 단일 추상화 인터페이스 제공
 * - [규칙 3] 500줄 이하 모듈화
 */

const { portalDb } = require('../db');
const { ADMIN_USERS } = require('../../config/constants');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { decryptMemoText, decryptCalendarText } = require('../crypto.service');
const { searchSavedClipsOnly, listUserClipRecords } = require('../search/userClipStore.service');
const { searchWikiContent } = require('../wikiSummary.service');
const { searchNewsByKeyword } = require('../newsHeadline.service');
const { searchSemanticKnowledge } = require('./semanticIndex.service');

const KOREAN_STOPWORDS = new Set([
    '오늘', '어제', '내일', '지난주', '이번주', '최근', '요즘', '그때', '저번에', '예전에',
    '내가', '우리', '우리집', '포털', '에서', '으로', '하고', '이랑', '관련', '관련된', '대한', '대해',
    '알려줘', '알려주세요', '찾아줘', '찾아주세요', '정리해줘', '정리해주세요', '요약해줘', '요약해주세요',
    '비교해줘', '비교해주세요', '보여줘', '보여주세요', '뭐야', '뭐였지', '어디', '어디에', '언제', '어떻게',
    '저장한', '저장해둔', '스크랩한', '스크랩', '보관함', '메모', '위키', '뉴스', '기사', '내용', '정보', '있어', '있나요'
]);

const JOSA_SUFFIX_RE = /(에서|으로|에게|한테|이랑|하고|부터|까지|처럼|보다|은|는|이|가|을|를|의|에|도|만|와|과|로)$/;

let semanticRerankerFn = null;

/**
 * 🔌 Phase 2.5 확장 훅: 추후 CPU 임베딩 기반 시맨틱 리랭커 주입용
 * @param {(query: string, candidates: Array<object>) => Promise<Array<object>>} fn
 */
function registerSemanticReranker(fn) {
    if (typeof fn === 'function') {
        semanticRerankerFn = fn;
    }
}

function stripHtml(str) {
    return String(str || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function isSafeUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const t = url.trim();
    return t.startsWith('https://') || t.startsWith('http://') || (t.startsWith('/') && !t.startsWith('//'));
}

/**
 * ✂️ 자연어 질문에서 FTS5/키워드 매칭용 핵심 키워드(최대 4개) 추출
 */
function extractKeywords(rawQuery) {
    const cleaned = String(rawQuery || '')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return [];

    const seen = new Set();
    const keywords = [];
    for (const rawToken of cleaned.split(' ')) {
        let token = rawToken.trim();
        if (token.length >= 3) {
            const stripped = token.replace(JOSA_SUFFIX_RE, '');
            if (stripped.length >= 2) token = stripped;
        }
        const lower = token.toLowerCase();
        if (token.length < 2 || KOREAN_STOPWORDS.has(lower) || seen.has(lower)) continue;
        seen.add(lower);
        keywords.push(token);
        if (keywords.length >= 4) break;
    }
    return keywords;
}

/**
 * 🔎 FTS5 OR 매칭 표현식 생성 (긴 자연어 문장의 AND 0건 실패 방지)
 */
function buildFtsOrExpr(keywords) {
    const safeTokens = (keywords || [])
        .map((k) => String(k).replace(/["'*():^]/g, '').trim())
        .filter((k) => k.length >= 2)
        .slice(0, 4);
    if (safeTokens.length === 0) return '';
    return safeTokens.map((t) => `"${t}"`).join(' OR ');
}

function scoreTextByKeywords(text, keywords) {
    if (!text || !keywords.length) return 0;
    const lower = String(text).toLowerCase();
    let hits = 0;
    for (const kw of keywords) {
        if (lower.includes(kw.toLowerCase())) hits += 1;
    }
    return hits;
}

function withTimeout(promise, ms) {
    return Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve([]), ms))
    ]);
}

function resolveUserAccess(user) {
    const userId = user?.username || '';
    const isAdmin = Boolean(user?.role === 'admin' || (userId && ADMIN_USERS.has(userId)));
    return {
        userId,
        isAdmin,
        hasWiki: isAdmin || isServiceAllowed(user, 'wiki'),
        hasNews: isAdmin || isServiceAllowed(user, 'news')
    };
}

/** 1. 내 스크랩함 (FTS5 BM25 + AI 요약/태그 포함, user_id 강제 격리) */
async function searchClipsSource(userId, rawQuery, keywords, limit = 3) {
    if (!userId || !keywords.length) return [];
    const matchExpr = buildFtsOrExpr(keywords);
    const primaryQ = keywords[0] || rawQuery;

    let rows = await searchSavedClipsOnly(primaryQ, userId, matchExpr, limit + 2).catch(() => []);
    if (rows.length === 0 && keywords.length > 1) {
        rows = await listUserClipRecords(userId, limit, 0, { q: keywords[1] }).catch(() => []);
    }

    return rows.slice(0, limit).map((c) => {
        const isNote = c.source_type === 'note' || String(c.url || '').startsWith('note://');
        const safeUrl = isNote ? '/search?tab=clips' : (isSafeUrl(c.url) ? c.url : '/search?tab=clips');
        const tagsText = Array.isArray(c.ai_tags) && c.ai_tags.length ? `태그: ${c.ai_tags.slice(0, 4).join(', ')}` : '';
        const summaryBody = stripHtml(c.ai_summary || c.snippet || '').slice(0, 180);
        const snippet = [c.ai_category ? `[${c.ai_category}]` : '', summaryBody, tagsText].filter(Boolean).join(' · ');
        const hits = scoreTextByKeywords(`${c.title} ${summaryBody} ${tagsText}`, keywords);
        return {
            kind: 'portal',
            sourceType: 'clip',
            source: isNote ? '내 스크랩 노트' : '내 스크랩함',
            title: stripHtml(c.title || '저장 스크랩').slice(0, 70),
            snippet: snippet.slice(0, 220),
            url: safeUrl,
            score: 30 + hits * 12
        };
    });
}

/** 2. 가족 위키 (공용 지식, hasWiki 권한 체크) */
async function searchWikiSource(hasWiki, rawQuery, keywords, limit = 3) {
    if (!hasWiki || !keywords.length) return [];
    const queryStr = keywords.join(' ') || rawQuery;
    const pages = await searchWikiContent(queryStr, limit).catch(() => []);
    if (!Array.isArray(pages)) return [];

    return pages.slice(0, limit).map((p) => {
        const slugUrl = p.slug ? `https://wiki.j-jg.cc/view/${encodeURIComponent(p.slug)}` : 'https://wiki.j-jg.cc';
        const excerpt = stripHtml(p.excerpt || p.summary || '').slice(0, 190);
        const hits = scoreTextByKeywords(`${p.title} ${excerpt}`, keywords);
        return {
            kind: 'portal',
            sourceType: 'wiki',
            source: '가족 위키',
            title: stripHtml(p.title || '위키 문서').slice(0, 70),
            snippet: [p.category ? `[${p.category}]` : '', excerpt].filter(Boolean).join(' ').slice(0, 210),
            url: isSafeUrl(p.url) ? p.url : slugUrl,
            score: 26 + hits * 11
        };
    });
}

/** 3. 내 암호화 메모 (user_id 강제 격리, 복호화 후 다중 키워드 스코어링) */
function searchMemosSource(userId, keywords, limit = 2) {
    if (!userId || !keywords.length || !portalDb) return Promise.resolve([]);
    return new Promise((resolve) => {
        portalDb.all(
            `SELECT id, user_id, title, content, category, updated_at
             FROM user_memos
             WHERE user_id = ?
             ORDER BY is_pinned DESC, updated_at DESC LIMIT 80`,
            [userId],
            (err, rows) => {
                if (err || !Array.isArray(rows)) return resolve([]);
                const scored = [];
                for (const r of rows) {
                    let decTitle = '';
                    let decContent = '';
                    try {
                        decTitle = decryptMemoText(r.title, r.user_id) || '';
                        decContent = decryptMemoText(r.content, r.user_id) || '';
                    } catch (_) {
                        continue;
                    }
                    const hits = scoreTextByKeywords(`${decTitle} ${decContent} ${r.category || ''}`, keywords);
                    if (hits <= 0) continue;
                    scored.push({
                        kind: 'portal',
                        sourceType: 'memo',
                        source: '내 메모',
                        title: stripHtml(decTitle || '메모').slice(0, 70),
                        snippet: stripHtml(decContent).slice(0, 180),
                        url: `/memo?id=${r.id}`,
                        score: 28 + hits * 12
                    });
                }
                scored.sort((a, b) => b.score - a.score);
                resolve(scored.slice(0, limit));
            }
        );
    });
}

/** 4. 포털 뉴스룸 (최근 7일 키워드 기사, hasNews 권한 체크) */
async function searchNewsSource(hasNews, keywords, limit = 2) {
    if (!hasNews || !keywords.length) return [];
    const todayKst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const res = await searchNewsByKeyword(keywords.join(' '), todayKst, limit + 1).catch(() => null);
    const items = Array.isArray(res?.items) ? res.items : [];
    return items.slice(0, limit).map((a) => {
        const title = stripHtml(a.title || '').slice(0, 70);
        const summary = stripHtml(a.summary || '').slice(0, 150);
        const meta = [a.media_name, a.published_at ? String(a.published_at).slice(5, 16) : a.date].filter(Boolean).join(', ');
        const hits = scoreTextByKeywords(`${title} ${summary}`, keywords);
        return {
            kind: 'portal',
            sourceType: 'news',
            source: '포털 뉴스',
            title,
            snippet: [meta ? `(${meta})` : '', summary].filter(Boolean).join(' ').slice(0, 180),
            url: isSafeUrl(a.url || a.link) ? (a.url || a.link) : '/go/news',
            score: 18 + hits * 9
        };
    }).filter((x) => x.title);
}

/** 5. 가족·개인 캘린더 (is_family = 1 OR user_id = ? 격리) */
function searchCalendarSource(userId, keywords, limit = 2) {
    if (!userId || !keywords.length || !portalDb) return Promise.resolve([]);
    return new Promise((resolve) => {
        portalDb.all(
            `SELECT id, user_id, title, event_date, event_time, category, memo, is_family
             FROM calendar_events
             WHERE is_family = 1 OR category = '가족' OR user_id = ?
             ORDER BY event_date DESC, id DESC LIMIT 100`,
            [userId],
            (err, rows) => {
                if (err || !Array.isArray(rows)) return resolve([]);
                const scored = [];
                for (const r of rows) {
                    const isFam = Boolean(r.is_family === 1 || r.category === '가족');
                    let decTitle = '';
                    let decMemo = '';
                    try {
                        decTitle = decryptCalendarText(r.title, r.user_id, isFam) || '';
                        decMemo = decryptCalendarText(r.memo, r.user_id, isFam) || '';
                    } catch (_) {
                        continue;
                    }
                    const hits = scoreTextByKeywords(`${decTitle} ${decMemo} ${r.category || ''}`, keywords);
                    if (hits <= 0) continue;
                    const when = [r.event_date, r.event_time].filter(Boolean).join(' ');
                    scored.push({
                        kind: 'portal',
                        sourceType: 'calendar',
                        source: isFam ? '가족 일정' : '개인 일정',
                        title: stripHtml(decTitle || '일정').slice(0, 70),
                        snippet: [when, stripHtml(decMemo).slice(0, 100)].filter(Boolean).join(' · '),
                        url: '/calendar',
                        score: 22 + hits * 10
                    });
                }
                scored.sort((a, b) => b.score - a.score);
                resolve(scored.slice(0, limit));
            }
        );
    });
}

/**
 * 🔎 전 서비스 통합 지식 검색 진입점
 * @param {object} params
 * @param {object} params.user 로그인 사용자 객체
 * @param {string} params.query 사용자 질문 원문
 * @param {number} [params.maxPerSource=3] 소스별 최대 건수
 * @param {number} [params.maxTotal=6] 최종 통합 건수
 * @param {number} [params.maxChars=1500] 컨텍스트 문자열 최대 길이
 */
async function retrieveUnifiedKnowledge({
    user,
    query,
    maxPerSource = 3,
    maxTotal = 6,
    maxChars = 1500
} = {}) {
    const cleanQuery = String(query || '').trim();
    const keywords = extractKeywords(cleanQuery);
    if (!keywords.length && cleanQuery.length < 2) {
        return { items: [], contextText: '', citations: [], keywords: [], strategy: 'fts5_hybrid' };
    }

    const access = resolveUserAccess(user);
    const [clips, wikis, memos, news, calendars, semanticHits] = await Promise.all([
        keywords.length ? withTimeout(searchClipsSource(access.userId, cleanQuery, keywords, maxPerSource), 2000) : Promise.resolve([]),
        keywords.length ? withTimeout(searchWikiSource(access.hasWiki, cleanQuery, keywords, maxPerSource), 2000) : Promise.resolve([]),
        keywords.length ? withTimeout(searchMemosSource(access.userId, keywords, Math.min(2, maxPerSource)), 1800) : Promise.resolve([]),
        keywords.length ? withTimeout(searchNewsSource(access.hasNews, keywords, Math.min(2, maxPerSource)), 2000) : Promise.resolve([]),
        keywords.length ? withTimeout(searchCalendarSource(access.userId, keywords, Math.min(2, maxPerSource)), 1800) : Promise.resolve([]),
        withTimeout(searchSemanticKnowledge({
            user,
            query: cleanQuery,
            sourceTypes: access.hasWiki ? ['memo', 'clip', 'wiki'] : ['memo', 'clip'],
            limit: maxTotal,
            minScore: 0.24,
            timeoutMs: 2200
        }), 2500)
    ]);

    const semanticList = Array.isArray(semanticHits) ? semanticHits : [];
    let candidates = [...clips, ...memos, ...wikis, ...calendars, ...news];
    let strategy = semanticList.length > 0 ? 'fts5_plus_embedding' : 'fts5_hybrid';

    if (semanticList.length > 0) {
        const byKey = new Map();
        for (const item of candidates) {
            byKey.set(`${item.sourceType}:${String(item.title || '').toLowerCase()}`, item);
        }
        for (const sem of semanticList) {
            const key = `${sem.sourceType}:${String(sem.title || '').toLowerCase()}`;
            const semBonus = Math.round((sem.similarity || 0) * 45);
            const existing = byKey.get(key);
            if (existing) {
                existing.score = (existing.score || 0) + semBonus;
                existing.similarity = sem.similarity;
            } else {
                const mapped = {
                    kind: 'portal',
                    sourceType: sem.sourceType,
                    source: sem.source,
                    title: sem.title,
                    snippet: sem.snippet || '',
                    url: sem.url || '/',
                    score: 26 + semBonus,
                    similarity: sem.similarity
                };
                candidates.push(mapped);
                byKey.set(key, mapped);
            }
        }
    }

    if (semanticRerankerFn && candidates.length > 1) {
        try {
            const reranked = await semanticRerankerFn(cleanQuery, candidates);
            if (Array.isArray(reranked) && reranked.length > 0) {
                candidates = reranked;
                strategy = 'fts5_plus_embedding';
            }
        } catch (_) {
            // 리랭커 실패 시 기존 점수 유지
        }
    }

    candidates.sort((a, b) => (b.score || 0) - (a.score || 0));

    const seen = new Set();
    const selected = [];
    for (const item of candidates) {
        const key = `${item.sourceType}:${item.title.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push(item);
        if (selected.length >= maxTotal) break;
    }

    if (selected.length === 0) {
        return { items: [], contextText: '', citations: [], keywords, strategy };
    }

    const lines = [];
    let charCount = 0;
    const citations = [];
    for (let i = 0; i < selected.length; i += 1) {
        const it = selected[i];
        const desc = it.snippet && it.snippet !== it.title ? ` — ${it.snippet}` : '';
        const line = `${i + 1}. [${it.source}] ${it.title}${desc} (출처 링크: ${it.url})`;
        if (charCount + line.length > maxChars && lines.length > 0) break;
        lines.push(line);
        charCount += line.length + 1;
        citations.push({
            kind: 'portal',
            source: it.source,
            title: it.title,
            url: it.url
        });
    }

    return {
        items: selected.slice(0, lines.length),
        contextText: lines.join('\n'),
        citations,
        keywords,
        strategy
    };
}

module.exports = {
    extractKeywords,
    buildFtsOrExpr,
    registerSemanticReranker,
    retrieveUnifiedKnowledge
};
