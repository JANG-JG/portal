/**
 * 🤖 JG 포털 로컬 AI 비서 라우터 (ai.routes.js)
 * - LG EXAONE 4.0 기반 헬스체크, AI 브리핑, 실시간 가족 대화 API
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const express = require('express');
const router = express.Router();
const { authenticateToken, getClientIp } = require('../middleware/auth');
const {
    checkAiHealth,
    generateAiDailyBriefing,
    askAiAssistant,
    refineMemoToWiki,
    extractRoutineAndTodos,
    summarizeText,
    generateWikiDraft,
    smartMergeOrDraftWiki
} = require('../services/aiAssistant.service');
const { createWikiPage, searchWikiContent, getWikiPageDetail, updateWikiPage } = require('../services/wikiSummary.service');
const { getPortalSummary } = require('../services/portalSummary.service');
const { getAiConfig } = require('../services/aiConfig.service');
const { handleSseChatStream } = require('../services/aiStream.service');
const { orchestrateChatRequest } = require('../services/ai/aiOrchestrator.service');
const { recordAiAuditLog } = require('../services/aiAuditLog.service');
const { undoRecentAction } = require('../services/ai/aiActionUndo.service');
const { executeConfirmedAction } = require('../services/ai/aiOutingWikiActions.service');
const { isServiceAllowed } = require('../services/moduleRegistry.service');
const { detectPromptInjection } = require('../services/ai/aiGuardrails.service');

// 🛡️ [보안 강화] AI 채팅 레이트 리미터 & 동시성 제어 (로컬 PC 과부하 및 DoS 방어)
const chatRateLimitMap = new Map(); // key(user/ip) -> [timestamp]
const CHAT_RATE_LIMIT = 12; // 1분당 최대 12회 질문 가능
const CHAT_WINDOW_MS = 60 * 1000;
let activeAiRequests = 0;
const MAX_CONCURRENT_AI = 2; // 동시 추론 최대 2건 제한

function checkChatRateLimit(key) {
    const now = Date.now();
    let timestamps = chatRateLimitMap.get(key) || [];
    timestamps = timestamps.filter(t => now - t < CHAT_WINDOW_MS);
    if (timestamps.length >= CHAT_RATE_LIMIT) {
        return false;
    }
    timestamps.push(now);
    chatRateLimitMap.set(key, timestamps);
    return true;
}

setInterval(() => {
    const now = Date.now();
    for (const [k, list] of chatRateLimitMap.entries()) {
        const valid = list.filter(t => now - t < CHAT_WINDOW_MS);
        if (valid.length === 0) chatRateLimitMap.delete(k);
        else chatRateLimitMap.set(k, valid);
    }
}, 10 * 60 * 1000).unref();

/** 👤 사용자 친화적 표시 호칭 정제 (admin 계정은 '관리자'로 정중하게 변환) */
function resolveUserName(user) {
    if (!user) return '가족';
    const name = (user.nickname || user.username || '').trim();
    if (!name || name.toLowerCase() === 'admin') return '관리자';
    return name;
}

// 0. AI 비서 런타임 설정 조회 (웰컴 메시지 및 글자 수 제한, 인증 필수)
router.get('/api/ai/config', authenticateToken, (req, res) => {
    try {
        const config = getAiConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: 'AI 설정을 불러오지 못했습니다.' });
    }
});

// 1. AI 노드 헬스체크 (인증 필수 적용)
router.get('/api/ai/health', authenticateToken, async (req, res) => {
    try {
        const health = await checkAiHealth();
        res.json({ success: true, health });
    } catch (err) {
        res.status(500).json({ success: false, message: 'AI 헬스체크 실패' });
    }
});

