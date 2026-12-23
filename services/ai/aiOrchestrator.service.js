/**
 * 🎯 JG 포털 AI 비서 - 전체 에이전트 오케스트레이터 (aiOrchestrator.service.js)
 * - [핵심 역할] 인텐트 판별 -> 3계층 도구 병렬 실행 -> 프롬프트 조립 -> SSE 스트리밍
 * - [무장애 설계] Ollama 오프라인 시 0.1초 내 규칙 브리핑 자동 폴백
 * - [보안 강화] 관리자 전용 질의 가족 계정 접근 시 안내 메시지 즉시 반환
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const {
    DEFAULT_OLLAMA_HOST,
    streamChatToClient,
    ensureKoreanEnglishPair,
    splitThinkStream,
    ollamaDispatcher
} = require('./aiStreamClient.service');
const { ensureModelSlot, restoreResidentModel, isOllamaFallbackForced } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { detectPromptInjection } = require('./aiGuardrails.service');
const { handleActionIntent } = require('../aiActionAgent.service');
const { buildOfflineChatFallback } = require('./aiSearchGrounding.service');
const {
    resolveActionUserName,
    resolveNeededTools,
    checkUnauthorizedAdminQuery,
    prepareOrchestrationContext
} = require('./aiOrchestratorContext.service');

function writeAudit(user, startMs, fields) {
    recordAiAuditLog({ user, durationMs: Date.now() - startMs, ...fields });
}

function checkAndLogPolicyBlock({ prompt, user, reqStartMs }) {
    const injectionCheck = detectPromptInjection(prompt);
    const blockedMsg = injectionCheck.blocked ? injectionCheck.message : checkUnauthorizedAdminQuery(prompt, user);
    if (!blockedMsg) return null;
    writeAudit(user, reqStartMs, {
        requestType: injectionCheck.blocked ? 'injection_blocked' : 'policy_blocked',
        routedMode: 'policy', model: 'policy-guard', toolsUsed: [], prompt, status: 'BLOCKED'
    });
    return blockedMsg;
}

async function tryExecuteChatAction({ prompt, history = [], user, requestType, reqStartMs }) {
    const actionResult = await handleActionIntent({ prompt, history, user, userName: resolveActionUserName(user) });
    if (!actionResult || !actionResult.handled) return null;
    const status = actionResult.blockedByPolicy ? 'BLOCKED' : (actionResult.success === false ? 'ERROR' : 'SUCCESS');
    writeAudit(user, reqStartMs, {
        requestType: actionResult.blockedByPolicy ? 'policy_blocked' : requestType,
        routedMode: actionResult.blockedByPolicy ? 'policy' : 'action_agent',
        model: actionResult.blockedByPolicy ? 'policy-guard' : 'action-agent',
        toolsUsed: [actionResult.actionType || 'action'], prompt,
        status
    });
    return actionResult;
}

function sendImmediateSseResponse(res, { model, text, doneExtra = {} }) {
    if (!res.headersSent) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
    }
    res.write(`data: ${JSON.stringify({ type: 'start', model })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'content', delta: text })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'done', model, ...doneExtra })}\n\n`);
    return res.end();
}

/**
 * 🚀 전체 대화 요청 오케스트레이션 메인 함수 (HTTP SSE)
 */
