/**
 * 🤖 JG 포털 LG EXAONE 4.0 로컬 AI 비서 서비스 (aiAssistant.service.js)
 * - 로컬 워크스테이션 PC (.env OLLAMA_HOST) Ollama API 내부망 연동
 * - 모델: exaone4:opt (LG AI연구원 국산 초경량 LLM EXAONE 4.0 1.2B)
 * - 건강 데이터 기반 스마트 데일리 브리핑 및 가족 대화형 챗봇
 * - 무장애 설계: PC 오프라인/지연 시 0.1초 만에 기본 규칙 브리핑으로 자동 폴백
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { searchWikiContent, createWikiPage, getWikiPageDetail, updateWikiPage } = require('./wikiSummary.service');
const { smartMergeOrDraftWiki } = require('./aiKnowledge.service');
const { koreanizeWeatherWords } = require('./weatherKo.util');
const { handleActionIntent } = require('./aiActionAgent.service');
const { buildAiChatPrompt } = require('./aiContextRouter.service');
const { detectPromptInjection, scrubPromptPii } = require('./ai/aiGuardrails.service');
const { getChatModel, selectChatModel, restoreResidentModel } = require('./aiModelRouter.service');
const {
    sendOllamaRequest,
    sanitizeInputText,
    checkAiHealth,
    generateAiDailyBriefing
} = require('./aiDailyBriefing.service');

/**
 * 3. 우리 집 AI 챗봇 실시간 대화 (전체 서브 서비스 통합 분석가)
 */