// 2. 실시간 AI 데일리 브리핑 문장 요청
router.get('/api/ai/briefing', authenticateToken, async (req, res) => {
    let clientClosed = false;
    req.on('close', () => { clientClosed = true; });
    try {
        const forceRefresh = (req.query.refresh === '1' || req.query.refresh === 'true');
        if (forceRefresh) {
            const rateKey = req.user?.username || getClientIp(req);
            if (!checkChatRateLimit(rateKey)) {
                return res.status(429).json({
                    success: false,
                    message: 'AI 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
                });
            }
        }
        const summary = await getPortalSummary(req.user);
        if (clientClosed || res.headersSent || res.destroyed) return;
        const userName = resolveUserName(req.user);

        const aiResult = await generateAiDailyBriefing({
            blood: summary.blood,
            medication: summary.medication,
            weather: summary.weather,
            todayEvents: summary.todayEvents || [],
            asset: summary.asset,
            wiki: summary.wiki,
            album: summary.album,
            briefingHighlights: summary.briefing ? (summary.briefing.highlights || []) : [],
            userName
        }, forceRefresh);

        if (clientClosed || res.headersSent || res.destroyed) return;
        if (aiResult && aiResult.message) {
            return res.json({
                success: true,
                briefing: aiResult.message,
                model: aiResult.model,
                generatedAt: aiResult.generatedAt
            });
        }

        // 폴백: AI 미응답 시 기존 규칙 브리핑 반환
        res.json({
            success: false,
            message: 'AI 응답 대기 중 또는 오프라인',
            fallback: summary.briefing ? summary.briefing.naturalSummary : null
        });
    } catch (err) {
        console.error('[API /api/ai/briefing] 오류:', err);
        if (!clientClosed && !res.headersSent && !res.destroyed) {
            res.status(500).json({ success: false, message: 'AI 브리핑 생성 오류' });
        }
    }
});

// 3. 가족 AI 챗봇 실시간 대화 (입력 검증 + 레이트 리미트 + 동시성 보호 + SSE 스트리밍)
router.post('/api/ai/chat', authenticateToken, async (req, res) => {
    req.setTimeout(600000);
    res.setTimeout(600000);
    try {
        const { message, history, stream, modelPref } = req.body;
        if (!message || typeof message !== 'string' || !message.trim()) {
            return res.status(400).json({ success: false, message: '메시지를 올바르게 입력해 주세요.' });
        }

        // 🛡️ 입력 길이 제한 (동적 설정 반영)
        const aiConfig = getAiConfig();
        const maxLen = aiConfig.maxPromptLength || 1000;
        if (message.length > maxLen) {
            return res.status(400).json({
                success: false,
                message: `질문이 너무 깁니다. ${maxLen.toLocaleString()}자 이하로 간결하게 입력해 주세요.`
            });
        }

        // 🛡️ 요청 빈도 제한 (1분당 12회)
        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({
                success: false,
                message: 'AI 비서 질문 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)'
            });
        }

        // 🛡️ 로컬 PC 동시 추론 보호
        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({
                success: false,
                message: '현재 로컬 AI 엔진이 다른 가족의 요청을 처리 중입니다. 잠시 후 다시 질문해 주세요.'
            });
        }

        activeAiRequests++;
        try {
            // 사용자 권한에 따른 최신 요약 데이터 컨텍스트 주입
            const summary = await getPortalSummary(req.user);
            const userName = resolveUserName(req.user);
            const safeHistory = Array.isArray(history) ? history.slice(-4) : [];

            // ⚡ SSE 실시간 스트리밍 모드 분기 (신규 3계층 RBAC 에이전트 파이프라인 연동)
            const isStreaming = stream === true || req.headers.accept?.includes('text/event-stream');
            if (isStreaming) {
                await orchestrateChatRequest({
                    req,
                    res,
                    prompt: message.trim(),
                    history: safeHistory,
                    user: req.user,
                    preference: modelPref || 'auto'
                });
                return;
            }

            const chatStartMs = Date.now();
            const result = await askAiAssistant({
                prompt: message.trim(),
                history: safeHistory,
                summaryContext: summary,
                userName,
                user: req.user
            });
            recordAiAuditLog({
                user: req.user,
                requestType: result?.action || 'chat',
                routedMode: result?.modelMode || 'balanced',
                model: result?.model || '',
                toolsUsed: [],
                prompt: message.trim(),
                durationMs: Date.now() - chatStartMs,
                status: result?.success === false ? 'ERROR' : 'SUCCESS'
            });

            res.json(result);
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/chat] 오류:', err);
        if (!res.headersSent) {
            res.status(500).json({
                success: false,
                message: 'AI 비서와의 연결에 실패했습니다. (로컬 PC의 Ollama 상태를 확인하세요)'
            });
        }
    }
});