async function orchestrateChatRequest({ req, res, prompt, history = [], user, preference = 'auto' }) {
    const reqStartMs = Date.now();
    // 1. 프롬프트 인젝션 / 비인가 관리자 데이터 질의 사전 차단 (SSE 헤더 전 빠른 차단)
    const earlyUnauthorized = checkAndLogPolicyBlock({ prompt, user, reqStartMs });
    if (earlyUnauthorized) {
        return sendImmediateSseResponse(res, { model: 'policy-guard', text: earlyUnauthorized });
    }

    // 2. ⚡ 자연어 액션 에이전트 실행 (일정·혈압·복약·체온·병원·메모·위키·취소)
    const actionResult = await tryExecuteChatAction({ prompt, history, user, requestType: 'stream_action', reqStartMs });
    if (actionResult) {
        return sendImmediateSseResponse(res, {
            model: actionResult.blockedByPolicy ? 'policy-guard' : 'action-agent',
            text: actionResult.message,
            doneExtra: {
                fullText: actionResult.message,
                action: actionResult.meta,
                actionType: actionResult.actionType,
                undoToken: actionResult.undoToken || null,
                requiresConfirmation: Boolean(actionResult.requiresConfirmation),
                pendingAction: actionResult.pendingAction || null
            }
        });
    }

    // ⚡ SSE 실시간 스트리밍 응답 헤더 즉시 수립 (프록시/클라우드플레어 1차 타임아웃 차단)
    if (!res.headersSent) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
    }

    const ctx = await prepareOrchestrationContext({ prompt, history, user, preference });
    const { neededTools, toolResults, grounding, picked, activeModel, isReasoning, messages, streamOptions } = ctx;
    const sources = Array.isArray(grounding?.sources) ? grounding.sources : [];
    const extraDoneData = sources.length > 0 ? { sources } : {};

    // ⚡ 주기적 하트비트 (: keepalive) 가동 (Ollama 모델 로딩/생성 중 네트워크 타임아웃 원천 차단)
    const heartbeatTimer = setInterval(() => {
        if (!res.writableEnded) {
            res.write(': keepalive\n\n');
            if (typeof res.flush === 'function') res.flush();
        }
    }, 4000);

    try {
        const slotResult = await ensureModelSlot(activeModel);
        if (slotResult && slotResult.isAlreadyLoaded === false) {
            const friendlyName = isReasoning ? '🧠 깊은 생각 (Gemma 4)' : '⚡ 빠른 대화 (Gemma 4)';
            res.write(`data: ${JSON.stringify({
                type: 'thinking',
                delta: `[안내] ${friendlyName} 모델을 메모리에 새로 불러오는 중입니다... ⏳\n(모델 전환 시 약 30~50초 소요됩니다. 잠시만 기다려 주세요 😊)\n\n`,
                token: `[안내] ${friendlyName} 모델을 메모리에 새로 불러오는 중입니다... ⏳\n(모델 전환 시 약 30~50초 소요됩니다. 잠시만 기다려 주세요 😊)\n\n`
            })}\n\n`);
            if (typeof res.flush === 'function') res.flush();
        }

        // 7. SSE 실시간 스트리밍 실행 (대화 길이 제한 없이 풍부하게 끝까지 생성)
        await streamChatToClient({
            req,
            res,
            model: activeModel,
            messages,
            options: streamOptions,
            keepAlive: picked.keepAlive || '24h',
            isReasoningMode: isReasoning,
            extraDoneData,
            onFallback: async (_err, sendEvent) => {
                const fallbackText = buildOfflineChatFallback({ toolResults, grounding });
                sendEvent({ type: 'content', delta: fallbackText, token: fallbackText });
                sendEvent({
                    ...extraDoneData,
                    type: 'done',
                    fullText: fallbackText,
                    fallback: true
                });
                return true;
            }
        });
        writeAudit(user, reqStartMs, {
            requestType: 'stream_chat', routedMode: picked.mode || 'balanced',
            model: activeModel, toolsUsed: neededTools, prompt, status: 'SUCCESS'
        });
    } catch (streamErr) {
        writeAudit(user, reqStartMs, {
            requestType: 'stream_chat', routedMode: picked.mode || 'balanced',
            model: activeModel, toolsUsed: neededTools, prompt, status: 'ERROR'
        });
        throw streamErr;
    } finally {
        clearInterval(heartbeatTimer);
        if (/e4b/i.test(String(activeModel || ''))) {
            void restoreResidentModel(activeModel, { delayMs: 90000 }).catch(() => {});
        }
    }
}

/**
 * 🤖 텔레그램 등 비-SSE 채널용 AI 단일 완성 응답 실행기
 * - 동일 RBAC·도구·PII 마스킹·감사 로그 파이프라인 공유
 * - Ollama 오프라인 시 수집된 포털 실시간 데이터 기반 안전 요약 자동 폴백
 */
