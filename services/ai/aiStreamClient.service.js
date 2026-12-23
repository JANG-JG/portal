/**
 * ⚡ JG 포털 AI 비서 - Node 22 네이티브 Ollama 스트리밍 클라이언트 (aiStreamClient.service.js)
 * - Node.js 22 표준 fetch & ReadableStream 기반 제로 카피 SSE 실시간 스트리밍
 * - <think> 사고 과정 실시간 분리 태그 파싱 (프론트엔드 아코디언 UI 연동)
 * - 클라이언트 연결 중단 시 AbortController를 통한 Ollama 추론 즉시 중단 (자원 절약)
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { OLLAMA_HOST, isOllamaFallbackForced } = require('../aiModelRouter.service');
const {
    ensureKoreanEnglishPair,
    extractLeadingMetaThinking,
    splitThinkStream
} = require('./aiThinkParser.util');
const DEFAULT_OLLAMA_HOST = (process.env.OLLAMA_HOST || OLLAMA_HOST || 'http://localhost:11434').trim();

let ollamaDispatcher = undefined;
try {
    const { Agent } = require('undici');
    ollamaDispatcher = new Agent({
        headersTimeout: 600000, // 10분 (600초)
        bodyTimeout: 600000,    // 10분 (600초)
        connectTimeout: 30000   // 30초
    });
} catch (e) {
    console.warn('⚠️ [aiStreamClient] undici 로드 생략 (기본 fetch 사용):', e.message);
}

/**
 * 🌐 Ollama 서버 상태 및 모델 가용성 헬스체크
 */
async function checkOllamaHealth(host = DEFAULT_OLLAMA_HOST) {
    if (isOllamaFallbackForced()) {
        return { online: false, forcedFallback: true, error: '즉시 폴백 모드 활성화' };
    }
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2000);
        const res = await fetch(`${host}/api/tags`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!res.ok) return { online: false, error: `HTTP ${res.status}` };
        const data = await res.json();
        return { online: true, models: (data.models || []).map(m => m.name) };
    } catch (err) {
        return { online: false, error: err.message };
    }
}

/**
 * 🧠 추론 모델이 생각(<think>)만 출력하고 본문 없이(또는 점/기호만으로) 종료된 경우
 * 생각 내용을 바탕으로 사용자에게 제공할 최종 본문을 즉시 이어서 실시간 스트리밍하는 2차 복구 안전망
 */