// 3-2. 1단계 확인이 필요한 AI 액션(위키 할일·D-Day·약 복용 체크) 확정/취소 실행
router.post('/api/ai/action/confirm', authenticateToken, async (req, res) => {
    try {
        const confirmToken = typeof req.body?.confirmToken === 'string' ? req.body.confirmToken.trim() : '';
        const decision = typeof req.body?.decision === 'string' ? req.body.decision.trim().toLowerCase() : 'confirm';
        if (!confirmToken || confirmToken.length < 10 || confirmToken.length > 80) {
            return res.status(400).json({ success: false, message: '유효한 확인 토큰이 필요합니다.' });
        }
        if (decision !== 'confirm' && decision !== 'cancel') {
            return res.status(400).json({ success: false, message: '올바른 처리 구분(confirm/cancel)이 필요합니다.' });
        }
        const result = await executeConfirmedAction({ user: req.user, confirmToken, decision });
        recordAiAuditLog({
            user: req.user,
            requestType: decision === 'cancel' ? 'action_cancel' : 'action_confirm',
            routedMode: 'action_agent',
            model: 'action-agent',
            toolsUsed: [result.actionType || 'CONFIRM'],
            prompt: decision === 'cancel' ? '확인 액션 취소' : '확인 액션 실행',
            durationMs: 0,
            status: result.cancelled ? 'CANCELLED' : (result.success ? 'SUCCESS' : 'ERROR')
        });
        const statusCode = result.statusCode || (result.success ? 200 : 400);
        res.status(statusCode).json(result);
    } catch (err) {
        console.error('[API /api/ai/action/confirm] 오류:', err);
        res.status(500).json({ success: false, message: '확인 작업 처리 중 오류가 발생했습니다.' });
    }
});

// 3-1. 방금 AI 대화로 생성한 항목 안전 취소 (본인 소유 검증)
router.post('/api/ai/action/undo', authenticateToken, async (req, res) => {
    try {
        const undoToken = typeof req.body?.undoToken === 'string' ? req.body.undoToken.trim() : null;
        const result = await undoRecentAction({ user: req.user, undoToken });
        recordAiAuditLog({
            user: req.user,
            requestType: 'action_undo',
            routedMode: 'action_agent',
            model: 'action-agent',
            toolsUsed: [result.actionType || 'UNDO'],
            prompt: '방금 등록 취소',
            durationMs: 0,
            status: result.success ? 'UNDO' : 'ERROR'
        });
        res.status(result.success ? 200 : 400).json(result);
    } catch (err) {
        console.error('[API /api/ai/action/undo] 오류:', err);
        res.status(500).json({ success: false, message: '등록 취소 처리 중 오류가 발생했습니다.' });
    }
});

// 4. 메모 ➔ 위키 정돈 API
router.post('/api/ai/memo-to-wiki', authenticateToken, async (req, res) => {
    try {
        if (!isServiceAllowed(req.user, 'wiki')) {
            return res.status(403).json({ success: false, message: '위키 접근 권한이 없습니다.' });
        }
        const { title, content } = req.body;
        if (!content || typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({ success: false, message: '정리할 메모 내용이 없습니다.' });
        }
        if ((title && String(title).length > 200) || content.length > 12000) {
            return res.status(400).json({ success: false, message: '메모 입력 길이가 허용 범위(제목 200자, 본문 12,000자)를 초과했습니다.' });
        }
        const memoInj = detectPromptInjection(`${title || ''}\n${content}`);
        if (memoInj.blocked) {
            return res.status(400).json({ success: false, message: memoInj.message });
        }

        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: 'AI 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)' });
        }

        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
        }

        activeAiRequests++;
        const memoStartMs = Date.now();
        try {
            const userName = resolveUserName(req.user);
            const result = await refineMemoToWiki({ title, content, userName });
            recordAiAuditLog({
                user: req.user,
                requestType: 'memo_wiki',
                routedMode: 'chat',
                model: result?.model || '',
                toolsUsed: ['memo_to_wiki'],
                prompt: title || content.slice(0, 60),
                durationMs: Date.now() - memoStartMs,
                status: result?.success === false ? 'ERROR' : 'SUCCESS'
            });
            res.json(result);
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/memo-to-wiki] 오류:', err);
        res.status(500).json({ success: false, message: '위키 문서 변환 처리 중 오류가 발생했습니다.' });
    }
});