async function runChatCompletion({
    prompt,
    history = [],
    user,
    preference = 'auto',
    requestType = 'telegram_chat',
    timeoutMs = null,
    maxTokens = null,
    onStatus = null
}) {
    const reqStartMs = Date.now();
    const blockedMsg = checkAndLogPolicyBlock({ prompt, user, reqStartMs });
    if (blockedMsg) {
        return { ok: true, blocked: true, answer: blockedMsg, model: 'policy-guard', toolsUsed: [] };
    }

    const actionResult = await tryExecuteChatAction({ prompt, history, user, requestType: `${requestType}_action`, reqStartMs });
    if (actionResult) {
        return {
            ok: actionResult.success !== false,
            blocked: Boolean(actionResult.blockedByPolicy),
            answer: actionResult.message,
            model: actionResult.blockedByPolicy ? 'policy-guard' : 'action-agent',
            actionType: actionResult.actionType,
            undoToken: actionResult.undoToken || null,
            requiresConfirmation: Boolean(actionResult.requiresConfirmation),
            pendingAction: actionResult.pendingAction || null,
            toolsUsed: [actionResult.actionType || 'action']
        };
    }

    const ctx = await prepareOrchestrationContext({ prompt, history, user, preference });
    if (ctx.blocked) {
        return { ok: true, blocked: true, answer: ctx.unauthorizedMsg, model: 'policy-guard', toolsUsed: [] };
    }

    const { neededTools, toolResults, grounding, picked, activeModel, isReasoning, messages, streamOptions } = ctx;
    const effectiveTimeoutMs = Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : Math.max(Number(picked?.timeoutMs) || 300000, 240000);
    const effectivePredict = Number(maxTokens) > 0
        ? Number(maxTokens)
        : (isReasoning ? 950 : 650);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

    try {
        const slotResult = await ensureModelSlot(activeModel).catch(() => ({ isAlreadyLoaded: true }));
        if (isOllamaFallbackForced() || (slotResult && slotResult.forcedFallback)) {
            throw new Error('OLLAMA_FORCED_FALLBACK');
        }
        if (slotResult && slotResult.isAlreadyLoaded === false && typeof onStatus === 'function') {
            Promise.resolve(onStatus({ type: 'model_loading', model: activeModel, mode: picked?.mode })).catch(() => {});
        }
        const completionBody = {
            model: activeModel,
            messages,
            stream: false,
            keep_alive: picked.keepAlive || '24h',
            options: {
                temperature: 0.65,
                top_p: 0.9,
                num_predict: effectivePredict,
                ...streamOptions
            }
        };
        if (/gemma4|qwen3/i.test(String(activeModel || ''))) {
            completionBody.think = Boolean(isReasoning);
        }
        const ollamaRes = await fetch(`${DEFAULT_OLLAMA_HOST}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(completionBody),
            signal: controller.signal,
            dispatcher: ollamaDispatcher
        });

        if (!ollamaRes.ok) {
            throw new Error(`HTTP_${ollamaRes.status}`);
        }
        const json = await ollamaRes.json();
        const rawContent = json?.message?.content || json?.response || '';
        const parsed = splitThinkStream(rawContent, true, isReasoning, Boolean(json?.message?.thinking));
        const answer = ensureKoreanEnglishPair((parsed.answer || rawContent || '').trim());

        if (!answer) {
            throw new Error('EMPTY_ANSWER');
        }

        writeAudit(user, reqStartMs, {
            requestType, routedMode: picked.mode || 'balanced',
            model: activeModel, toolsUsed: neededTools, prompt, status: 'SUCCESS'
        });
        return {
            ok: true,
            blocked: false,
            answer,
            model: activeModel,
            toolsUsed: neededTools,
            sources: Array.isArray(grounding?.sources) ? grounding.sources : []
        };
    } catch (err) {
        const elapsedMs = Date.now() - reqStartMs;
        console.error(
            `⚠️ [AI 비서] ${requestType} 추론 실패 (model=${activeModel}, elapsed=${elapsedMs}ms, timeout=${effectiveTimeoutMs}ms):`,
            err?.name || 'Error',
            err?.message || err
        );
        if (toolResults.length > 0) {
            const fallbackSummary = toolResults
                .join('\n\n')
                .replace(/^\[[^\]]+\]\s*/gm, '• ')
                .slice(0, 1500);
            writeAudit(user, reqStartMs, {
                requestType, routedMode: 'rule_fallback',
                model: 'portal-data-fallback', toolsUsed: neededTools, prompt, status: 'SUCCESS'
            });
            return {
                ok: true,
                blocked: false,
                fallback: true,
                answer: `지금 AI 모델이 잠시 바빠서 실시간 포털 데이터로 먼저 정리해 드릴게요 😊\n\n${fallbackSummary}`,
                model: 'portal-data-fallback',
                toolsUsed: neededTools,
                sources: Array.isArray(grounding?.sources) ? grounding.sources : []
            };
        }

        writeAudit(user, reqStartMs, {
            requestType, routedMode: picked?.mode || 'balanced',
            model: activeModel, toolsUsed: neededTools, prompt, status: 'ERROR'
        });
        return {
            ok: false,
            blocked: false,
            answer: '지금 AI 비서 연결이 잠시 지연되고 있어요. `/도움말`, `/일정`, `/메모`, `/장보기`, `/혈압` 같은 빠른 명령을 바로 쓰실 수 있어요!',
            model: activeModel,
            toolsUsed: neededTools
        };
    } finally {
        clearTimeout(timer);
        if (/e4b/i.test(String(activeModel || ''))) {
            void restoreResidentModel(activeModel, { delayMs: 90000 }).catch(() => {});
        }
    }
}

module.exports = {
    resolveNeededTools,
    checkUnauthorizedAdminQuery,
    orchestrateChatRequest,
    runChatCompletion
};
