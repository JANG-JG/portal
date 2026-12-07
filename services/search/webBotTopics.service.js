/**
 * 🎯 JG 통합 검색 - 웹봇 간편 자동 수집 모듈 (webBotTopics.service.js)
 * 1) 관심 분야 원클릭 스위치 (검증된 국내 RSS 팩 자동 등록/해제)
 * 2) 관심 키워드 자동 수집 (네이버/다음 검색 상위 문서 본문 주기 색인)
 * 3) 검색 시 자동 축적 (검색 결과 상위 문서 백그라운드 조용히 색인 · 민감 키워드 차단)
 */

const axios = require('axios');
const { isEngineEnabled, incrementUsage, isNaverConfigured } = require('./externalSearchState.service');
const { isDaumConfigured, fetchDaumEndpoint } = require('./daumSearch.service');
const { fetchPageDocument, validateSafePublicUrl } = require('./webBotFetcher.service');

const SENSITIVE_KEYWORDS = [
    '비밀번호', '패스워드', '주민', '계좌', '카드번호', '토큰', '시크릿',
    '혈압', '처방', '병원', '진료', '복약', '자산', '매입', '잔고', 'pin'
];

function isSafePublicKeyword(raw) {
    const q = String(raw || '').trim();
    if (q.length < 2) return false;
    if (/^[ㄱ-ㅎ\s]+$/.test(q)) return false;
    if (/^[0-9+\-*/%().\s=]+$/.test(q)) return false;
    if (/@/.test(q) || /\d{6,}/.test(q)) return false;
    const lower = q.toLowerCase();
    return !SENSITIVE_KEYWORDS.some((kw) => lower.includes(kw));
}
const {
    dbRun,
    dbGet,
    dbAll,
    ensureWebBotSchema,
    saveBotDocument
} = require('./webBotStore.service');

const TOPIC_PACKS = [
    {
        id: 'it',
        label: 'IT·테크',
        desc: '전자신문 IT·과학 속보',
        category: 'IT·과학',
        url: 'https://rss.etnews.com/Section901.xml',
        intervalMin: 240
    },
    {
        id: 'economy',
        label: '경제·재테크',
        desc: '매일경제 주요 헤드라인',
        category: '경제·금융',
        url: 'https://www.mk.co.kr/rss/30000001/',
        intervalMin: 240
    },
    {
        id: 'general',
        label: '종합뉴스',
        desc: '연합뉴스 최신속보',
        category: '종합뉴스',
        url: 'https://www.yna.co.kr/rss/news.xml',
        intervalMin: 180
    },
    {
        id: 'society',
        label: '사회·생활',
        desc: 'SBS 사회·생활 뉴스',
        category: '사회·생활',
        url: 'https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=03&plink=RSSREADER',
        intervalMin: 240
    },
    {
        id: 'culture',
        label: '문화·연예',
        desc: 'SBS 문화·연예 뉴스',
        category: '문화·연예',
        url: 'https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=08&plink=RSSREADER',
        intervalMin: 360
    },
    {
        id: 'opinion',
        label: '시사·기획',
        desc: '한겨레 전체뉴스',
        category: '시사·기획',
        url: 'https://www.hani.co.kr/rss/',
        intervalMin: 240
    }
];

const AUTO_LEARN_CONFIG_KEY = 'webbot_auto_learn_enabled';
const AUTO_LEARN_QUEUE_MAX = 30;
const AUTO_LEARN_RECENT_TTL_MS = 24 * 60 * 60 * 1000;
const AUTO_LEARN_RECENT_MAX = 400;

let topicsSchemaReady = false;
let autoLearnEnabledCache = null;
const autoLearnQueue = [];
const autoLearnRecentUrls = new Map();
let autoLearnWorkerActive = false;
let autoLearnSavedCount = 0;

function stripTags(str) {
    return String(str || '')
        .replace(/<[^>]+>/g, '')
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim();
}

async function ensureTopicsSchema() {
    if (topicsSchemaReady) return;
    await ensureWebBotSchema();
    await dbRun(`CREATE TABLE IF NOT EXISTS webbot_keywords (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        keyword TEXT NOT NULL UNIQUE,
        category TEXT DEFAULT '관심주제',
        enabled INTEGER NOT NULL DEFAULT 1,
        interval_min INTEGER NOT NULL DEFAULT 360,
        last_crawled_at INTEGER DEFAULT 0,
        last_status TEXT DEFAULT '대기 중',
        items_collected INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
    )`);
    topicsSchemaReady = true;
}