// 5. 메모에서 루틴 및 할 일 자동 감지 API
router.post('/api/ai/extract-routine', authenticateToken, async (req, res) => {
    try {
        const { title, content } = req.body;
        if (!content || typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({ success: false, message: '분석할 메모 내용이 없습니다.' });
        }
        if ((title && String(title).length > 200) || content.length > 12000) {
            return res.status(400).json({ success: false, message: '메모 입력 길이가 허용 범위(제목 200자, 본문 12,000자)를 초과했습니다.' });
        }
        const routineInj = detectPromptInjection(`${title || ''}\n${content}`);
        if (routineInj.blocked) {
            return res.status(400).json({ success: false, message: routineInj.message });
        }

        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: 'AI 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)' });
        }

        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
        }

        activeAiRequests++;
        const routineStartMs = Date.now();
        try {
            const result = await extractRoutineAndTodos({ title, content });
            recordAiAuditLog({
                user: req.user,
                requestType: 'extract_routine',
                routedMode: 'chat',
                model: result?.model || '',
                toolsUsed: ['extract_routine'],
                prompt: title || content.slice(0, 60),
                durationMs: Date.now() - routineStartMs,
                status: result?.success === false ? 'ERROR' : 'SUCCESS'
            });
            res.json(result);
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/extract-routine] 오류:', err);
        res.status(500).json({ success: false, message: '루틴 분석 처리 중 오류가 발생했습니다.' });
    }
});

// 6. 3줄 핵심 요약 API
router.post('/api/ai/summarize', authenticateToken, async (req, res) => {
    try {
        const { text, maxLines = 3 } = req.body;
        if (!text || typeof text !== 'string' || !text.trim()) {
            return res.status(400).json({ success: false, message: '요약할 본문 내용이 없습니다.' });
        }
        if (text.length > 15000) {
            return res.status(400).json({ success: false, message: '요약할 본문이 너무 깁니다. 15,000자 이하로 입력해 주세요.' });
        }
        const sumInj = detectPromptInjection(text);
        if (sumInj.blocked) {
            return res.status(400).json({ success: false, message: sumInj.message });
        }

        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: 'AI 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)' });
        }

        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
        }

        activeAiRequests++;
        const sumStartMs = Date.now();
        try {
            const result = await summarizeText({ text, maxLines });
            recordAiAuditLog({
                user: req.user,
                requestType: 'wiki_summarize',
                routedMode: 'chat',
                model: result?.model || '',
                toolsUsed: ['wiki_summarize'],
                prompt: text.slice(0, 60),
                durationMs: Date.now() - sumStartMs,
                status: result?.success === false ? 'ERROR' : 'SUCCESS'
            });
            res.json(result);
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/summarize] 오류:', err);
        res.status(500).json({ success: false, message: '요약 생성 중 오류가 발생했습니다.' });
    }
});

// 7. 프롬프트 기반 위키 초안 자동 작성 API
router.post('/api/ai/wiki-draft', authenticateToken, async (req, res) => {
    try {
        if (!isServiceAllowed(req.user, 'wiki')) {
            return res.status(403).json({ success: false, message: '위키 접근 권한이 없습니다.' });
        }
        const { prompt, category = '생활' } = req.body;
        if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
            return res.status(400).json({ success: false, message: '작성할 주제를 입력해 주세요.' });
        }
        if (prompt.length > 1500 || String(category || '').length > 50) {
            return res.status(400).json({ success: false, message: '입력 길이가 허용 범위(주제 1,500자, 분류 50자)를 초과했습니다.' });
        }
        const draftInj = detectPromptInjection(`${prompt}\n${category || ''}`);
        if (draftInj.blocked) {
            return res.status(400).json({ success: false, message: draftInj.message });
        }

        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: 'AI 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)' });
        }

        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
        }

        activeAiRequests++;
        const draftStartMs = Date.now();
        try {
            const result = await generateWikiDraft({ prompt, category });
            recordAiAuditLog({
                user: req.user,
                requestType: 'wiki_draft',
                routedMode: 'chat',
                model: result?.model || '',
                toolsUsed: ['wiki_draft'],
                prompt: result?.title || prompt.slice(0, 60),
                durationMs: Date.now() - draftStartMs,
                status: result?.success === false ? 'ERROR' : 'SUCCESS'
            });
            res.json(result);
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/wiki-draft] 오류:', err);
        res.status(500).json({ success: false, message: '위키 초안 작성 중 오류가 발생했습니다.' });
    }
});

