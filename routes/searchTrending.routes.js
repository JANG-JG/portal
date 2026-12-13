/**
 * 🔥 JG 포털 - 실시간 통합 이슈 TOP 10 & 1줄 AI 브리핑 라우트 (searchTrending.routes.js)
 * - GET /api/search/trending : 실시간 통합 이슈 TOP 10 조회
 * - GET /api/search/trending/briefing?keyword=... : 선택 이슈의 대표 기사 + 1줄 AI 요약 조회
 */

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const {
    getTrendingIssues,
    getIssueBriefing
} = require('../services/search/trendingIssues.service');

router.get('/', authenticateToken, async (req, res) => {
    try {
        const data = await getTrendingIssues({ force: false });
        res.json({ success: true, ...data });
    } catch (e) {
        console.error('[Trending issues route err]:', e);
        res.status(500).json({ success: false, message: '실시간 이슈를 불러오지 못했습니다.' });
    }
});

router.get('/briefing', authenticateToken, async (req, res) => {
    const keyword = String(req.query.keyword || '').trim().slice(0, 60);
    if (!keyword) {
        return res.status(400).json({ success: false, message: '이슈 키워드가 비어 있습니다.' });
    }
    try {
        const data = await getIssueBriefing(keyword);
        res.json({ success: true, ...data });
    } catch (e) {
        console.error('[Trending briefing route err]:', e);
        res.status(500).json({ success: false, message: '이슈 요약을 불러오지 못했습니다.' });
    }
});

module.exports = router;
