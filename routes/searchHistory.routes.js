/**
 * 검색 자동완성·연관검색어·검색 이력·설정 서브 라우터 (searchHistory.routes.js)
 */
const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const {
    addHistory,
    deleteHistoryItem,
    clearHistory,
    setAutoSaveSetting,
    getSuggestions
} = require('../services/search/searchHistory.service');

router.get('/suggest', authenticateToken, async (req, res) => {
    const prefix = (req.query.q || '').trim().slice(0, 80);
    try {
        const suggestions = await getSuggestions(req.user, prefix);
        res.json({ success: true, suggestions });
    } catch (e) {
        res.json({ success: true, suggestions: [] });
    }
});

router.get('/related', authenticateToken, async (req, res) => {
    const q = (req.query.q || '').trim().slice(0, 80);
    if (!q || q.length < 2) {
        return res.json({ success: true, query: q, items: [] });
    }
    try {
        const { getRelatedSearches } = require('../services/search/relatedSearch.service');
        const items = await getRelatedSearches(req.user, q);
        res.json({ success: true, query: q, items });
    } catch (_) {
        res.json({ success: true, query: q, items: [] });
    }
});

router.post('/history', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const q = (req.body?.query || '').trim().slice(0, 100);
    if (!q) return res.status(400).json({ success: false, message: '검색어가 비어 있습니다.' });
    const saved = await addHistory(userId, q);
    res.json({ success: true, saved });
});

router.delete('/history/:id', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const ok = await deleteHistoryItem(userId, req.params.id);
    if (!ok) return res.status(404).json({ success: false, message: '삭제할 검색어를 찾지 못했습니다.' });
    res.json({ success: true });
});

router.delete('/history', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    await clearHistory(userId);
    res.json({ success: true });
});

router.patch('/settings', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    if (typeof req.body?.autoSave !== 'boolean') {
        return res.status(400).json({ success: false, message: 'autoSave 값이 올바르지 않습니다.' });
    }
    const autoSave = await setAutoSaveSetting(userId, req.body.autoSave);
    res.json({ success: true, autoSave });
});

module.exports = router;
