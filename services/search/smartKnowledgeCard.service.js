/**
 * 🧠 JG 통합 검색 - AI 지식 패널 카드 서비스 (smartKnowledgeCard.service.js)
 * - 인물 · TV/영화/책 · 레시피 · 비교표 · 의약품/건강 상식 · 백과 지식 카드 생성
 * - 공개 검색 컨텍스트 재사용 + 로컬 Ollama(JSON 모드) -> Gemini(공개 전용) 폴백
 * - 규칙 11-3: 실제 AI 호출·폴백·오류만 선별적 감사 로그 기록 (캐시 히트·비대상 제외)
 */

const https = require('https');
const { portalDb } = require('../db');
const { getCachedSearchContext, buildPublicContextText, resolveGeminiKey, maskSensitiveInfo } = require('./searchAiBriefing.service');
const { searchExternal, isEngineEnabled, incrementUsage } = require('./externalSearch.service');
const { OLLAMA_HOST, getBalancedModel, getChatModel, getGemma4bModel } = require('../aiModelRouter.service');
const { ensureModelSlot } = require('../ai/aiModelWarmup.service');
const { getAiConfig } = require('../aiConfig.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { collectCardImages, collectCardLinks } = require('./smartKnowledgeAssets.service');

const ipv4HttpsAgent = new https.Agent({ family: 4 });
const MAX_MEM_CACHE_ITEMS = 80;
const MAX_DB_CARDS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_TTL_MS = 180 * DAY_MS;
const SHORT_TTL_MS = 30 * DAY_MS;
const REFRESH_COOLDOWN_MS = 15 * 1000;
const LONG_TTL_CATEGORIES = new Set(['recipe', 'medicine', 'concept']);

const knowledgeCache = new Map();
const refreshCooldownMap = new Map();
let dbTableReady = false;

const SKIP_WIDGET_TYPES = new Set([
    'weather', 'exchange', 'calculator', 'unit', 'market', 'stockQuote', 'cryptoQuote',
    'worldTime', 'dateCalc', 'colorCode', 'lotto', 'dictionary', 'regionComposite', 'map',
    'personalHealth', 'personalSchedule', 'personalMemo'
]);
const PRIVATE_QUERY_RE = /(내\s*(메모|일정|혈압|약|복약|자산|계좌|앨범)|우리\s*(집|가족|위키|병원)|가족\s*일정)/i;
const GEMINI_CARD_MODELS = ['gemini-3.5-flash-lite'];

const CATEGORY_META = {
    person: { badge: '👤 인물 정보', icon: '👤', factHint: '직업/신분, 출생·재위, 소속/왕조, 대표 업적·작품 중 확인된 4~5개' },
    media: { badge: '🎬 작품 · 프로그램 정보', icon: '🎬', factHint: '구분(드라마/예능/영화/도서), 방송사/플랫폼, 방영/개봉, 장르, 주요 출연진/저자 중 4~5개' },
    recipe: { badge: '🍳 레시피 카드', icon: '🍳', factHint: '조리시간, 난이도, 기준 분량, 핵심 재료 요약 등 3~4개 (bullets에 조리 순서 4~5단계)' },
    compare: { badge: '⚖️ 한눈에 비교', icon: '⚖️', factHint: '비교 대상별 핵심 차이(가격대, 성능, 특징, 추천 대상) 4~5개' },
    medicine: { badge: '💊 의약품 · 건강 상식', icon: '💊', factHint: '분류, 주요 성분/원인, 효능·증상, 복용/대처 팁 등 4개' },
    concept: { badge: '📚 지식 카드', icon: '📚', factHint: '분류, 핵심 정의, 주요 특징, 관련 키워드 등 3~4개' }
};

function ensureKnowledgeTable() {
    if (dbTableReady || !portalDb) return;
    dbTableReady = true;
    portalDb.serialize(() => {
        portalDb.run(`
            CREATE TABLE IF NOT EXISTS search_knowledge_cards (
                query_key TEXT PRIMARY KEY,
                query_display TEXT NOT NULL,
                category TEXT NOT NULL,
                card_json TEXT NOT NULL,
                model TEXT DEFAULT '',
                hit_count INTEGER DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )
        `);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_knowledge_updated ON search_knowledge_cards (updated_at DESC)`);
    });
}

function normalizeQueryKey(q) {
    return String(q || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function getCategoryTtlMs(category) {
    return LONG_TTL_CATEGORIES.has(category) ? LONG_TTL_MS : SHORT_TTL_MS;
}

function setBoundedCache(key, value) {
    if (knowledgeCache.size >= MAX_MEM_CACHE_ITEMS) {
        const oldest = knowledgeCache.keys().next().value;
        if (oldest !== undefined) knowledgeCache.delete(oldest);
    }
    knowledgeCache.set(key, value);
}

function loadCardFromDb(queryKey) {
    ensureKnowledgeTable();
    if (!portalDb) return Promise.resolve(null);
    return new Promise((resolve) => {
        const now = Date.now();
        portalDb.get(
            `SELECT card_json, updated_at, expires_at FROM search_knowledge_cards WHERE query_key = ? AND expires_at > ?`,
            [queryKey, now],
            (err, row) => {
                if (err || !row || !row.card_json) return resolve(null);
                try {
                    const card = JSON.parse(row.card_json);
                    portalDb.run(
                        `UPDATE search_knowledge_cards SET hit_count = hit_count + 1 WHERE query_key = ?`,
                        [queryKey],
                        () => {}
                    );
                    resolve({ card, updatedAt: row.updated_at, expiresAt: row.expires_at });
                } catch (_) {
                    resolve(null);
                }
            }
        );
    });
}

function saveCardToDb(queryKey, queryDisplay, category, card, ttlMs) {
    ensureKnowledgeTable();
    if (!portalDb) return;
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const cardJson = JSON.stringify(card);
    portalDb.run(
        `INSERT INTO search_knowledge_cards (query_key, query_display, category, card_json, model, hit_count, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(query_key) DO UPDATE SET
            query_display = excluded.query_display,
            category = excluded.category,
            card_json = excluded.card_json,
            model = excluded.model,
            updated_at = excluded.updated_at,
            expires_at = excluded.expires_at`,
        [queryKey, queryDisplay, category, cardJson, card.model || '', now, now, expiresAt],
        (err) => {
            if (err) return;
            portalDb.run(`DELETE FROM search_knowledge_cards WHERE expires_at <= ?`, [now], () => {});
            portalDb.run(
                `DELETE FROM search_knowledge_cards WHERE query_key IN (
                    SELECT query_key FROM search_knowledge_cards ORDER BY updated_at DESC LIMIT -1 OFFSET ?
                )`,
                [MAX_DB_CARDS],
                () => {}
            );
        }
    );
}

function detectKnowledgeCategory(query, external) {
    const q = String(query || '').trim();
    if (!q || q.length < 2 || q.length > 60 || PRIVATE_QUERY_RE.test(q)) return null;

    if (/(vs|VS|비교|차이|차이점|뭐가\s*나아)/.test(q)) return 'compare';
    if (/(레시피|만드는\s*법|만들기|요리법|끓이는\s*법|볶는\s*법|황금레시피)/.test(q)) return 'recipe';
    if (/(효능|부작용|성분|복용법|증상|원인|치료법|타이레놀|이부프로펜|아세트아미노펜|감기약|해열제|진통제|항생제)/.test(q)) return 'medicine';
    if (/(드라마|예능|영화|애니|웹툰|방송|프로그램|출연진|몇부작|방영|줄거리|결말|도서|책\s*추천|소설)/.test(q)) return 'media';
    if (/(프로필|나이|출생|배우|가수|감독|작가|선수|정치인|인물|키|학력|소속사|대왕|왕|황제|장군|위인|선생|대통령)/.test(q)) return 'person';

    // 위키백과 요약이나 네이버 백과가 뚜렷할 때 자동 감지
    const wikiText = `${external?.wikipedia?.title || ''} ${external?.wikipedia?.extract || ''}`;
    if (wikiText.length > 40) {
        if (/(출생|태어났|배우|가수|감독|선수|정치인|작가|기업인|코미디언|방송인|재위|국왕|대왕|황제|장군|독립운동가|학자|철학자|과학자|왕조)/.test(wikiText)) return 'person';
        if (/(텔레비전|드라마|예능|영화|방영|개봉|감독|출연|연재|소설|만화)/.test(wikiText)) return 'media';
        if (/(의약품|진통제|해열제|질환|질병|증상|바이러스)/.test(wikiText)) return 'medicine';
        return 'concept';
    }
    if ((external?.naver?.encyc || []).length > 0) return 'concept';

    return null;
}

function buildKnowledgePrompt(query, category, contextText) {
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const systemPrompt = [
        '당신은 JG 통합 검색의 지식 패널 정리 엔진입니다.',
        '반드시 제공된 검색 자료만을 근거로 자연스러운 한국어 JSON 객체 1개만 출력하세요.',
        '없는 사실이나 수치를 지어내지 말고, 자료에 없는 항목은 생략하세요.',
        'facts의 label과 value를 포함한 모든 텍스트는 반드시 자연스러운 한국어로 작성하세요(영문 키 금지).',
        'summary는 한눈에 들어오도록 1~2문장(최대 110자)으로 매우 간결하게 작성하세요.',
        'tags는 핵심 키워드 2~3개(각 10자 이내 짧은 단어)로 뽑으세요.',
        '출력 JSON 스키마: {"title":"제목","subtitle":"짧은 분류/부제","tags":["키워드1","키워드2"],"summary":"1~2문장 핵심 요약","facts":[{"label":"한국어 항목명","value":"간결한 값"}],"bullets":["핵심 포인트 또는 단계"]}'
    ].join(' ');
    const userPrompt = [
        `검색어: "${query}"`,
        `카드 유형: ${meta.badge}`,
        `facts 작성 지침: ${meta.factHint}`,
        '',
        '[공개 검색 자료]',
        contextText,
        '',
        '위 자료를 바탕으로 JSON 객체만 반환하세요.'
    ].join('\n');
    return { systemPrompt, userPrompt };
}

function parseJsonSafe(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return null;
    const cleaned = txt.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        return JSON.parse(cleaned.slice(start, end + 1));
    } catch (_) {
        return null;
    }
}

function sanitizeCardPayload(parsed, query, category, mediaAssets, modelLabel) {
    if (!parsed || typeof parsed !== 'object') return null;
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const title = String(parsed.title || query).trim().slice(0, 60);
    const subtitle = String(parsed.subtitle || '').trim().slice(0, 80);
    const summary = String(parsed.summary || '').trim().slice(0, 220);
    const tags = Array.isArray(parsed.tags)
        ? parsed.tags.map((t) => String(t || '').trim().slice(0, 16)).filter(Boolean).slice(0, 3)
        : [];
    const facts = Array.isArray(parsed.facts)
        ? parsed.facts
            .filter((f) => f && f.label && f.value)
            .slice(0, 6)
            .map((f) => ({
                label: String(f.label).trim().slice(0, 24),
                value: String(f.value).trim().slice(0, 90)
            }))
        : [];
    const bullets = Array.isArray(parsed.bullets)
        ? parsed.bullets
            .map((b) => String(b || '').trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 6)
        : [];

    if (!summary && facts.length === 0) return null;

    const thumbnail = typeof mediaAssets === 'string' ? mediaAssets : (mediaAssets?.thumbnail || null);
    const images = Array.isArray(mediaAssets?.images) ? mediaAssets.images.slice(0, 4) : [];
    const links = Array.isArray(mediaAssets?.links) ? mediaAssets.links.slice(0, 3) : [];

    return {
        category,
        badge: meta.badge,
        title,
        subtitle,
        tags,
        summary,
        facts,
        bullets,
        thumbnail,
        images,
        links,
        caution: category === 'medicine'
            ? '※ 이 정보는 검색 자료를 정리한 참고용이며, 정확한 진단·복용은 의사·약사와 상담하세요.'
            : null,
        model: modelLabel
    };
}

async function callOllamaJson(systemPrompt, userPrompt, opts = {}) {
    const model = opts.modelOverride || getBalancedModel() || getChatModel() || 'gemma4:e2b-it-qat';
    const keepAlive = opts.keepAlive || '24h';
    const timeoutMs = opts.timeoutMs || 55000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const reqBody = {
            model,
            stream: false,
            format: 'json',
            keep_alive: keepAlive,
            options: { temperature: 0.2, num_ctx: 4096, num_predict: 520 },
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ]
        };
        if (/gemma4|qwen3\.5/i.test(String(model || ''))) {
            reqBody.think = false;
        }
        const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(reqBody)
        });
        if (!res.ok) {
            console.warn(`[KnowledgeCard Ollama] ${model} HTTP ${res.status}`);
            return { ok: false, model, aborted: false };
        }
        const data = await res.json();
        const text = data?.message?.content || '';
        const parsed = parseJsonSafe(text);
        if (!parsed) {
            console.warn(`[KnowledgeCard Ollama] ${model} JSON 파싱 실패 (done=${data?.done_reason || 'unknown'}, len=${text.length})`);
        }
        return { ok: Boolean(parsed), parsed, model, aborted: false };
    } catch (err) {
        const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
        console.warn(`[KnowledgeCard Ollama] ${model} 실패 (${aborted ? '타임아웃' : '오류'}):`, err.message);
        return { ok: false, model, aborted };
    } finally {
        clearTimeout(timer);
    }
}

function callGeminiJson(apiKey, modelName, systemPrompt, userPrompt) {
    return new Promise((resolve) => {
        const payload = JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
                temperature: 0.2,
                maxOutputTokens: 1024,
                responseMimeType: 'application/json'
            }
        });
        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
            method: 'POST',
            agent: ipv4HttpsAgent,
            timeout: 12000,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
                'Content-Length': Buffer.byteLength(payload)
            }
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => { chunks.push(c); });
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    console.warn(`[KnowledgeCard Gemini] ${modelName} HTTP ${res.statusCode}`);
                    return resolve({ ok: false });
                }
                try {
                    const json = JSON.parse(body);
                    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                    const parsed = parseJsonSafe(text);
                    resolve({ ok: Boolean(parsed), parsed, model: modelName });
                } catch (_) {
                    resolve({ ok: false });
                }
            });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
        req.on('error', () => resolve({ ok: false }));
        req.write(payload);
        req.end();
    });
}

async function generateKnowledgeCard(user, rawQuery, options = {}) {
    const q = String(rawQuery || '').trim().slice(0, 100);
    if (!q || q.length < 2 || PRIVATE_QUERY_RE.test(q)) return { eligible: false };

    const enabled = await isEngineEnabled('smartKnowledge').catch(() => true);
    if (!enabled) return { eligible: false, disabled: true };

    const cacheKey = normalizeQueryKey(q);
    const now = Date.now();
    const wantsRefresh = Boolean(options.refresh);
    const lastRefresh = refreshCooldownMap.get(cacheKey) || 0;
    const allowRefresh = wantsRefresh && (now - lastRefresh >= REFRESH_COOLDOWN_MS);

    const userId = user?.username || 'admin';
    const enrichCachedCardAssets = (card) => {
        if (!card) return card;
        const needsImages = !(card.thumbnail && Array.isArray(card.images) && card.images.length > 0);
        const needsLinks = !(Array.isArray(card.links) && card.links.length > 0);
        if (!needsImages && !needsLinks) return card;
        const cachedCtx = getCachedSearchContext(userId, q);
        if (!cachedCtx?.external) return card;
        const assets = needsImages ? collectCardImages(cachedCtx.external, 4) : null;
        const links = needsLinks ? collectCardLinks(q, cachedCtx.external) : card.links;
        const hasNewImages = assets && (assets.thumbnail || assets.images.length > 0);
        const hasNewLinks = needsLinks && Array.isArray(links) && links.length > 0;
        if (!hasNewImages && !hasNewLinks) return card;
        return {
            ...card,
            thumbnail: card.thumbnail || assets?.thumbnail || null,
            images: Array.isArray(card.images) && card.images.length > 0 ? card.images : (assets?.images || []),
            links: Array.isArray(card.links) && card.links.length > 0 ? card.links : links
        };
    };

    if (!allowRefresh) {
        const memHit = knowledgeCache.get(cacheKey);
        if (memHit && memHit.expiresAt > now) {
            const enriched = enrichCachedCardAssets(memHit.card);
            memHit.card = enriched;
            return { eligible: true, cached: true, updatedAt: memHit.updatedAt, card: enriched };
        }
        const dbHit = await loadCardFromDb(cacheKey);
        if (dbHit) {
            const enriched = enrichCachedCardAssets(dbHit.card);
            setBoundedCache(cacheKey, { expiresAt: dbHit.expiresAt, updatedAt: dbHit.updatedAt, card: enriched });
            return { eligible: true, cached: true, updatedAt: dbHit.updatedAt, card: enriched };
        }
    } else {
        refreshCooldownMap.set(cacheKey, now);
        if (refreshCooldownMap.size > 100) {
            const oldest = refreshCooldownMap.keys().next().value;
            if (oldest !== undefined) refreshCooldownMap.delete(oldest);
        }
    }

    let ctx = allowRefresh ? null : getCachedSearchContext(userId, q);
    if (ctx?.smartWidget && SKIP_WIDGET_TYPES.has(ctx.smartWidget.type)) {
        return { eligible: false };
    }

    let external = ctx?.external || null;
    if (!external) {
        external = await searchExternal(q, 'all', 1).catch(() => null);
    }

    const category = detectKnowledgeCategory(q, external);
    if (!category) return { eligible: false };

    const contextText = maskSensitiveInfo(buildPublicContextText(null, external, 1300));
    if (!contextText || contextText.length < 35) return { eligible: false };

    const mediaAssets = {
        ...collectCardImages(external, 4),
        links: collectCardLinks(q, external)
    };
    const { systemPrompt, userPrompt } = buildKnowledgePrompt(q, category, contextText);
    const startMs = Date.now();
    const ttlMs = getCategoryTtlMs(category);

    const persistAndReturn = (card, routedMode, modelName, toolsUsed) => {
        const savedAt = Date.now();
        setBoundedCache(cacheKey, { expiresAt: savedAt + ttlMs, updatedAt: savedAt, card });
        saveCardToDb(cacheKey, q, category, card, ttlMs);
        incrementUsage('smartKnowledge', false).catch(() => {});
        recordAiAuditLog({
            user,
            requestType: 'search_knowledge',
            routedMode,
            model: modelName,
            toolsUsed,
            prompt: q,
            durationMs: savedAt - startMs,
            status: 'SUCCESS'
        });
        return { eligible: true, cached: false, updatedAt: savedAt, card };
    };

    const providerMode = getAiConfig().smartCardProvider || 'local_first';

    const tryGemini = async (isFallback) => {
        const geminiAllowed = await isEngineEnabled('geminiSummary').catch(() => true);
        const apiKey = geminiAllowed ? resolveGeminiKey() : '';
        if (!apiKey) return null;
        for (const mName of GEMINI_CARD_MODELS) {
            const gRes = await callGeminiJson(apiKey, mName, systemPrompt, userPrompt);
            if (!gRes.ok) continue;
            const card = sanitizeCardPayload(gRes.parsed, q, category, mediaAssets, `Gemini (${mName})`);
            if (card) {
                const tools = ['search_knowledge_card'];
                if (isFallback) tools.push('cloud_fallback');
                if (allowRefresh) tools.push('manual_refresh');
                return persistAndReturn(card, 'search_cloud', mName, tools);
            }
        }
        return null;
    };

    const tryLocal = async (allowE4bRetry, isFallback) => {
        const e2bRes = await callOllamaJson(systemPrompt, userPrompt);
        if (e2bRes.ok) {
            const card = sanitizeCardPayload(e2bRes.parsed, q, category, mediaAssets, `로컬 AI (${e2bRes.model})`);
            if (card) return persistAndReturn(card, 'search_local', e2bRes.model, ['search_knowledge_card', isFallback ? 'local_fallback' : 'local_primary', ...(allowRefresh ? ['manual_refresh'] : [])]);
        }
        const e4bModel = allowE4bRetry && !e2bRes.aborted ? getGemma4bModel() : '';
        if (e4bModel && e4bModel !== e2bRes.model) {
            await ensureModelSlot(e4bModel).catch(() => {});
            const e4bRes = await callOllamaJson(systemPrompt, userPrompt, { modelOverride: e4bModel, keepAlive: '5m', timeoutMs: 60000 });
            if (e4bRes.ok) {
                const card = sanitizeCardPayload(e4bRes.parsed, q, category, mediaAssets, `로컬 정밀 AI (${e4bRes.model})`);
                if (card) return persistAndReturn(card, 'search_local_e4b', e4bRes.model, ['search_knowledge_card', 'local_e4b_retry', ...(allowRefresh ? ['manual_refresh'] : [])]);
            }
        }
        return null;
    };

    const result = providerMode === 'gemini_first'
        ? (await tryGemini(false)) || (await tryLocal(false, true))
        : providerMode === 'local_only'
            ? await tryLocal(true, false)
            : (await tryLocal(true, false)) || (await tryGemini(true));
    if (result) return result;

    incrementUsage('smartKnowledge', true).catch(() => {});
    recordAiAuditLog({ user, requestType: 'search_knowledge', routedMode: providerMode, model: getBalancedModel() || 'gemma4:e2b-it-qat', toolsUsed: ['search_knowledge_card', ...(allowRefresh ? ['manual_refresh'] : [])], prompt: q, durationMs: Date.now() - startMs, status: 'ERROR' });
    return { eligible: false };
}

module.exports = {
    generateKnowledgeCard
};
