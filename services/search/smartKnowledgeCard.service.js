/**
 * 🧠 JG 통합 검색 - AI 지식 패널 카드 서비스 (smartKnowledgeCard.service.js)
 * - 인물 · TV/영화/책 · 레시피 · 비교표 · 의약품/건강 상식 · 백과 지식 카드 생성 (스키마 v2)
 * - 공개 검색 컨텍스트 재사용 + Gemini 우선(3000자) <-> 로컬 Ollama 폴백(1300자)
 * - 구버전(schemaVersion < 2) 또는 부실(facts 누락) 캐시 자동 업그레이드
 * - 규칙 11-3: 실제 AI 호출·폴백·오류만 선별적 감사 로그 기록 (캐시 히트·비대상 제외)
 */

const https = require('https');
const { portalDb } = require('../db');
const { getCachedSearchContext, buildPublicContextText, resolveGeminiKey, maskSensitiveInfo } = require('./searchAiBriefing.service');
const { searchExternal, isEngineEnabled, incrementUsage } = require('./externalSearch.service');
const { OLLAMA_HOST, getBalancedModel, getChatModel, getGemma4bModel, isOllamaFallbackForced } = require('../aiModelRouter.service');
const { ensureModelSlot } = require('../ai/aiModelWarmup.service');
const { getAiConfig } = require('../aiConfig.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { collectCardImages, collectCardLinks } = require('./smartKnowledgeAssets.service');
const {
    SCHEMA_VERSION,
    PRIVATE_QUERY_RE,
    detectKnowledgeCategory,
    extractCardSources,
    buildKnowledgePrompt,
    parseJsonSafe,
    sanitizeCardPayload
} = require('./smartKnowledgePrompt.service');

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
const GEMINI_CARD_MODELS = ['gemini-3.5-flash-lite'];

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

function isCardUpgradeNeeded(card) {
    if (!card || typeof card !== 'object') return true;
    if (Number(card.schemaVersion || 1) < SCHEMA_VERSION) return true;
    const hasFacts = Array.isArray(card.facts) && card.facts.length > 0;
    const hasCompare = Boolean(card.compareTable && Array.isArray(card.compareTable.rows) && card.compareTable.rows.length > 0);
    return !hasFacts && !hasCompare;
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
    const json = JSON.stringify(card);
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
        [queryKey, queryDisplay, category, json, String(card.model || ''), now, now, expiresAt],
        (err) => {
            if (err) return;
            portalDb.run(
                `DELETE FROM search_knowledge_cards
                 WHERE query_key NOT IN (
                   SELECT query_key FROM search_knowledge_cards ORDER BY updated_at DESC LIMIT ?
                 )`,
                [MAX_DB_CARDS],
                () => {}
            );
        }
    );
}

