/**
 * ✨ JG 통합 검색 - 100% 로컬 Ollama 전용 & 웹봇 본문 보강 AI 한눈에 요약 서비스 (searchAiBriefing.service.js)
 * - 1순위: 로컬 Ollama 모델(균형 모델 → 경량 대화 모델 순) SSE 스트리밍 (무제한·개인정보 100% 로컬 처리)
 * - 2순위 폴백(로컬 서버 오프라인 시): 2.5초 빠른 감지 후 웹봇 본문·내부·외부 검색 결과 즉시 구조화 정리
 * - [규칙 3-4] 민감 개인정보 마스킹 + 외부 AI API 미사용
 */

const { resolveSmartWidget } = require('./smartWidget.service');
const { searchAllInternal } = require('./internalSearch.service');
const { searchExternal } = require('./externalSearch.service');
const { enrichBriefingContextWithLiveBody } = require('./webBotLiveReader.service');
const { OLLAMA_HOST, getBalancedModel, getChatModel, getGemma4bModel, ensureModelSlot, restoreResidentModel, isOllamaFallbackForced } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const {
    resolveGeminiKey,
    hasGeminiKey,
    maskSensitiveInfo,
    cacheSearchContext,
    getCachedSearchContext,
    clearAiSummaryCache,
    buildPublicContextText,
    buildInternalContextText,
    buildPrompts,
    sanitizeLocalToken
} = require('./searchAiBriefingContext.service');

const INTERNAL_ONLY_TABS = new Set(['internal', 'memoCalendar', 'album', 'healthAsset']);
const PRIVATE_QUERY_REGEX = /(내\s*(메모|일정|혈압|약|복약|자산|계좌|앨범)|우리\s*(집|가족|위키|병원)|가족\s*일정)/i;

async function checkOllamaReachable(signal, timeoutMs = 2500) {
    if (signal?.aborted || isOllamaFallbackForced()) return false;
    const ctrl = new AbortController();
    const onParentAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(new URL('/api/tags', OLLAMA_HOST), {
            method: 'GET',
            signal: ctrl.signal
        });
        return res.ok;
    } catch (_) {
        return false;
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onParentAbort);
    }
}

async function streamLocalOllamaSummary(query, contextText, modelName, signal, callbacks, opts = {}) {
    if (!contextText || !modelName || signal?.aborted) {
        return { ok: false, aborted: Boolean(signal?.aborted), model: modelName };
    }
    const onToken = typeof callbacks === 'function' ? callbacks : callbacks?.onToken;
    const onThinking = typeof callbacks === 'object' ? callbacks?.onThinking : null;

    const { systemPrompt, userPrompt } = buildPrompts(query, contextText, true);
    const keepAlive = opts.keepAlive || '24h';
    const firstTokenTimeoutMs = opts.firstTokenTimeoutMs || 60000;
    const idleTimeoutMs = opts.idleTimeoutMs || 30000;
    const maxStreamTimeoutMs = opts.maxStreamTimeoutMs || 120000;
    const numPredict = opts.numPredict || 800;
    const numCtx = opts.numCtx || 8192;
    const isThinkingModel = /gemma4|qwen3/i.test(String(modelName || ''));

    const localCtrl = new AbortController();
    const onParentAbort = () => localCtrl.abort();
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
    let timeoutId = setTimeout(() => localCtrl.abort(), firstTokenTimeoutMs);
    let maxTimeoutId = setTimeout(() => localCtrl.abort(), maxStreamTimeoutMs);

    const resetIdleTimeout = () => {
        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => localCtrl.abort(), idleTimeoutMs);
    };

    let fullText = '';
    try {
        const reqBody = {
            model: modelName,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ],
            stream: true,
            keep_alive: keepAlive,
            options: { temperature: 0.2, num_ctx: numCtx, num_predict: numPredict }
        };
        if (isThinkingModel) {
            reqBody.think = Boolean(opts.think);
        }
        const res = await fetch(new URL('/api/chat', OLLAMA_HOST), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: localCtrl.signal,
            body: JSON.stringify(reqBody)
        });
        if (!res.ok || !res.body) return { ok: false, model: modelName };

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            resetIdleTimeout();
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const parsed = JSON.parse(trimmed);
                    const rawThink = parsed?.message?.thinking;
                    if (rawThink && typeof onThinking === 'function') {
                        onThinking(rawThink);
                    }
                    const rawTok = parsed?.message?.content;
                    if (rawTok) {
                        const tok = sanitizeLocalToken(rawTok);
                        fullText += tok;
                        if (typeof onToken === 'function') onToken(tok);
                    }
                } catch (_) {}
            }
        }
        return { ok: Boolean(fullText.trim()), partial: Boolean(fullText), model: modelName };
    } catch (err) {
        if (signal?.aborted) return { ok: false, aborted: true, model: modelName };
        console.warn(`[Search AI Ollama] ${modelName} 실패:`, err.message);
        return { ok: false, partial: Boolean(fullText), model: modelName };
    } finally {
        clearTimeout(timeoutId);
        clearTimeout(maxTimeoutId);
        if (signal) signal.removeEventListener('abort', onParentAbort);
    }
}

