/**
 * 📌 JG 통합 검색 - 내 서버 보관함(스크랩 아카이브) 전용 라우터 (searchClips.routes.js)
 * - 사용자별 user_id 완벽 격리 (타인 보관함 조회·삭제 차단)
 * - 웹봇 코어를 통해 본문 핵심 텍스트 + og:image 추출 후 SQLite FTS5 영구 색인
 */

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const { listUserClips, removeUserClip } = require('../services/search/webBotStore.service');
const { scrapeAndSaveUserClip } = require('../services/search/webBotScheduler.service');
const { enrichClipWithE2B, saveQuickNoteClip } = require('../services/knowledge/clipAiEnricher.service');
const {
    generateWikiDraftFromUrl,
    savePendingWikiDraft,
    consumePendingWikiDraft
} = require('../services/search/wikiDraft.service');

router.get('/', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const limit = Math.max(1, Math.min(50, parseInt(req.query.limit, 10) || 20));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const offset = (page - 1) * limit;
    const category = String(req.query.category || '').trim().slice(0, 24);
    const tag = String(req.query.tag || '').trim().slice(0, 32);
    const q = String(req.query.q || '').trim().slice(0, 80);
    try {
        const clips = await listUserClips(userId, limit, offset, { category, tag, q });
        res.json({ success: true, clips, page });
    } catch (_) {
        res.status(500).json({ success: false, message: '보관함 목록을 불러오지 못했습니다.' });
    }
});

router.post('/', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const body = req.body || {};
    const sourceType = body.sourceType === 'note' ? 'note' : 'url';
    const syncAi = Boolean(body.syncAi);

    if (sourceType === 'note') {
        const content = String(body.content || body.snippet || '').trim().slice(0, 4000);
        if (!content) {
            return res.status(400).json({ success: false, message: '저장할 메모 내용이 필요합니다.' });
        }
        try {
            const result = await saveQuickNoteClip(userId, {
                title: String(body.title || '').slice(0, 120),
                content,
                syncAi,
                user: req.user
            });
            if (!result.success) {
                return res.status(400).json({ success: false, message: result.message || '메모 스크랩 저장에 실패했습니다.' });
            }
            return res.json({ success: true, clip: result.clip });
        } catch (_) {
            return res.status(500).json({ success: false, message: '메모 스크랩 저장 중 오류가 발생했습니다.' });
        }
    }

    const url = String(body.url || '').trim().slice(0, 1000);
    if (!url || !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ success: false, message: '올바른 웹문서 주소(http/https)가 필요합니다.' });
    }

    try {
        const result = await scrapeAndSaveUserClip(userId, {
            url,
            title: String(body.title || '').slice(0, 200),
            snippet: String(body.snippet || '').slice(0, 400),
            thumbnail: body.thumbnail ? String(body.thumbnail).slice(0, 1000) : null,
            siteName: String(body.siteName || '').slice(0, 60),
            category: String(body.category || 'web').slice(0, 24)
        });
        if (!result.success) {
            return res.status(400).json({ success: false, message: result.message || '보관 처리에 실패했습니다.' });
        }
        let finalClip = result.clip;
        if (finalClip && finalClip.id) {
            if (syncAi) {
                const enriched = await enrichClipWithE2B(userId, finalClip.id, { user: req.user }).catch(() => null);
                if (enriched) finalClip = enriched;
            } else {
                enrichClipWithE2B(userId, finalClip.id, { user: req.user }).catch(() => {});
            }
        }
        res.json({ success: true, clip: finalClip });
    } catch (_) {
        res.status(500).json({ success: false, message: '보관함 저장 중 오류가 발생했습니다.' });
    }
});

router.post('/:id/enrich', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const clipId = parseInt(req.params.id, 10);
    if (!Number.isInteger(clipId) || clipId <= 0) {
        return res.status(400).json({ success: false, message: '유효하지 않은 보관 항목 번호입니다.' });
    }
    try {
        const updated = await enrichClipWithE2B(userId, clipId, { user: req.user });
        if (!updated) {
            return res.status(404).json({ success: false, message: '보관 항목을 찾을 수 없습니다.' });
        }
        return res.json({ success: true, clip: updated });
    } catch (_) {
        return res.status(500).json({ success: false, message: 'AI 요약·태그 정리 중 오류가 발생했습니다.' });
    }
});

router.delete('/', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const id = req.query.id || req.body?.id || null;
    const url = String(req.query.url || req.body?.url || '').trim().slice(0, 1000);
    if (!id && !url) {
        return res.status(400).json({ success: false, message: '삭제할 보관 항목 정보가 없습니다.' });
    }
    try {
        const ok = await removeUserClip(userId, { id, url });
        if (!ok) {
            return res.status(404).json({ success: false, message: '삭제할 보관 항목을 찾지 못했습니다.' });
        }
        res.json({ success: true });
    } catch (_) {
        res.status(500).json({ success: false, message: '보관함 삭제 중 오류가 발생했습니다.' });
    }
});

router.post('/wiki-draft', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const body = req.body || {};
    const url = String(body.url || '').trim().slice(0, 1000);
    if (!url || !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ success: false, message: '올바른 웹문서 주소(http/https)가 필요합니다.' });
    }

    try {
        const result = await generateWikiDraftFromUrl({
            url,
            titleHint: String(body.title || '').slice(0, 200),
            snippetHint: String(body.snippet || '').slice(0, 400)
        });
        if (!result.ok) {
            return res.status(result.status || 422).json({
                success: false,
                message: result.message || '위키 초안을 생성하지 못했습니다.'
            });
        }
        const draftToken = body.issueToken ? savePendingWikiDraft(userId, result) : null;
        return res.json({
            success: true,
            draftToken,
            draft: result
        });
    } catch (_) {
        return res.status(500).json({ success: false, message: '위키 초안 생성 중 오류가 발생했습니다.' });
    }
});

router.get('/wiki-draft/:token', authenticateToken, (req, res) => {
    const userId = req.user.username || 'admin';
    const token = String(req.params.token || '').trim();
    if (!/^[a-f0-9]{16,48}$/i.test(token)) {
        return res.status(400).json({ success: false, message: '유효하지 않은 초안 토큰입니다.' });
    }
    const draft = consumePendingWikiDraft(token, userId);
    if (!draft) {
        return res.status(404).json({ success: false, message: '만료되었거나 찾을 수 없는 위키 초안입니다.' });
    }
    return res.json({ success: true, draft });
});

module.exports = router;
