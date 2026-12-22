/**
 * 🎯 JG 포털 AI 비서 - 전체 에이전트 오케스트레이터 (aiOrchestrator.service.js)
 * - [핵심 역할] 인텐트 판별 -> 3계층 도구 병렬 실행 -> 프롬프트 조립 -> SSE 스트리밍
 * - [무장애 설계] Ollama 오프라인 시 0.1초 내 규칙 브리핑 자동 폴백
 * - [보안 강화] 관리자 전용 질의 가족 계정 접근 시 안내 메시지 즉시 반환
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { executeTool } = require('./aiTools.registry');
const { isAdmin } = require('./aiDataFetchers.service');
const { buildSystemPrompt, formatToolDataToContext, getKstContext } = require('./aiPromptBuilder.service');
const {
    DEFAULT_OLLAMA_HOST,
    streamChatToClient,
    ensureKoreanEnglishPair,
    splitThinkStream,
    ollamaDispatcher
} = require('./aiStreamClient.service');
const { getChatModel, selectChatModel, ensureModelSlot, restoreResidentModel, isOllamaFallbackForced } = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const { detectPromptInjection, scrubPromptPii } = require('./aiGuardrails.service');
const { handleActionIntent } = require('../aiActionAgent.service');
const { gatherSearchGrounding, buildOfflineChatFallback } = require('./aiSearchGrounding.service');
const { extractToolParams } = require('./aiToolParams.util');
const { isServiceAllowed } = require('../moduleRegistry.service');

function resolveActionUserName(user) {
    const raw = (user?.nickname || user?.username || '').trim();
    if (!raw || raw.toLowerCase() === 'admin') return '관리자';
    return raw;
}

/** 🔍 사용자 질문에서 필요한 도구 목록 지능형 선별 */
function resolveNeededTools(prompt, user) {
    if (!prompt || typeof prompt !== 'string') return [];
    const text = prompt.trim().toLowerCase();
    const isUserAdmin = isAdmin(user);
    const hasBlood = isUserAdmin || isServiceAllowed(user, 'blood');
    const hasStudy = isUserAdmin || isServiceAllowed(user, 'study');
    const hasOuting = isUserAdmin || isServiceAllowed(user, 'outing');
    const tools = new Set();

    // 1. 관리자 전용 데이터 질문 감지
    if (/(자산|주식|포트폴리오|계좌|잔액|수익률|배당|보유\s*종목)/.test(text) && isUserAdmin) {
        tools.add('get_asset_summary');
    }
    if (/(주\s*서버|보조\s*서버|ai\s*서버|홈\s*서버|노트\s*9|hp\s*15|hp\s*17|ollama|올라마|pm2|서버\s*(가동|상태|현황|점검|동작|돌아가|켜져|살아|다운|cpu|메모리|자원|점유|디스크|업타임)|디스크\s*용량|시스템\s*(관제|상태|현황))/.test(text) && isUserAdmin) {
        tools.add('get_system_status');
    }
    if (/(어린이집|유치원|키즈노트)/.test(text) && isUserAdmin) {
        tools.add('get_kindergarten_status');
    }

    // 2. 건강(blood) 권한 연동 데이터 질문 감지
    if (/(혈압|수축기|이완기|맥박)/.test(text) && hasBlood) {
        tools.add('get_blood_records');
    }
    if (/(약\s*(먹었|챙겼|남은|수량|복용)|복약|투약|처방약|병원|진료|예약일|외래)/.test(text) && hasBlood) {
        tools.add('get_medication_hospital');
    }
    if (/(체온|열\s*(나|재|있|어때|몇)|해열제|부루펜|챔프|맥시부펜|타이레놀)/.test(text) && hasBlood) {
        tools.add('get_child_fever');
    }
    if (/(키|신장|몸무게|체중|성장|백분위|머리둘레|예방\s*접종|접종|영유아\s*검진|건강\s*검진|아이\s*(성장|발달|검진))/.test(text) && hasBlood) {
        tools.add('get_child_growth');
    }

    // 3. 가족 공용 데이터 질문 감지
    if (/(날씨|기온|온도|비\s*(오|올|내리|왔)|눈\s*(오|올|내리|왔)|우산|미세\s*먼지|황사|체감|추워|더워|쌀쌀|따뜻|습도|바람|하늘|일기\s*예보|기상\s*(청|정보|상황)|외출|바깥|옷차림|뭐\s*입|패딩|코트)/.test(text)) {
        tools.add('get_weather');
    }
    if (/(증시|코스피|코스닥|환율|달러|시장\s*지수)/.test(text)) {
        tools.add('get_market_indicators');
    }
    if (/(뉴스|헤드라인|속보|이슈|신문|오늘\s*소식)/.test(text)) {
        tools.add('get_news_top');
    }
    if (/(위키|매뉴얼|사용법|어떻게\s*써|규칙|레시피|생활\s*가이드)/.test(text)) {
        tools.add('get_family_wiki');
    }
    if (/(사진|앨범|찍은|추억|갤러리)/.test(text)) {
        tools.add('get_family_photos');
    }
    if (/(학습|공부|미션|숙제|포인트|쿠폰|포켓몬|도감|어린이\s*학습|아이\s*(공부|학습|진도))/.test(text) && hasStudy && user?.role !== 'kid') {
        tools.add('get_kids_study');
    }
    if (/(나들이|갈\s*만\s*한|맛집|위시\s*리스트|찜한|찜\s*목록|방문\s*이력|다녀온\s*곳|주말\s*(계획|코스|어디|나들이)|여행\s*코스)/.test(text) && hasOuting) {
        tools.add('get_outing_places');
    }

    // 4. 캘린더, 메모, 저장 클립 질문 감지
    if (/(일정|스케줄|약속|계획|언제|행사|제사|여행|할\s*일)/.test(text)) {
        tools.add('get_family_calendar');
        tools.add('get_personal_calendar');
    }
    if (/(메모|적어둔|기록한|적은\s*거|메모장)/.test(text)) {
        tools.add('get_personal_memos');
    }
    if (/(클립|스크랩|북마크|보관함|저장한\s*(글|링크|자료|기사)|저장해\s*둔|찾아\s*둔)/.test(text)) {
        tools.add('get_saved_clips');
    }

    // 5. 복합 질문 및 첫 인사 ("오늘 브리핑", "오늘 하루 어때", "안녕", "좋은 아침")
    if (/(브리핑|오늘\s*(하루|요약|안내|어때|상황|소식|날씨)|좋은\s*(아침|하루)|굿모닝|상황\s*보고|반가워|안녕|시작해|출근)/.test(text)) {
        tools.add('get_weather');
        tools.add('get_family_calendar');
        tools.add('get_personal_calendar');
        if (hasBlood) {
            tools.add('get_medication_hospital');
        }
        if (isUserAdmin) {
            tools.add('get_blood_records');
            tools.add('get_asset_summary');
        } else {
            tools.add('get_news_top');
        }
        if (/(브리핑|오늘\s*(요약|안내|상황)|좋은\s*아침|굿모닝|상황\s*보고)/.test(text)) {
            if (hasStudy && user?.role !== 'kid') tools.add('get_kids_study');
            if (hasOuting) tools.add('get_outing_places');
        }
    }

    return Array.from(tools);
}