function buildInstantInternalSummary(query, ctx, liveItems = []) {
    const lines = [];
    const w = ctx?.smartWidget;
    if (w && w.data) {
        if (w.type === 'weather') {
            lines.push(`- **날씨**: ${w.data.city} ${w.data.condition}, 기온 **${w.data.temp}** (습도 ${w.data.humidity || '-'})`);
        } else if (w.type === 'regionComposite' && w.data.weather) {
            const rw = w.data.weather;
            lines.push(`- **지역 날씨**: ${w.data.regionName || rw.city} ${rw.condition}, 기온 **${rw.temp}** (미세먼지 ${rw.pm10_grade || '-'})`);
        } else if (w.type === 'exchange') {
            lines.push(`- **환율**: ${w.data.amount} ${w.data.currency} = **${w.data.convertedKrw}원**`);
        } else if (w.type === 'calculator') {
            lines.push(`- **계산**: ${w.data.expression} = **${w.data.result}**`);
        }
    }

    const r = ctx?.internal?.results || {};
    const addSection = (label, arr, formatter) => {
        if (!Array.isArray(arr) || arr.length === 0) return;
        const preview = arr.slice(0, 2).map(formatter).filter(Boolean).join(' / ');
        if (preview) lines.push(`- **${label} (${arr.length}건)**: ${preview}`);
    };

    addSection('내 메모', r.memos, (m) => `**${m.title}**${m.content ? ` (${String(m.content).slice(0, 45).trim()})` : ''}`);
    addSection('일정', r.calendar, (c) => `${c.event_date || ''} **${c.title}**`.trim());
    addSection('가족 위키', r.wiki, (wk) => `**${wk.title}**`);
    addSection('뉴스', r.news, (n) => `**${n.title}**`);
    addSection('웹봇 수집', r.botDocs, (d) => `**${d.title}**`);
    addSection('저장 클립', r.savedClips, (cl) => `**${cl.title}**`);
    addSection('병원', r.hospitals, (h) => `**${h.name || h.hospital_name || ''}**`);
    addSection('약', r.medications, (m) => `**${m.name || m.med_name || ''}**`);
    addSection('자산', r.assets, (a) => `**${a.symbol || ''} ${a.full_name || ''}**`.trim());
    if (Array.isArray(r.album) && r.album.length > 0) {
        lines.push(`- **사진첩**: 관련 사진 **${r.album.length}장**`);
    }
    if (Array.isArray(r.kindergarten) && r.kindergarten.length > 0) {
        lines.push(`- **알림장**: 관련 기록 **${r.kindergarten.length}건**`);
    }

    if (Array.isArray(liveItems) && liveItems.length > 0) {
        liveItems.slice(0, 2).forEach((item) => {
            const snippet = String(item.content || '').replace(/\s+/g, ' ').slice(0, 130).trim();
            if (snippet) lines.push(`- **${item.title}**: ${snippet}${item.content.length > 130 ? '...' : ''}`);
        });
    }

    if (lines.length < 2) {
        const ext = ctx?.external || {};
        if (ext.wikipedia?.extract) {
            lines.push(`- **백과**: ${String(ext.wikipedia.extract).slice(0, 140).trim()}...`);
        }
        const naverDocs = [
            ...(ext.naver?.web || []),
            ...(ext.naver?.news || []),
            ...(ext.naver?.blog || [])
        ];
        naverDocs.slice(0, 2).forEach((n) => {
            lines.push(`- **${n.title}**: ${String(n.description || '').slice(0, 95).trim()}`);
        });
        (ext.google?.items || []).slice(0, 2).forEach((g) => {
            lines.push(`- **${g.title}**: ${String(g.description || '').slice(0, 95).trim()}`);
        });
    }

    if (lines.length === 0) return '';
    return `'${query}' 검색 결과 핵심을 바로 정리해 드렸어요.\n\n${lines.join('\n')}`;
}