async function getAutoLearnEnabled() {
    if (typeof autoLearnEnabledCache === 'boolean') return autoLearnEnabledCache;
    await ensureTopicsSchema();
    const row = await dbGet(`SELECT value FROM system_configs WHERE key = ?`, [AUTO_LEARN_CONFIG_KEY]);
    autoLearnEnabledCache = row ? row.value !== '0' : true;
    return autoLearnEnabledCache;
}

async function setAutoLearnEnabled(enabled) {
    await ensureTopicsSchema();
    const val = enabled ? '1' : '0';
    await dbRun(
        `INSERT INTO system_configs (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [AUTO_LEARN_CONFIG_KEY, val]
    );
    autoLearnEnabledCache = Boolean(enabled);
    return autoLearnEnabledCache;
}

async function listTopicPacksWithStatus() {
    await ensureTopicsSchema();
    const seeds = await dbAll(`SELECT id, url, enabled, items_collected, last_crawled_at, last_status FROM webbot_seeds`);
    const byUrl = new Map(seeds.map((s) => [s.url, s]));
    return TOPIC_PACKS.map((pack) => {
        const matched = byUrl.get(pack.url);
        return {
            id: pack.id,
            label: pack.label,
            desc: pack.desc,
            category: pack.category,
            enabled: Boolean(matched && matched.enabled === 1),
            seedId: matched ? matched.id : null,
            itemsCollected: matched ? Number(matched.items_collected || 0) : 0,
            lastStatus: matched ? matched.last_status || '대기 중' : '미선택'
        };
    });
}

async function toggleTopicPack(topicId, enabled) {
    await ensureTopicsSchema();
    const pack = TOPIC_PACKS.find((p) => p.id === String(topicId || ''));
    if (!pack) return { success: false, message: '알 수 없는 관심 분야입니다.' };

    const existing = await dbGet(`SELECT id FROM webbot_seeds WHERE url = ?`, [pack.url]);
    if (enabled) {
        if (existing) {
            await dbRun(`UPDATE webbot_seeds SET enabled = 1, label = ?, category = ? WHERE id = ?`, [
                pack.desc,
                pack.category,
                existing.id
            ]);
        } else {
            await dbRun(
                `INSERT INTO webbot_seeds (label, url, seed_type, category, enabled, interval_min, created_at)
                 VALUES (?, ?, 'rss', ?, 1, ?, ?)`,
                [pack.desc, pack.url, pack.category, pack.intervalMin, Date.now()]
            );
        }
    } else if (existing) {
        await dbRun(`UPDATE webbot_seeds SET enabled = 0 WHERE id = ?`, [existing.id]);
    }

    const row = await dbGet(`SELECT id FROM webbot_seeds WHERE url = ?`, [pack.url]);
    return {
        success: true,
        topic: pack,
        enabled: Boolean(enabled),
        seedId: row ? row.id : null,
        packs: await listTopicPacksWithStatus()
    };
}

async function listTopicKeywords() {
    await ensureTopicsSchema();
    return dbAll(`SELECT * FROM webbot_keywords ORDER BY id DESC`);
}

async function addTopicKeyword({ keyword, category = '관심주제', intervalMin = 360 }) {
    await ensureTopicsSchema();
    const cleanKw = String(keyword || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (cleanKw.length < 2) {
        return { success: false, message: '관심 키워드는 2자 이상 입력해 주세요.' };
    }
    if (!isSafePublicKeyword(cleanKw)) {
        return { success: false, message: '민감 정보 관련 키워드는 자동 수집 대상으로 등록할 수 없습니다.' };
    }
    const cleanCat = String(category || '관심주제').trim().slice(0, 20) || '관심주제';
    const safeInterval = Math.max(60, Math.min(1440, parseInt(intervalMin, 10) || 360));

    await dbRun(
        `INSERT INTO webbot_keywords (keyword, category, enabled, interval_min, created_at)
         VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(keyword) DO UPDATE SET category = excluded.category, enabled = 1, interval_min = excluded.interval_min`,
        [cleanKw, cleanCat, safeInterval, Date.now()]
    );
    const created = await dbGet(`SELECT * FROM webbot_keywords WHERE keyword = ?`, [cleanKw]);
    return { success: true, keyword: created, keywords: await listTopicKeywords() };
}

async function toggleTopicKeyword(id, enabled) {
    await ensureTopicsSchema();
    const r = await dbRun(`UPDATE webbot_keywords SET enabled = ? WHERE id = ?`, [enabled ? 1 : 0, Number(id)]);
    return { success: r.changes > 0, keywords: await listTopicKeywords() };
}

async function deleteTopicKeyword(id) {
    await ensureTopicsSchema();
    const r = await dbRun(`DELETE FROM webbot_keywords WHERE id = ?`, [Number(id)]);
    return { success: r.changes > 0, keywords: await listTopicKeywords() };
}

async function fetchKeywordCandidateDocs(keyword, maxCount = 4) {
    const results = [];
    const seen = new Set();
    const addCandidate = (url, title, snippet) => {
        const cleanUrl = String(url || '').trim();
        if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) return;
        seen.add(cleanUrl);
        results.push({
            url: cleanUrl,
            title: stripTags(title),
            snippet: stripTags(snippet)
        });
    };

    if (isNaverConfigured()) {
        const headers = {
            'X-Naver-Client-Id': process.env.NAVER_CLIENT_ID,
            'X-Naver-Client-Secret': process.env.NAVER_CLIENT_SECRET
        };
        for (const ep of ['webkr', 'blog']) {
            if (results.length >= maxCount) break;
            try {
                const res = await axios.get(`https://openapi.naver.com/v1/search/${ep}.json`, {
                    params: { query: keyword, display: 4, start: 1 },
                    headers,
                    timeout: 3000
                });
                const items = Array.isArray(res.data?.items) ? res.data.items : [];
                for (const it of items) {
                    if (results.length >= maxCount) break;
                    addCandidate(it.link, it.title, it.description);
                }
            } catch (_) {}
        }
    }

    if (results.length < maxCount && isDaumConfigured()) {
        try {
            const daumRes = await fetchDaumEndpoint('web', keyword, 1, 4);
            for (const it of daumRes?.items || []) {
                if (results.length >= maxCount) break;
                addCandidate(it.link, it.title, it.snippet);
            }
        } catch (_) {}
    }

    return results.slice(0, maxCount);
}

