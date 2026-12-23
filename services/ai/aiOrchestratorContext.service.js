/**
 * 🧩 JG 포털 AI 비서 - 인텐트·도구 선별·컨텍스트 조립기 (aiOrchestratorContext.service.js)
 * - 권한(RBAC) 기반 도구 선별 및 비관리자/권한 외 질의 사전 차단
 * - 병렬 도구 실행, PII 마스킹, 웹/포털 검색 그라운딩, 최종 프롬프트 조립
 */

const { executeTool } = require('./aiTools.registry');
const { isAdmin } = require('./aiDataFetchers.service');
const { buildSystemPrompt, formatToolDataToContext, getKstContext } = require('./aiPromptBuilder.service');
const { getChatModel, selectChatModel } = require('../aiModelRouter.service');
const { detectPromptInjection, scrubPromptPii } = require('./aiGuardrails.service');
const { gatherSearchGrounding } = require('./aiSearchGrounding.service');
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

module.exports = {
    resolveActionUserName,
    resolveNeededTools,
    resolveToolParams,
    checkUnauthorizedAdminQuery,
    prepareOrchestrationContext
};