async function streamSearchAiSummary(req, res, rawQuery, activeTab = 'all', options = {}) {
    const q = (rawQuery || '').trim().slice(0, 120);
    if (!q) {
        return res.status(400).json({ success: false, message: '검색어가 필요합니다.' });
    }
    const isPrecisionMode = Boolean(options?.precision);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const sendEvent = (payload) => {
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
    };

    const controller = new AbortController();
    controller.signal._abortCtrl = controller;
    res.on('close', () => {
        if (!res.writableFinished) {
            try { controller.abort(); } catch (_) {}
        }
    });

    try {
        const userId = req.user?.username || 'admin';
        let ctx = getCachedSearchContext(userId, q);
        if (!ctx) {
            const [smartWidget, internal, external] = await Promise.all([
                resolveSmartWidget(q, req.user).catch(() => null),
                searchAllInternal(q, req.user).catch(() => ({ total: 0, results: {} })),
                searchExternal(q, 'all').catch(() => ({}))
            ]);
            ctx = { smartWidget, internal, external };
            cacheSearchContext(userId, q, ctx);
        }

        const basePublicContext = buildPublicContextText(ctx.smartWidget, ctx.external, 2200, q);
        const internalContext = buildInternalContextText(ctx.internal, 1200);
        const internalTotal = Number(ctx.internal?.total || 0);

        const isPrivateTab = INTERNAL_ONLY_TABS.has(String(activeTab || 'all'));
        const isPrivateQuery = PRIVATE_QUERY_REGEX.test(q) && Boolean(internalContext);

        let webBotResult = { text: '', count: 0, items: [] };
        if (!isPrivateTab && !isPrivateQuery && ctx.external) {
            webBotResult = await enrichBriefingContextWithLiveBody(q, ctx.external, basePublicContext, {
                maxUrls: 2,
                timeoutMs: 3500
            }).catch(() => ({ text: '', count: 0, items: [] }));
        }

        const publicContext = [webBotResult.text, basePublicContext].filter(Boolean).join('\n').slice(0, 2000);

        if (!publicContext && !internalContext) {
            sendEvent({ token: `'${q}'에 대해 참고할 내부·외부 검색 자료가 충분하지 않습니다.` });
            sendEvent({ done: true });
            return res.end();
        }

        const localContext = (isPrivateTab || isPrivateQuery
            ? [internalContext, publicContext]
            : [publicContext, internalContext]
        ).filter(Boolean).join('\n\n').slice(0, 2200);

        const aiStartMs = Date.now();
        const balancedModel = getBalancedModel() || 'gemma4:e2b-it-qat';
        const chatModel = getChatModel() || 'gemma4:e2b-it-qat';
        const precisionModel = getGemma4bModel() || 'gemma4:e2b-it-qat';
        const rawCandidates = isPrecisionMode
            ? [precisionModel, balancedModel, chatModel]
            : [balancedModel, chatModel];
        const candidateModels = [...new Set(rawCandidates.filter(Boolean))];

        let ollamaOnline = false;
        if (localContext) {
            ollamaOnline = await checkOllamaReachable(controller.signal, 2500);
            if (controller.signal.aborted) {
                if (!res.writableEnded) res.end();
                return;
            }
        }

        if (ollamaOnline && localContext) {
            for (const modelName of candidateModels) {
                const usingPrecisionModel = isPrecisionMode && modelName === precisionModel;
                let sentMeta = false;
                const ensureMeta = () => {
                    if (sentMeta) return;
                    sentMeta = true;
                    sendEvent({
                        meta: {
                            mode: 'local',
                            model: modelName,
                            precision: usingPrecisionModel,
                            canUpgrade: !usingPrecisionModel && Boolean(precisionModel),
                            internalTotal,
                            webBotCount: webBotResult.count
                        }
                    });
                };
                const slot = await ensureModelSlot(modelName);
                if (slot && (slot.offline || slot.forcedFallback)) break;
                if (controller.signal.aborted) {
                    if (!res.writableEnded) res.end();
                    return;
                }
                const usingE4b = usingPrecisionModel && /e4b/i.test(modelName);
                let localRes;
                try {
                    localRes = await streamLocalOllamaSummary(q, localContext, modelName, controller.signal, {
                        onThinking: (tok) => {
                            ensureMeta();
                            sendEvent({ thinking: tok });
                        },
                        onToken: (tok) => {
                            ensureMeta();
                            sendEvent({ token: tok });
                        }
                    }, usingE4b ? {
                        keepAlive: '2m',
                        firstTokenTimeoutMs: 45000,
                        idleTimeoutMs: 30000,
                        maxStreamTimeoutMs: 120000,
                        numPredict: 1000,
                        numCtx: 3072,
                        think: true
                    } : {
                        keepAlive: '24h',
                        firstTokenTimeoutMs: 18000,
                        idleTimeoutMs: 20000,
                        maxStreamTimeoutMs: 90000,
                        numPredict: 550,
                        numCtx: 8192,
                        think: Boolean(usingPrecisionModel)
                    });
                } finally {
                    if (usingE4b) void restoreResidentModel(modelName).catch(() => {});
                }
                if (localRes.aborted) {
                    if (!res.writableEnded) res.end();
                    return;
                }
                if (localRes.ok || localRes.partial) {
                    recordAiAuditLog({
                        user: req.user,
                        requestType: 'search_summary',
                        routedMode: usingPrecisionModel ? 'search_local_precision' : 'search_local',
                        model: localRes.model || modelName,
                        toolsUsed: webBotResult.count > 0 ? ['search_ai_summary', 'webbot_live'] : ['search_ai_summary'],
                        prompt: q,
                        durationMs: Date.now() - aiStartMs,
                        status: localRes.ok ? 'SUCCESS' : 'PARTIAL'
                    });
                    sendEvent({ done: true });
                    return res.end();
                }
            }
        }

        // 로컬 AI 오프라인/실패 시: 외부 AI 미사용, 웹봇 본문+검색 결과 즉시 구조화 정리
        const instantText = buildInstantInternalSummary(q, ctx, webBotResult.items);
        recordAiAuditLog({
            user: req.user,
            requestType: 'search_summary',
            routedMode: 'search_instant',
            model: ollamaOnline ? 'instant-fallback' : 'ollama-offline',
            toolsUsed: webBotResult.count > 0 ? ['search_ai_summary', 'webbot_live', 'local_fallback'] : ['search_ai_summary', 'local_fallback'],
            prompt: q,
            durationMs: Date.now() - aiStartMs,
            status: 'FALLBACK'
        });
        sendEvent({
            meta: {
                mode: 'instant',
                offline: !ollamaOnline,
                internalTotal,
                webBotCount: webBotResult.count
            }
        });
        sendEvent({
            token: instantText || `'${q}'에 대해 요약할 검색 결과가 충분하지 않습니다.`
        });
        sendEvent({ done: true });
        res.end();
    } catch (err) {
        if (err.name !== 'AbortError' && err.message !== 'ABORTED') {
            recordAiAuditLog({
                user: req.user,
                requestType: 'search_summary',
                routedMode: 'search_local',
                model: getBalancedModel() || getChatModel() || 'gemma4:e2b-it-qat',
                toolsUsed: ['search_ai_summary'],
                prompt: q,
                durationMs: 0,
                status: 'ERROR'
            });
            sendEvent({ error: 'AI 요약 생성 중 오류가 발생했습니다.' });
        }
        if (!res.writableEnded) res.end();
    }
}

module.exports = {
    streamSearchAiSummary,
    cacheSearchContext,
    getCachedSearchContext,
    buildPublicContextText,
    resolveGeminiKey,
    maskSensitiveInfo,
    clearAiSummaryCache,
    hasGeminiKey
};