// 8. 📚 [위키 1,2단계] 대화/메모 ➔ 원터치 지능형 자동 병합 & 발행 API
router.post('/api/ai/publish-to-wiki', authenticateToken, async (req, res) => {
    try {
        if (!isServiceAllowed(req.user, 'wiki')) {
            return res.status(403).json({ success: false, message: '위키 서비스 접근 권한이 없습니다.' });
        }
        const { title = '', content, category = '생활', forceNew = false } = req.body;
        if (!content || typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({ success: false, message: '위키로 등록할 내용이 없습니다.' });
        }
        if ((title && String(title).length > 200) || content.length > 15000) {
            return res.status(400).json({ success: false, message: '위키 발행 입력 길이가 허용 범위(제목 200자, 본문 15,000자)를 초과했습니다.' });
        }
        const pubInj = detectPromptInjection(`${title || ''}\n${content}`);
        if (pubInj.blocked) {
            return res.status(400).json({ success: false, message: pubInj.message });
        }

        const rateKey = req.user?.username || getClientIp(req);
        if (!checkChatRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: 'AI 요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요. (1분당 최대 12회)' });
        }

        if (activeAiRequests >= MAX_CONCURRENT_AI) {
            return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
        }

        activeAiRequests++;
        const pubStartMs = Date.now();
        try {
            const userName = resolveUserName(req.user);
            const cleanContent = content.trim();

            let candidateDoc = null;
            if (!forceNew) {
                try {
                    const searchKey = title || cleanContent.slice(0, 80);
                    const candidates = await searchWikiContent(searchKey, 1);
                    if (Array.isArray(candidates) && candidates.length > 0 && candidates[0].slug) {
                        candidateDoc = await getWikiPageDetail(candidates[0].slug);
                    }
                } catch (e) {
                    console.warn('[publish-to-wiki] 후보 탐색 건너뜀:', e.message);
                }
            }

            const processed = await smartMergeOrDraftWiki({
                newContent: cleanContent,
                newTitle: title,
                candidateDoc,
                userName
            });

            if (processed.action === 'merge' && candidateDoc) {
                const updateRes = await updateWikiPage({
                    slug: candidateDoc.slug,
                    content_md: processed.content_md,
                    title: processed.title,
                    category: processed.category,
                    change_summary: processed.merge_summary || 'AI 지능형 보강',
                    author: userName || '가족'
                });
                recordAiAuditLog({
                    user: req.user,
                    requestType: 'publish_wiki_merge',
                    routedMode: 'chat',
                    model: processed?.model || '',
                    toolsUsed: ['smart_merge_wiki'],
                    prompt: processed.title || title || cleanContent.slice(0, 60),
                    durationMs: Date.now() - pubStartMs,
                    status: 'SUCCESS'
                });

                return res.json({
                    success: true,
                    action: 'merge',
                    id: candidateDoc.id,
                    title: processed.title,
                    category: processed.category,
                    slug: candidateDoc.slug,
                    view_url: updateRes.view_url || `/wiki/${candidateDoc.slug}`,
                    message: `기존 '${processed.title}' 문서에 새 내용이 누적 보강되었습니다. (${processed.merge_summary || '업데이트'})`
                });
            }

            const saveRes = await createWikiPage({
                category: processed.category || category,
                title: processed.title,
                content_md: processed.content_md,
                slug: processed.slug
            });
            recordAiAuditLog({
                user: req.user,
                requestType: 'publish_wiki_create',
                routedMode: 'chat',
                model: processed?.model || '',
                toolsUsed: ['publish_wiki'],
                prompt: saveRes.title || processed.title || title || cleanContent.slice(0, 60),
                durationMs: Date.now() - pubStartMs,
                status: 'SUCCESS'
            });

            res.json({
                success: true,
                action: 'create',
                id: saveRes.id,
                title: saveRes.title || processed.title,
                category: saveRes.category || processed.category,
                slug: saveRes.slug || processed.slug,
                view_url: saveRes.view_url || `/wiki/${saveRes.slug}`,
                message: '가족 위키 새 문서가 성공적으로 발행되었습니다.'
            });
        } finally {
            activeAiRequests = Math.max(0, activeAiRequests - 1);
        }
    } catch (err) {
        console.error('[API /api/ai/publish-to-wiki] 오류:', err);
        res.status(500).json({ success: false, message: '위키 문서 처리 중 오류가 발생했습니다.' });
    }
});

module.exports = router;