/** 🎯 질문 텍스트로부터 도구 실행에 필요한 핀포인트 파라미터 스마트 추출 */
function resolveToolParams(toolName, prompt) {
    return extractToolParams(toolName, prompt);
}

/** 🛡️ 비관리자·권한 외 데이터 요청 거절 가드 */
function checkUnauthorizedAdminQuery(prompt, user) {
    if (isAdmin(user)) return null;
    const text = prompt.trim().toLowerCase();

    if (/(자산|주식|계좌|잔액|수익률|배당|포트폴리오)/.test(text)) {
        return '금융 자산 및 계좌 정보는 관리자 전용 정보입니다. 가족 계정에서는 조회가 제한되어 있어요.';
    }
    if (/(관리자\s*페이지|주\s*서버|보조\s*서버|ai\s*서버|홈\s*서버|노트\s*9|hp\s*15|hp\s*17|ollama|올라마|pm2|서버\s*(설정|가동|상태|현황|점검|cpu|메모리|자원|디스크|업타임)|db\s*관리|시스템\s*(설정|관제|상태|현황)|어린이집|키즈노트)/.test(text)) {
        return '서버 관리, 어린이집 수집기 및 관리자 설정은 관리자 전용 기능입니다.';
    }
    if (!isServiceAllowed(user, 'blood') && /(혈압|수축기|이완기|복약|약\s*먹|투약|해열제|체온)/.test(text)) {
        return '건강 관리 서비스 접근 권한이 허용되어 있지 않아요. 관리자 페이지에서 권한을 확인해 주세요.';
    }
    return null;
}

