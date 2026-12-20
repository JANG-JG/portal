/**
 * 🤖 관리자 로컬 AI 자동화 제어 & 이력 라우터 (aiOps.admin.routes.js)
 * - 마운트 경로: /api/admin/ai/ops (authenticateToken + requireAdmin 보호)
 */

const express = require('express');
const router = express.Router();
const { loadOpsConfig, saveOpsConfig, readOpsLogs } = require('../../services/ai/ollamaOps.service');
const {
    getLiveOllamaStatus,
    warmupOllamaModel,
    unloadOllamaModel,
    setForceFallbackMode
} = require('../../services/ai/ollamaControl.service');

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

// 3. HP17 Ollama 실시간 상태 조회 (/api/ps, /api/tags, 지연 ms)
router.get('/live', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const live = await getLiveOllamaStatus();
        return res.json({ success: true, live });
    } catch (err) {
        console.error('[aiOps.admin] Ollama 실시간 조회 실패:', err && err.message);
        return res.status(500).json({ success: false, message: 'HP17 Ollama 상태를 조회하지 못했습니다.' });
    }
});

// 4. HP17 Ollama 모델 1클릭 워밍업
router.post('/warmup', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const model = req.body && typeof req.body.model === 'string' ? req.body.model : '';
    const keepAlive = req.body && req.body.keepAlive !== undefined ? req.body.keepAlive : '15m';
    try {
        const result = await warmupOllamaModel(model, keepAlive);
        const live = await getLiveOllamaStatus();
        return res.json({
            success: true,
            result,
            live,
            message: `${result.model} 모델을 메모리에 미리 올렸습니다 (${result.keepAlive} 유지).`
        });
    } catch (err) {
        if (err && err.statusCode >= 400 && err.statusCode < 600) {
            return res.status(err.statusCode).json({ success: false, message: err.message });
        }
        console.error('[aiOps.admin] Ollama 워밍업 실패:', err && err.message);
        return res.status(502).json({ success: false, message: 'HP17 Ollama 모델 워밍업에 실패했습니다.' });
    }
});

// 5. HP17 Ollama 모델 1클릭 메모리 해제 (keep_alive: 0)
router.post('/unload', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const model = req.body && typeof req.body.model === 'string' ? req.body.model : '';
    try {
        const result = await unloadOllamaModel(model);
        const live = await getLiveOllamaStatus();
        return res.json({
            success: true,
            result,
            live,
            message: `${result.model} 모델을 메모리에서 내렸습니다.`
        });
    } catch (err) {
        if (err && err.statusCode >= 400 && err.statusCode < 600) {
            return res.status(err.statusCode).json({ success: false, message: err.message });
        }
        console.error('[aiOps.admin] Ollama 메모리 해제 실패:', err && err.message);
        return res.status(502).json({ success: false, message: 'HP17 Ollama 모델 메모리 해제에 실패했습니다.' });
    }
});

// 6. HP17 Ollama 즉시 폴백 모드 ON/OFF 전환
router.post('/fallback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.body || typeof req.body !== 'object' || typeof req.body.forceFallback !== 'boolean') {
        return res.status(400).json({ success: false, message: 'forceFallback 값은 true 또는 false여야 합니다.' });
    }
    try {
        const { forceFallback } = await setForceFallbackMode(req.body.forceFallback);
        return res.json({
            success: true,
            forceFallback,
            message: forceFallback
                ? '즉시 폴백 모드를 켰습니다. 이제 HP17 대기 없이 바로 대체 응답을 사용합니다.'
                : '즉시 폴백 모드를 껐습니다. HP17 Ollama 연결을 다시 사용합니다.'
        });
    } catch (err) {
        console.error('[aiOps.admin] 즉시 폴백 설정 실패:', err && err.message);
        return res.status(500).json({ success: false, message: '즉시 폴백 설정을 저장하지 못했습니다.' });
    }
});

module.exports = router;
