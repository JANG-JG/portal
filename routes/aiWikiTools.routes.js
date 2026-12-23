/**
 * 🤖 JG 포털 AI 위키 초안 작성 및 지능형 병합·발행 서브 라우터 (aiWikiTools.routes.js)
 */
const express = require('express');
const { authenticateToken, getClientIp } = require('../middleware/auth');
const { generateWikiDraft, smartMergeOrDraftWiki } = require('../services/aiAssistant.service');
const { createWikiPage, searchWikiContent, getWikiPageDetail, updateWikiPage } = require('../services/wikiSummary.service');
const { recordAiAuditLog } = require('../services/aiAuditLog.service');
const { isServiceAllowed } = require('../services/moduleRegistry.service');
const { detectPromptInjection } = require('../services/ai/aiGuardrails.service');

function createAiWikiToolsRouter({ checkChatRateLimit, resolveUserName, acquireAiSlot, releaseAiSlot }) {
    const router = express.Router();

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

            if (!acquireAiSlot()) {
                return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
            }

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
                releaseAiSlot();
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

            if (!acquireAiSlot()) {
                return res.status(503).json({ success: false, message: 'AI 엔진이 다른 작업을 처리 중입니다. 잠시 후 시도해 주세요.' });
            }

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
                releaseAiSlot();
            }
        } catch (err) {
            console.error('[API /api/ai/publish-to-wiki] 오류:', err);
            res.status(500).json({ success: false, message: '위키 문서 처리 중 오류가 발생했습니다.' });
        }
    });

    return router;
}

module.exports = createAiWikiToolsRouter;