/**
 * 🧩 공통 컨텍스트 빌더: 보안 가드 + 도구 병렬 수집 + 모델/프롬프트 조립
 */
async function prepareOrchestrationContext({ prompt, history = [], user, preference = 'auto' }) {
    const injectionCheck = detectPromptInjection(prompt);
    const unauthorizedMsg = injectionCheck.blocked ? injectionCheck.message : checkUnauthorizedAdminQuery(prompt, user);
    if (unauthorizedMsg) {
        return {
            blocked: true,
            blockReason: injectionCheck.blocked ? 'injection_blocked' : 'policy_blocked',
            unauthorizedMsg
        };
    }

    const neededTools = resolveNeededTools(prompt, user);
    const toolResults = [];
    const toolsTask = (async () => {
        if (neededTools.length === 0) return;
        const fetchPromises = neededTools.map(async (toolName) => {
            const params = resolveToolParams(toolName, prompt);
            const execResult = await executeTool(toolName, params, user);
            if (execResult && execResult.success) {
                return formatToolDataToContext(toolName, execResult.data);
            }
            return null;
        });
        const settled = await Promise.allSettled(fetchPromises);
        settled.forEach((s) => {
            if (s.status === 'fulfilled' && s.value) toolResults.push(s.value);
        });
    })();

    // 외부 검색 그라운딩 전 PII 마스킹 적용 ([규칙 3-4])
    const { text: safePrompt, scrubbed: piiScrubbed } = scrubPromptPii(prompt, 2000);
    const [_, grounding] = await Promise.all([
        toolsTask,
        gatherSearchGrounding({ prompt: safePrompt, user, neededTools }).catch(() => ({ contextText: '', sources: [] }))
    ]);

    const picked = selectChatModel(prompt, preference);
    const activeModel = picked.model || getChatModel() || 'gemma4:e2b-it-qat';
    const isReasoning = (picked.mode === 'reasoning' || (picked.mode === 'gemma4b' && /gemma4/i.test(activeModel)) || activeModel.toLowerCase().includes('exaone'));
    const systemPrompt = buildSystemPrompt(user, activeModel);

    const messages = [{ role: 'system', content: systemPrompt }];
    if (Array.isArray(history) && history.length > 0) {
        const recentHistory = history.slice(-4);
        let accumulatedChars = 0;
        const validItems = [];
        for (let i = recentHistory.length - 1; i >= 0; i--) {
            const item = recentHistory[i];
            if (item && item.role && item.content) {
                const { text } = scrubPromptPii(String(item.content), 500);
                if (!text) continue;
                if (accumulatedChars + text.length > 1200) break;
                accumulatedChars += text.length;
                validItems.unshift({
                    role: item.role === 'user' ? 'user' : 'assistant',
                    content: text
                });
            }
        }
        messages.push(...validItems);
    }

    let finalUserMessage = safePrompt;
    const contextBlocks = [];
    if (/(20\d{2}\s*년|올해|내년|작년|몇\s*년|몇\s*달|몇\s*개월|며칠|남았|남은|디데이|d-?day|무슨\s*요일|오늘\s*날짜|내일\s*날짜)/i.test(safePrompt)) {
        const kstNow = getKstContext();
        let extraCalc = '';
        const yearMatch = safePrompt.match(/(20\d{2})\s*년/);
        if (yearMatch) {
            const targetYear = parseInt(yearMatch[1], 10);
            const curYear = parseInt(kstNow.year, 10);
            const todayUtc = Date.parse(`${kstNow.todayDate}T00:00:00Z`);
            const targetStartUtc = Date.parse(`${targetYear}-01-01T00:00:00Z`);
            const diffDays = Math.round((targetStartUtc - todayUtc) / 86400000);
            if (diffDays > 0) {
                extraCalc = `\n- 사전 계산 결과: 오늘(${kstNow.todayDate}) 기준 ${targetYear}년 1월 1일까지 정확히 ${diffDays}일 남았습니다. (연도 차이: ${targetYear - curYear}년)`;
            } else if (targetYear === curYear) {
                extraCalc = `\n- 사전 계산 결과: ${targetYear}년은 바로 올해입니다.`;
            } else {
                extraCalc = `\n- 사전 계산 결과: ${targetYear}년은 올해(${curYear}년)보다 ${curYear - targetYear}년 전입니다.`;
            }
        }
        contextBlocks.push(`[현재 시각 기준]\n지금은 ${kstNow.fullString}이며, 올해는 ${kstNow.year}년입니다. 연도·날짜·남은 기간은 반드시 아래 현재 시각과 사전 계산 결과를 그대로 사용해 답변하세요.${extraCalc}`);
    }
    if (toolResults.length > 0) {
        contextBlocks.push(`[참고용 실시간 포털 데이터]\n${toolResults.join('\n\n')}`);
    }
    if (grounding && grounding.contextText) {
        contextBlocks.push(`[참고용 포털·웹 검색 문서]\n${grounding.contextText}`);
    }

    if (contextBlocks.length > 0) {
        const citationHint = (grounding && Array.isArray(grounding.sources) && grounding.sources.length > 0)
            ? ' 참고 자료를 인용한 경우 답변 끝에 핵심 근거를 [출처: 제목](URL) 형식으로 짧게 표시하고, 없는 링크는 절대 지어내지 마세요.'
            : '';
        finalUserMessage = `${contextBlocks.join('\n\n')}\n\n[사용자 질문]\n위 참고 자료를 바탕으로 사용자에게 친절하고 다정한 한국어로 답변해 주세요. 제공된 데이터에 없는 날짜·수치·약품 용량·전화번호는 절대 추측해서 지어내지 마시고, 필요한 세부 사항을 충실히 설명해 주세요.${citationHint} (시스템 함수명이나 영단어를 섞지 마시고, 100% 매끄러운 한국어로 설명해 주세요):\n"${safePrompt}"`;
    } else if (neededTools.length > 0) {
        finalUserMessage = `[포털 데이터 조회 결과]\n관련된 실시간 등록 데이터를 찾지 못했습니다. 없는 일정·위키·메모 정보를 임의로 지어내지 말고, 확인된 등록 정보가 없음을 솔직히 안내해 주세요.\n\n[사용자 질문]\n"${safePrompt}"`;
    }
    if (piiScrubbed) {
        finalUserMessage += `\n\n(보안 안내: 입력에 포함된 민감 개인정보는 자동으로 마스킹 처리되었습니다. 마스킹된 정보는 추측하거나 복원하려 하지 마세요.)`;
    }
    if (isReasoning) {
        finalUserMessage += `\n\n(작성 지침: 생각과 답변 모두 100% 한국어로 진행하세요. 생각은 1~2문장으로 한국어로만 간결히 정리하고, 본문에서는 표나 'Done!' 메모만 남기지 말고 곧바로 사용자에게 건네는 완성된 한국어 존댓말 본문으로 충실하게 작성해 주세요.)`;
    }
    messages.push({ role: 'user', content: finalUserMessage });

    return {
        blocked: false,
        neededTools,
        toolResults,
        grounding,
        picked,
        activeModel,
        isReasoning,
        messages,
        streamOptions: {
            num_ctx: Math.max(Number(picked.numCtx) || 8192, 2048)
        }
    };
}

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
