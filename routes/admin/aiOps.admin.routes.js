/**
 * 🤖 관리자 로컬 AI 자동화 제어 & 이력 라우터 (aiOps.admin.routes.js)
 * - 마운트 경로: /api/admin/ai/ops (authenticateToken + requireAdmin 보호)
 */

const express = require('express');
const router = express.Router();
const { loadOpsConfig, saveOpsConfig, readOpsLogs } = require('../../services/ai/ollamaOps.service');

const VALID_SOURCES = new Set(['all', 'note9', 'hp17']);
const VALID_STATUSES = new Set(['all', 'ok', 'fail']);

// 1. 로컬 AI 자동화 설정 상태 및 최근 실행 이력 조회
router.get('/', (req, res) => {
    try {
        const source = req.query.source !== undefined ? String(req.query.source).trim() : 'all';
        const status = req.query.status !== undefined ? String(req.query.status).trim() : 'all';
        const rawLimit = req.query.limit !== undefined ? String(req.query.limit).trim() : '';

        if (!VALID_SOURCES.has(source)) {
            return res.status(400).json({ success: false, message: '출처 필터는 all, note9, hp17 중 하나여야 합니다.' });
        }
        if (!VALID_STATUSES.has(status)) {
            return res.status(400).json({ success: false, message: '상태 필터는 all, ok, fail 중 하나여야 합니다.' });
        }

        let limit = 50;
        if (rawLimit !== '') {
            if (!/^\d+$/.test(rawLimit)) {
                return res.status(400).json({ success: false, message: '조회 개수는 1~200 사이의 정수여야 합니다.' });
            }
            limit = parseInt(rawLimit, 10);
            if (limit < 1 || limit > 200) {
                return res.status(400).json({ success: false, message: '조회 개수는 1~200 사이여야 합니다.' });
            }
        }

        res.setHeader('Cache-Control', 'no-store');
        const config = loadOpsConfig();
        const { logs, summary } = readOpsLogs({ limit, source, status });
        return res.json({ success: true, config, logs, summary });
    } catch (err) {
        console.error('[aiOps.admin] 상태 조회 실패:', err);
        return res.status(500).json({ success: false, message: '로컬 AI 자동화 상태를 불러오지 못했습니다.' });
    }
});

// 2. 로컬 AI 자동화 ON/OFF 전환 저장
router.post('/toggle', (req, res) => {
    try {
        if (!req.body || typeof req.body !== 'object' || typeof req.body.enabled !== 'boolean') {
            return res.status(400).json({ success: false, message: 'enabled 값은 true 또는 false여야 합니다.' });
        }

        const updatedBy = req.user && req.user.username ? String(req.user.username) : 'admin';
        const config = saveOpsConfig({ enabled: req.body.enabled }, updatedBy);

        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true,
            config,
            message: req.body.enabled ? '로컬 AI 자동화를 켰습니다.' : '로컬 AI 자동화를 일시 중지했습니다.'
        });
    } catch (err) {
        console.error('[aiOps.admin] 설정 저장 실패:', err);
        return res.status(500).json({ success: false, message: '로컬 AI 자동화 설정을 저장하지 못했습니다.' });
    }
});

module.exports = router;