async function crawlSingleKeyword(kwRow, { pushLog } = {}) {
    if (!kwRow || !kwRow.keyword) return 0;
    const candidates = await fetchKeywordCandidateDocs(kwRow.keyword, 4);
    if (candidates.length === 0) {
        const msg = '수집 가능한 검색 결과 없음';
        await dbRun(`UPDATE webbot_keywords SET last_crawled_at = ?, last_status = ? WHERE id = ?`, [
            Date.now(),
            msg,
            kwRow.id
        ]);
        if (typeof pushLog === 'function') pushLog(`키워드: ${kwRow.keyword}`, 'error', msg, 0);
        return 0;
    }

    let savedCount = 0;
    for (const cand of candidates) {
        const safeUrl = await validateSafePublicUrl(cand.url);
        if (!safeUrl) continue;
        const doc = await fetchPageDocument(safeUrl.toString(), { fullBody: true, timeoutMs: 2600 });
        await incrementUsage('webBot', !doc.ok);
        if (!doc.ok) continue;

        const ok = await saveBotDocument({
            url: safeUrl.toString(),
            title: cand.title || doc.title || safeUrl.hostname,
            snippet: cand.snippet || doc.description || '',
            bodyText: doc.bodyText || '',
            ogImage: doc.ogImage || null,
            siteName: `키워드: ${kwRow.keyword}`,
            seedId: 0,
            publishedAt: ''
        });
        if (ok) savedCount += 1;
    }

    const statusMsg = savedCount > 0 ? `정상 (${savedCount}건 갱신)` : `본문 추출 실패 (${candidates.length}건 시도)`;
    await dbRun(
        `UPDATE webbot_keywords SET last_crawled_at = ?, last_status = ?, items_collected = items_collected + ? WHERE id = ?`,
        [Date.now(), statusMsg, savedCount, kwRow.id]
    );
    if (typeof pushLog === 'function') {
        pushLog(`키워드: ${kwRow.keyword}`, savedCount > 0 ? 'ok' : 'error', statusMsg, savedCount);
    }
    return savedCount;
}

async function runKeywordAutoCrawl(targetKeywordId = null, force = false, { pushLog } = {}) {
    await ensureTopicsSchema();
    const keywords = await listTopicKeywords();
    const now = Date.now();
    const targets = keywords.filter((kw) => {
        if (targetKeywordId) return Number(kw.id) === Number(targetKeywordId);
        if (!kw.enabled) return false;
        if (force) return true;
        return now - (kw.last_crawled_at || 0) >= (kw.interval_min || 360) * 60 * 1000;
    });

    let totalSaved = 0;
    for (const kw of targets) {
        totalSaved += await crawlSingleKeyword(kw, { pushLog });
    }
    return { crawledKeywords: targets.length, totalSaved };
}