async function streamAnswerFromThinking({ messages, thinkingText, model, keepAlive, options, abortSignal, sendEvent }) {
    // 마지막 사용자 메시지 추출 (실시간 포털 데이터 보존)
    const lastUserMsg = (Array.isArray(messages) ? [...messages].reverse().find(m => m && m.role === 'user') : null);
    const fullUserContent = lastUserMsg ? String(lastUserMsg.content).trim() : '사용자 질문';

    const systemPrompt = `당신은 JG 가족 포털의 전용 AI 비서 "제이지(JG)"입니다.
가족 구성원에게 다정하고 친절한 한국어 존댓말(~해요, ~합니다)로 완성된 최종 답변을 상세하게 제공합니다.
[필수 준수 규칙]
1. 내부 독백/혼잣말/메타 표 절대 금지: "Okay", "사용자가 ~를 요청했군", "Done!", "| 사용자 요청 사항 |" 등의 혼잣말이나 메타 표를 절대로 쓰지 마세요.
2. 첫 어절부터 곧바로 사용자에게 건네는 완성형 한국어 존댓말 본문으로 시작하세요.
3. 100% 일상 한국어 사용: 일상 단어(midday, duration 등)에 영어를 쓰지 말고 한낮, 소요 시간 등 순수 우리말로 작성하세요. 공식 약어만 '한글단어(영단어)' 형태로 표기하세요.`;

    const promptForRecovery = `${fullUserContent}

[답변 작성 필수 지침]
위 질문과 실시간 데이터를 바탕으로, 생각 메모나 표 없이 첫 문장부터 사용자에게 다정하고 친절한 완성된 한국어 존댓말 본문으로 상세하고 풍부하게 설명해 주세요.`;

    // Gemma 4 단일 상주 모델로 즉시 복구 (타 모델 로딩 방지)
    const candidateModels = [model, 'gemma4:e2b-it-qat'].filter((v, idx, arr) => v && arr.indexOf(v) === idx);

    for (const targetModel of candidateModels) {
        try {
            console.log(`[aiStreamClient] 2차 본문 완성 안전망 가동 (모델: ${targetModel})...`);
            const recoveryBody = {
                model: targetModel,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: promptForRecovery }
                ],
                stream: true,
                keep_alive: keepAlive || '24h',
                options: Object.assign(
                    {
                        temperature: 0.7,
                        top_p: 0.9,
                        num_predict: 1536
                    },
                    options,
                    !options?.num_ctx && /e2b/i.test(String(targetModel || '')) ? { num_ctx: 8192 } : {}
                )
            };
            if (/gemma4|qwen3/i.test(String(targetModel || ''))) {
                recoveryBody.think = false;
            }
            const res = await fetch(`${DEFAULT_OLLAMA_HOST}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(recoveryBody),
                signal: abortSignal,
                dispatcher: ollamaDispatcher
            });

            if (!res.ok) {
                console.warn(`[aiStreamClient] 2차 본문 모델(${targetModel}) 실패 (HTTP ${res.status}), 다음 후보 시도...`);
                continue;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let recoveryRaw = '';
            let sentRecovery = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    try {
                        const json = JSON.parse(trimmed);
                        const delta = json.message?.content || json.response || '';
                        if (delta) {
                            const cleanDelta = delta.replace(/<\/?think>/gi, '');
                            recoveryRaw += cleanDelta;
                            const meta = extractLeadingMetaThinking(recoveryRaw, false);
                            if (meta.cleanAnswer && !meta.isStillInMeta) {
                                if (meta.cleanAnswer.length > sentRecovery.length) {
                                    const aDelta = meta.cleanAnswer.slice(sentRecovery.length);
                                    sentRecovery = meta.cleanAnswer;
                                    if (aDelta) {
                                        sendEvent({ type: 'content', delta: aDelta, token: aDelta });
                                    }
                                }
                            }
                        }
                    } catch (e) {}
                }
            }

            const finalMeta = extractLeadingMetaThinking(recoveryRaw, true);
            const finalClean = (finalMeta.cleanAnswer || recoveryRaw).replace(/<\/?think>/gi, '').trim();
            if (finalClean.length > sentRecovery.length) {
                const remaining = finalClean.slice(sentRecovery.length);
                sentRecovery = finalClean;
                if (remaining) {
                    sendEvent({ type: 'content', delta: remaining, token: remaining });
                }
            }

            const trimmedAns = finalClean.trim();
            if (trimmedAns.length >= 20) {
                console.log(`[aiStreamClient] ✅ 2차 본문 자동 완성 성공 (${targetModel}, ${trimmedAns.length}자)`);
                return trimmedAns;
            }
        } catch (e) {
            console.warn(`[aiStreamClient] 2차 본문 시도 중 에러 (${targetModel}):`, e.message);
        }
    }
    return '';
}

/**
 * ⚡ Ollama /api/chat SSE 스트리밍 처리기
 * @param {Object} options
 * @param {import('express').Request} options.req - 클라이언트 요청
 * @param {import('express').Response} options.res - 클라이언트 SSE 응답 객체
 * @param {string} options.model - 구동 모델 (예: exaone3.5:2.4b, exaone4:opt)
 * @param {Array} options.messages - [{role: 'system'|'user'|'assistant', content: '...'}]
 * @param {Object} [options.tools] - Ollama 도구 목록 (옵션)
 * @param {Object} [options.options] - Ollama 생성 옵션 (num_ctx, num_predict 등)
 * @param {string} [options.keepAlive] - Ollama 모델 메모리 상주 시간 (기본 24h)
 * @param {boolean} [options.isReasoningMode] - 깊은 생각 추론 모드 여부
 */
async function streamChatToClient({ req, res, model, messages, tools = null, options = {}, keepAlive = '24h', isReasoningMode = false, extraDoneData = {}, onFallback = null }) {
    // 1. SSE 응답 헤더 설정
    if (!res.headersSent) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no'); // Nginx 버퍼링 차단
        res.flushHeaders?.();
    }

    const abortController = new AbortController();
    let clientAborted = false;
    let connectTimedOut = false;

    // 클라이언트 브라우저가 창을 닫거나 요청을 취소한 경우 (POST body 종료 시 오작동 방지를 위해 res.on('close') 사용)
    res.on('close', () => {
        if (!res.writableFinished && !res.writableEnded) {
            clientAborted = true;
            abortController.abort();
        }
    });

    const sendEvent = (eventData) => {
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(eventData)}\n\n`);
            if (typeof res.flush === 'function') {
                res.flush();
            }
        }
    };

    let sentAnswer = '';
    const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        abortController.abort();
    }, 60000);

    try {
        sendEvent({ type: 'start', model });

        const resolvedNumCtx = Math.max(Number(options.num_ctx) || 8192, 2048);
        const payload = {
            model,
            messages,
            stream: true,
            keep_alive: keepAlive || '24h',
            options: Object.assign({
                temperature: 0.7,
                top_p: 0.9,
                num_predict: isReasoningMode ? 2048 : 1536
            }, options, {
                num_ctx: resolvedNumCtx // VRAM 최적화 및 답변 잘림 방지 (최소 2048, 기본 8192)
            })
        };

        if (Array.isArray(tools) && tools.length > 0) {
            payload.tools = tools;
        }
        if (/gemma4|qwen3/i.test(String(model || ''))) {
            payload.think = Boolean(isReasoningMode);
        }

        if (isOllamaFallbackForced()) {
            clearTimeout(connectTimer);
            throw new Error('OLLAMA_FORCED_FALLBACK');
        }
        const ollamaRes = await fetch(`${DEFAULT_OLLAMA_HOST}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: abortController.signal,
            dispatcher: ollamaDispatcher
        });
        clearTimeout(connectTimer);

        if (!ollamaRes.ok) {
            const errBody = await ollamaRes.text().catch(() => '');
            throw new Error(`Ollama 서버 응답 오류 (HTTP ${ollamaRes.status}): ${errBody.slice(0, 100)}`);
        }

        const reader = ollamaRes.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let rawAnswer = '';
        let sentThinking = '';
        let nativeThinking = '';
        let thinkStartMs = null;
        let thinkEndMs = null;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop(); // 미완성 라인 보관

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;

                let json;
                try {
                    json = JSON.parse(trimmed);
                } catch (e) {
                    continue; // 파싱 실패 라인 무시
                }

                // 1) 도구 호출 청크(Tool Calls) 감지
                if (json.message?.tool_calls && json.message.tool_calls.length > 0) {
                    sendEvent({
                        type: 'tool_call',
                        toolCalls: json.message.tool_calls
                    });
                }

                // 2) Ollama 네이티브 thinking 필드 처리 (Ollama 0.5+ / EXAONE 4.0 추론)
                const thinkToken = json.message?.thinking || json.thinking || '';
                if (thinkToken) {
                    if (!thinkStartMs) thinkStartMs = Date.now();
                    nativeThinking += thinkToken;
                    sendEvent({ type: 'thinking', delta: thinkToken, token: thinkToken });
                }

                // 3) 일반 콘텐츠 및 <think> 분리 처리
                const delta = json.message?.content || json.response || '';
                if (delta) {
                    rawAnswer += delta;
                    const hasNative = (nativeThinking.length > 0);
                    const part = splitThinkStream(rawAnswer, false, isReasoningMode, hasNative);

                    // 생각 과정 스트리밍
                    if (part.thinking.length > sentThinking.length && part.thinking.startsWith(sentThinking)) {
                        if (!thinkStartMs) thinkStartMs = Date.now();
                        const tDelta = part.thinking.slice(sentThinking.length);
                        sentThinking = part.thinking;
                        sendEvent({ type: 'thinking', delta: tDelta, token: tDelta });
                    }

                    // 답변 본문 실시간 스트리밍 (무중단 실시간 타이핑 렌더링)
                    if (part.answer.length > sentAnswer.length) {
                        if (thinkStartMs && !thinkEndMs) thinkEndMs = Date.now();
                        if (part.answer.startsWith(sentAnswer)) {
                            const aDelta = part.answer.slice(sentAnswer.length);
                            sentAnswer = part.answer;
                            sendEvent({ type: 'content', delta: aDelta, token: aDelta });
                        } else {
                            // 공통 접두사 안전망 (태그/공백 분리 등으로 인한 미세 변동 방어)
                            let commonLen = 0;
                            while (commonLen < sentAnswer.length && commonLen < part.answer.length && sentAnswer[commonLen] === part.answer[commonLen]) {
                                commonLen++;
                            }
                            const aDelta = part.answer.slice(commonLen);
                            sentAnswer = part.answer;
                            if (aDelta) {
                                sendEvent({ type: 'content', delta: aDelta, token: aDelta });
                            }
                        }
                    }
                }

                if (json.done) {
                    if (json.done_reason) {
                        const isTruncated = json.done_reason === 'length';
                        console.log(`[aiStreamClient] 🏁 모델(${model}) 생성 완료: done_reason="${json.done_reason}"${isTruncated ? ' ⚠️ [컨텍스트 한계 도달]' : ''}, eval_count=${json.eval_count || 0}`);
                    }
                    const hasNative = (nativeThinking.length > 0);
                    const finalPart = splitThinkStream(rawAnswer, true, isReasoningMode, hasNative);
                    let finalThinking = (nativeThinking + (hasNative ? (finalPart.thinking ? ' ' + finalPart.thinking : '') : finalPart.thinking)).trim();
                    let finalAnswer = ensureKoreanEnglishPair(finalPart.answer.trim());

                    // 🛡️ [생각 후 본문 답변 미출력 방어 안전망]
                    // 생각 내용이 존재하는데, 본문 답변이 비어있거나 점/기호뿐인 경우 (유효 글자 수 15자 미만)
                    const meaningfulAnswerLen = finalAnswer.replace(/[^\w\uAC00-\uD7A3]/g, '').length;
                    if (meaningfulAnswerLen < 15 && !abortController.signal.aborted) {
                        console.log(`[aiStreamClient] 🧠 생각 후 본문 미출력 감지 (본문: ${meaningfulAnswerLen}자, 생각: ${finalThinking.length}자). 2차 본문 자동 완성 가동...`);
                        const recovered = await streamAnswerFromThinking({
                            messages,
                            thinkingText: finalThinking,
                            model,
                            keepAlive,
                            options,
                            abortSignal: abortController.signal,
                            sendEvent
                        });
                        if (recovered) {
                            finalAnswer = ensureKoreanEnglishPair(recovered);
                            sentAnswer = finalAnswer;
                        }
                    } else {
                        // 미전송된 마지막 잔여 토큰 방출
                        if (finalPart.answer.length > sentAnswer.length) {
                            let commonLen = 0;
                            while (commonLen < sentAnswer.length && commonLen < finalPart.answer.length && sentAnswer[commonLen] === finalPart.answer[commonLen]) {
                                commonLen++;
                            }
                            const remaining = finalPart.answer.slice(commonLen);
                            sentAnswer = finalPart.answer;
                            if (remaining) {
                                sendEvent({ type: 'content', delta: remaining, token: remaining });
                            }
                        }
                    }

                    if (!thinkEndMs && thinkStartMs) thinkEndMs = Date.now();
                    const thinkDurationSec = (thinkStartMs && thinkEndMs)
                        ? Math.max(1, Math.round((thinkEndMs - thinkStartMs) / 1000))
                        : (json.total_duration ? Math.max(1, Math.round(json.total_duration / 1e9)) : null);

                    sendEvent({
                        ...(extraDoneData && typeof extraDoneData === 'object' ? extraDoneData : {}),
                        type: 'done',
                        fullText: finalAnswer || sentAnswer || (meaningfulAnswerLen >= 15 ? ensureKoreanEnglishPair(rawAnswer) : '분석 결과를 정리하는 중 일시적인 지연이 발생했습니다. 다시 한번 질문해 주세요.'),
                        thinkingText: finalThinking,
                        thinkDurationSec,
                        totalDuration: json.total_duration,
                        evalCount: json.eval_count
                    });
                    res.end();
                    return;
                }
            }
        }

        if (!res.writableEnded) {
            const hasNative = (nativeThinking.length > 0);
            const finalPart = splitThinkStream(rawAnswer, true, isReasoningMode, hasNative);
            let finalThinking = (nativeThinking + (hasNative ? (finalPart.thinking ? ' ' + finalPart.thinking : '') : finalPart.thinking)).trim();
            let finalAnswer = ensureKoreanEnglishPair(finalPart.answer.trim());

            const meaningfulAnswerLen = finalAnswer.replace(/[^\w\uAC00-\uD7A3]/g, '').length;
            if (meaningfulAnswerLen < 15 && !abortController.signal.aborted) {
                console.log(`[aiStreamClient] 🧠 스트림 말미 생각 후 본문 미출력 감지. 2차 본문 자동 완성 가동...`);
                const recovered = await streamAnswerFromThinking({
                    messages,
                    thinkingText: finalThinking,
                    model,
                    keepAlive,
                    options,
                    abortSignal: abortController.signal,
                    sendEvent
                });
                if (recovered) {
                    finalAnswer = ensureKoreanEnglishPair(recovered);
                    sentAnswer = finalAnswer;
                }
            } else {
                // 미전송된 마지막 잔여 토큰 방출
                if (finalPart.answer.length > sentAnswer.length) {
                    let commonLen = 0;
                    while (commonLen < sentAnswer.length && commonLen < finalPart.answer.length && sentAnswer[commonLen] === finalPart.answer[commonLen]) {
                        commonLen++;
                    }
                    const remaining = finalPart.answer.slice(commonLen);
                    sentAnswer = finalPart.answer;
                    if (remaining) {
                        sendEvent({ type: 'content', delta: remaining, token: remaining });
                    }
                }
            }

            if (!thinkEndMs && thinkStartMs) thinkEndMs = Date.now();
            const thinkDurationSec = (thinkStartMs && thinkEndMs) ? Math.max(1, Math.round((thinkEndMs - thinkStartMs) / 1000)) : null;

            sendEvent({
                ...(extraDoneData && typeof extraDoneData === 'object' ? extraDoneData : {}),
                type: 'done',
                fullText: finalAnswer || sentAnswer || ensureKoreanEnglishPair(rawAnswer),
                thinkingText: finalThinking,
                thinkDurationSec
            });
            res.end();
        }
    } catch (err) {
        clearTimeout(connectTimer);
        if (err.name === 'AbortError' && clientAborted && !connectTimedOut) {
            console.log('[aiStreamClient] 클라이언트에 의해 스트림 취소됨');
            return;
        }

        console.error('[aiStreamClient] 스트리밍 중 오류 발생:', connectTimedOut ? 'Ollama 60초 응답 지연' : err.message || err);
        if (!clientAborted && !sentAnswer && typeof onFallback === 'function' && !res.writableEnded) {
            try {
                const handled = await onFallback(err, sendEvent);
                if (handled) {
                    if (!res.writableEnded) res.end();
                    return;
                }
            } catch (fbErr) {
                console.error('[aiStreamClient] 폴백 처리 오류:', fbErr);
            }
        }
        sendEvent({
            type: 'error',
            message: 'AI 비서와의 연결이 일시적으로 원활하지 않습니다. 잠시 후 다시 질문해 주세요.'
        });
        res.end();
    }
}

module.exports = {
    DEFAULT_OLLAMA_HOST,
    checkOllamaHealth,
    streamChatToClient,
    ensureKoreanEnglishPair,
    splitThinkStream,
    ollamaDispatcher
};