async function callOllamaJson(systemPrompt, userPrompt, opts = {}) {
    const model = opts.modelOverride || getBalancedModel() || getChatModel() || 'gemma4:e2b-it-qat';
    if (isOllamaFallbackForced()) {
        return { ok: false, model, aborted: false, forcedFallback: true };
    }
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
            options: { temperature: 0.2, num_ctx: /e2b/i.test(String(model || '')) ? 8192 : 4096, num_predict: 520 },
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
                maxOutputTokens: 1400,
                responseMimeType: 'application/json'
            }
        });
        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
            method: 'POST',
            agent: ipv4HttpsAgent,
            timeout: 14000,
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

    let fallbackStaleCard = null;
    if (!allowRefresh) {
        const memHit = knowledgeCache.get(cacheKey);
        if (memHit && memHit.expiresAt > now) {
            if (!isCardUpgradeNeeded(memHit.card)) {
                memHit.card = enrichCachedCardAssets(memHit.card);
                return { eligible: true, cached: true, updatedAt: memHit.updatedAt, card: memHit.card };
            }
            fallbackStaleCard = { card: memHit.card, updatedAt: memHit.updatedAt };
        }
        if (!fallbackStaleCard) {
            const dbHit = await loadCardFromDb(cacheKey);
            if (dbHit) {
                if (!isCardUpgradeNeeded(dbHit.card)) {
                    const enriched = enrichCachedCardAssets(dbHit.card);
                    setBoundedCache(cacheKey, { expiresAt: dbHit.expiresAt, updatedAt: dbHit.updatedAt, card: enriched });
                    return { eligible: true, cached: true, updatedAt: dbHit.updatedAt, card: enriched };
                }
                fallbackStaleCard = { card: dbHit.card, updatedAt: dbHit.updatedAt };
            }
        }
    } else {
        refreshCooldownMap.set(cacheKey, now);
        if (refreshCooldownMap.size > 100) {
            const oldest = refreshCooldownMap.keys().next().value;
            if (oldest !== undefined) refreshCooldownMap.delete(oldest);
        }
    }

    const ctx = allowRefresh ? null : getCachedSearchContext(userId, q);
    if (ctx?.smartWidget && SKIP_WIDGET_TYPES.has(ctx.smartWidget.type)) return { eligible: false };

    let external = ctx?.external || null;
    if (!external) external = await searchExternal(q, 'all', 1).catch(() => null);

    const category = detectKnowledgeCategory(q, external);
    if (!category) return fallbackStaleCard ? { eligible: true, cached: true, ...fallbackStaleCard } : { eligible: false };

    const geminiCtx = maskSensitiveInfo(buildPublicContextText(null, external, 3000, q));
    const localCtx = maskSensitiveInfo(buildPublicContextText(null, external, 1300, q));
    if (!geminiCtx || geminiCtx.length < 35) {
        return fallbackStaleCard ? { eligible: true, cached: true, ...fallbackStaleCard } : { eligible: false };
    }

    const mediaAssets = { ...collectCardImages(external, 4), links: collectCardLinks(q, external) };
    const sources = extractCardSources(external);
    const geminiPrompt = buildKnowledgePrompt(q, category, geminiCtx);
    const localPrompt = buildKnowledgePrompt(q, category, localCtx);
    const startMs = Date.now();
    const ttlMs = getCategoryTtlMs(category);

    const persistAndReturn = (card, routedMode, modelName, toolsUsed) => {
        const savedAt = Date.now();
        setBoundedCache(cacheKey, { expiresAt: savedAt + ttlMs, updatedAt: savedAt, card });
        saveCardToDb(cacheKey, q, category, card, ttlMs);
        incrementUsage('smartKnowledge', false).catch(() => {});
        recordAiAuditLog({
            user, requestType: 'search_knowledge', routedMode, model: modelName,
            toolsUsed, prompt: q, durationMs: savedAt - startMs, status: 'SUCCESS'
        });
        return { eligible: true, cached: false, updatedAt: savedAt, card };
    };

    const providerMode = getAiConfig().smartCardProvider || 'gemini_first';
    const extraTags = [
        ...(allowRefresh ? ['manual_refresh'] : []),
        ...(fallbackStaleCard ? ['auto_upgrade_v2'] : [])
    ];

    const tryGemini = async (isFallback) => {
        const geminiAllowed = await isEngineEnabled('geminiSummary').catch(() => true);
        const apiKey = geminiAllowed ? resolveGeminiKey() : '';
        if (!apiKey) return null;
        for (const mName of GEMINI_CARD_MODELS) {
            const gRes = await callGeminiJson(apiKey, mName, geminiPrompt.systemPrompt, geminiPrompt.userPrompt);
            if (!gRes.ok) continue;
            const card = sanitizeCardPayload(gRes.parsed, q, category, mediaAssets, `Gemini (${mName})`, sources);
            if (card) {
                const tools = ['search_knowledge_card', ...(isFallback ? ['cloud_fallback'] : []), ...extraTags];
                return persistAndReturn(card, 'search_cloud', mName, tools);
            }
        }
        return null;
    };

    const tryLocal = async (allowE4bRetry, isFallback) => {
        const e2bRes = await callOllamaJson(localPrompt.systemPrompt, localPrompt.userPrompt);
        if (e2bRes.ok) {
            const card = sanitizeCardPayload(e2bRes.parsed, q, category, mediaAssets, `로컬 AI (${e2bRes.model})`, sources);
            if (card) {
                return persistAndReturn(card, 'search_local', e2bRes.model, ['search_knowledge_card', isFallback ? 'local_fallback' : 'local_primary', ...extraTags]);
            }
        }
        const e4bModel = allowE4bRetry && !e2bRes.aborted ? getGemma4bModel() : '';
        if (e4bModel && e4bModel !== e2bRes.model) {
            await ensureModelSlot(e4bModel).catch(() => {});
            const e4bRes = await callOllamaJson(localPrompt.systemPrompt, localPrompt.userPrompt, { modelOverride: e4bModel, keepAlive: '5m', timeoutMs: 60000 });
            if (e4bRes.ok) {
                const card = sanitizeCardPayload(e4bRes.parsed, q, category, mediaAssets, `로컬 정밀 AI (${e4bRes.model})`, sources);
                if (card) return persistAndReturn(card, 'search_local_e4b', e4bRes.model, ['search_knowledge_card', 'local_e4b_retry', ...extraTags]);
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
    recordAiAuditLog({
        user, requestType: 'search_knowledge', routedMode: providerMode,
        model: providerMode === 'gemini_first' ? GEMINI_CARD_MODELS[0] : (getBalancedModel() || 'gemma4:e2b-it-qat'),
        toolsUsed: ['search_knowledge_card', ...extraTags], prompt: q, durationMs: Date.now() - startMs, status: 'ERROR'
    });
    return fallbackStaleCard ? { eligible: true, cached: true, ...fallbackStaleCard } : { eligible: false };
}

module.exports = { generateKnowledgeCard };