function markRecentAutoLearnUrl(url) {
    const now = Date.now();
    if (autoLearnRecentUrls.size >= AUTO_LEARN_RECENT_MAX) {
        const oldest = autoLearnRecentUrls.keys().next().value;
        if (oldest) autoLearnRecentUrls.delete(oldest);
    }
    autoLearnRecentUrls.set(url, now);
}

function isRecentlyAutoLearned(url) {
    const ts = autoLearnRecentUrls.get(url);
    if (!ts) return false;
    if (Date.now() - ts > AUTO_LEARN_RECENT_TTL_MS) {
        autoLearnRecentUrls.delete(url);
        return false;
    }
    return true;
}

function pumpAutoLearnQueue() {
    if (autoLearnWorkerActive || autoLearnQueue.length === 0) return;
    autoLearnWorkerActive = true;
    const job = autoLearnQueue.shift();

    (async () => {
        const botOn = await isEngineEnabled('webBot');
        const autoOn = await getAutoLearnEnabled();
        if (!botOn || !autoOn) return;

        const safeUrl = await validateSafePublicUrl(job.url);
        if (!safeUrl) return;
        const doc = await fetchPageDocument(safeUrl.toString(), { fullBody: true, timeoutMs: 2400, skipWaitIfBusy: true });
        await incrementUsage('webBot', !doc.ok);
        if (!doc.ok) return;

        const ok = await saveBotDocument({
            url: safeUrl.toString(),
            title: job.title || doc.title || safeUrl.hostname,
            snippet: job.snippet || doc.description || '',
            bodyText: doc.bodyText || '',
            ogImage: job.thumbnail || doc.ogImage || null,
            siteName: job.siteName || doc.siteName || '검색자동축적',
            seedId: 0,
            publishedAt: ''
        });
        if (ok) autoLearnSavedCount += 1;
    })()
        .catch(() => {})
        .finally(() => {
            autoLearnWorkerActive = false;
            if (autoLearnQueue.length > 0) setTimeout(pumpAutoLearnQueue, 350);
        });
}

/**
 * 검색 시 상위 웹/블로그 문서를 백그라운드에서 조용히 색인 (응답 지연 0ms)
 */
function enqueueSearchAutoLearn(query, items = []) {
    const cleanQ = String(query || '').trim();
    if (cleanQ.length < 2 || !Array.isArray(items) || items.length === 0) return;
    if (!isSafePublicKeyword(cleanQ)) return;
    if (autoLearnEnabledCache === false) return;

    let added = 0;
    for (const it of items) {
        if (added >= 2 || autoLearnQueue.length >= AUTO_LEARN_QUEUE_MAX) break;
        const url = String(it?.link || '').trim();
        if (!url || !/^https?:\/\//i.test(url)) continue;
        if (isRecentlyAutoLearned(url)) continue;
        markRecentAutoLearnUrl(url);
        autoLearnQueue.push({
            url,
            title: stripTags(it.title),
            snippet: stripTags(it.snippet || it.description),
            thumbnail: it.thumbnail || null,
            siteName: String(it.siteName || it.source || '').trim()
        });
        added += 1;
    }
    if (added > 0) setTimeout(pumpAutoLearnQueue, 200);
}

async function getTopicsAdminSnapshot() {
    await ensureTopicsSchema();
    const [packs, keywords, autoLearnEnabled] = await Promise.all([
        listTopicPacksWithStatus(),
        listTopicKeywords(),
        getAutoLearnEnabled()
    ]);
    return {
        packs,
        keywords,
        autoLearn: {
            enabled: autoLearnEnabled,
            queueDepth: autoLearnQueue.length,
            sessionSaved: autoLearnSavedCount
        }
    };
}

module.exports = {
    TOPIC_PACKS,
    ensureTopicsSchema,
    getAutoLearnEnabled,
    setAutoLearnEnabled,
    listTopicPacksWithStatus,
    toggleTopicPack,
    listTopicKeywords,
    addTopicKeyword,
    toggleTopicKeyword,
    deleteTopicKeyword,
    crawlSingleKeyword,
    runKeywordAutoCrawl,
    enqueueSearchAutoLearn,
    getTopicsAdminSnapshot
};