async function askAiAssistant({ prompt, history = [], summaryContext = null, userName = '가족', user = null }) {
    const cleanPrompt = sanitizeInputText(prompt, 1000);
    if (!cleanPrompt) throw new Error('유효한 질문 내용을 입력해 주세요.');

    const injectionCheck = detectPromptInjection(cleanPrompt);
    if (injectionCheck.blocked) {
        return {
            success: true,
            answer: injectionCheck.message,
            action: 'policy_blocked',
            model: 'policy-guard',
            modelMode: 'policy'
        };
    }

    // ⚡ [액션 에이전트] 자연어 액션 의도 감지 (일정/혈압/메모/나들이/위키/약 체크)
    const actionResult = await handleActionIntent({ prompt: cleanPrompt, history, user, userName });
    if (actionResult && actionResult.handled) {
        return {
            success: actionResult.success !== false,
            answer: actionResult.message,
            action: actionResult.meta,
            actionType: actionResult.actionType,
            undoToken: actionResult.undoToken || null,
            requiresConfirmation: Boolean(actionResult.requiresConfirmation),
            pendingAction: actionResult.pendingAction || null,
            model: actionResult.blockedByPolicy ? 'policy-guard' : 'action-agent'
        };
    }

    // 📚 [위키] 대화/메모 ➔ 원터치 위키 문서화 (조회/요약 질의는 배제하고 명시적 신규 작성/저장만 처리)
    const hasPastParticiple = /(저장된|등록된|작성된|기록된|올려진|남겨진|적혀\s*있는|적힌)/.test(cleanPrompt);
    const hasQueryOrRead = /(찾아|검색|조회|알려\s*(줘|주세요|줄래|주라|달라)|보여\s*(줘|주세요|줄래|달라)|뭐\s*있|무엇이|어떤|요약|정리\s*(해|해줘|해\s*주세요|부탁|해달라|해\s*달라)|안\s*될까|왜\s*안|확인|추천)/i.test(cleanPrompt);
    const isPureWriteCommand = /(위키|wiki).*?(저장|등록|작성|기록|추가|올려|남겨|발행)\s*(해줘|해라|해주세요|부탁|바람|하기)$/i.test(cleanPrompt)
        && !hasPastParticiple && !/(찾아|검색|조회|요약|정리|안\s*될까|왜\s*안|추천|알려)/.test(cleanPrompt);
    const WIKI_INTENT_REGEX = /(위키|wiki)\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i;
    const isReferentialWrite = /(이거|이\s*내용|방금\s*내용|위\s*내용|앞의\s*내용).*위키\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i.test(cleanPrompt);

    const isWikiIntent = !hasPastParticiple && (!hasQueryOrRead 
        ? (WIKI_INTENT_REGEX.test(cleanPrompt) || isReferentialWrite) 
        : isPureWriteCommand);

    if (isWikiIntent) {
        try {
            let targetContent = '';
            let targetTitle = '';

            // 1) 사용자가 직접 프롬프트에 내용을 적은 경우 (의도어 제거 후 15자 이상이면 직접 내용으로 채택)
            const strippedIntent = cleanPrompt.replace(WIKI_INTENT_REGEX, '').trim();
            if (strippedIntent.length >= 15) {
                targetContent = strippedIntent;
                targetTitle = strippedIntent.split(/[\n,.]/)[0].slice(0, 30).trim();
            } else if (Array.isArray(history) && history.length > 0) {
                // 2) 직전 대화(AI 답변 등)를 위키로 저장하려는 경우
                const lastAssistantMsg = [...history].reverse().find(h => h && h.role === 'assistant' && h.content);
                const lastUserMsg = [...history].reverse().find(h => h && h.role === 'user' && h.content && !WIKI_INTENT_REGEX.test(h.content));
                if (lastAssistantMsg) {
                    targetContent = lastAssistantMsg.content;
                    if (lastUserMsg) {
                        targetTitle = lastUserMsg.content.slice(0, 30);
                    }
                }
            }

            if (!targetContent || targetContent.length < 5) {
                return {
                    success: true,
                    answer: '어떤 내용을 가족 위키에 저장할까요? 위키로 보관하고 싶은 레시피, 생활 팁, 가전 사용법 등을 말씀해 주시면 알기 쉽게 마크다운 문서로 정리하여 바로 등록해 드릴게요! 😊',
                    model: getChatModel()
                };
            }

            // 📚 [위키 2단계] 기존 연관 문서 탐색 및 지능형 병합 (Living Document)
            let candidateDoc = null;
            const searchKeyword = targetTitle || targetContent.slice(0, 80);
            try {
                const candidates = await searchWikiContent(searchKeyword, 1);
                if (Array.isArray(candidates) && candidates.length > 0 && candidates[0].slug) {
                    candidateDoc = await getWikiPageDetail(candidates[0].slug);
                }
            } catch (searchErr) {
                console.warn('[AiAssistant] 기존 위키 문서 탐색 실패 (신규 작성으로 진행):', searchErr.message);
            }

            // AI 기반 지능형 병합 또는 신규 초안 작성
            const processed = await smartMergeOrDraftWiki({
                newContent: targetContent,
                newTitle: targetTitle,
                candidateDoc,
                userName
            });

            if (processed.action === 'merge' && candidateDoc) {
                // 기존 문서 내용 갱신 (Living Wiki)
                const updateRes = await updateWikiPage({
                    slug: candidateDoc.slug,
                    content_md: processed.content_md,
                    title: processed.title,
                    category: processed.category,
                    change_summary: processed.merge_summary || 'AI 지능형 보강',
                    author: userName || '가족'
                });

                const verText = updateRes.version ? ` (v${updateRes.version})` : '';
                return {
                    success: true,
                    answer: `가족 위키 문서 **[${processed.category}] ${processed.title}${verText}**에 새로운 내용을 누적 보강했습니다! 🔄\n\n- **보강 요약**: ${processed.merge_summary || '최신 정보 업데이트'}\n- **문서 제목**: ${processed.title}\n\n👉 [**위키 문서 바로가기**](${updateRes.view_url || `/wiki/${candidateDoc.slug}`})`,
                    action: 'wiki_merged',
                    wiki: {
                        slug: candidateDoc.slug,
                        title: processed.title,
                        category: processed.category,
                        view_url: updateRes.view_url || `/wiki/${candidateDoc.slug}`
                    },
                    model: getChatModel()
                };
            }

            // 신규 문서 등록 (새로운 주제)
            const saveRes = await createWikiPage({
                category: processed.category || '생활',
                title: processed.title,
                content_md: processed.content_md,
                slug: processed.slug
            });

            return {
                success: true,
                answer: `가족 위키에 **[${saveRes.category || processed.category}] ${saveRes.title || processed.title}** 문서를 성공적으로 등록했습니다! 📚\n\n- **카테고리**: ${saveRes.category || processed.category}\n- **문서 제목**: ${saveRes.title || processed.title}\n\n👉 [**위키 문서 바로가기**](${saveRes.view_url || `/wiki/${saveRes.slug}`})`,
                action: 'wiki_published',
                wiki: {
                    id: saveRes.id,
                    title: saveRes.title || processed.title,
                    category: saveRes.category || processed.category,
                    slug: saveRes.slug || processed.slug,
                    view_url: saveRes.view_url || `/wiki/${saveRes.slug}`
                },
                model: getChatModel()
            };
        } catch (wikiErr) {
            console.error('[AiAssistant] 위키 문서 자동 처리 실패:', wikiErr);
            return {
                success: true,
                answer: `위키 문서 처리 중 오류가 발생했습니다 (${wikiErr.message}). 잠시 후 다시 시도해 주세요.`,
                model: getChatModel()
            };
        }
    }

    // 질문 의도 기반 최적화 프롬프트 및 타깃 RAG 빌드 (전달 전 PII 마스킹)
    const { text: safeChatPrompt } = scrubPromptPii(cleanPrompt, 1000);
    const { messages } = await buildAiChatPrompt({
        prompt: safeChatPrompt,
        history,
        summaryContext,
        userName,
        user
    });

    // 🔀 질문 내용에 따라 대화 모델(평상시) / 추론 모델(분석·계산 등) 자동 선택
    const picked = selectChatModel(safeChatPrompt);
    const isReasoning = Boolean(picked.mode === 'reasoning' || (picked.mode === 'gemma4b' && /gemma4/i.test(String(picked.model || ''))));

    const chatBody = {
        model: picked.model,
        messages,
        stream: false,
        keep_alive: picked.keepAlive,
        options: Object.assign({
            temperature: 0.5,
            top_p: 0.9,
            num_predict: isReasoning ? 2048 : 1536
        }, picked.numCtx ? { num_ctx: picked.numCtx } : {})
    };
    if (/gemma4|qwen3/i.test(String(picked.model || ''))) {
        chatBody.think = isReasoning;
    }
    let result;
    try {
        result = await sendOllamaRequest('/api/chat', chatBody, picked.timeoutMs);
    } finally {
        if (/e4b/i.test(String(picked.model || ''))) {
            void restoreResidentModel(picked.model, { delayMs: 90000 }).catch(() => {});
        }
    }

    const replyText = (result.message && result.message.content) || result.response;
    const rawAnswer = replyText ? replyText.trim() : '답변을 생성하지 못했습니다.';

    return {
        success: true,
        answer: koreanizeWeatherWords(rawAnswer),
        model: picked.model,
        modelMode: picked.mode
    };
}

const knowledgeService = require('./aiKnowledge.service');

module.exports = {
    checkAiHealth,
    generateAiDailyBriefing,
    askAiAssistant,
    ...knowledgeService
};
