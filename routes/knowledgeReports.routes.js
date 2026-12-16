/**
 * 📊 JG 포털 새벽 E4B 데일리/주간 자동 리포트 API 라우터 (knowledgeReports.routes.js)
 * - 마운트 경로: /api/reports
 * - authenticateToken 필수 + req.user.username 기반 엄격한 사용자 격리
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 입력값·권한 검증
 */

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const {
    getLatestReport,
    listUserReports,
    getUserReportPrefs,
    saveUserReportPrefs
} = require('../services/knowledge/knowledgeReportStore.service');
const { generateReportForUser } = require('../services/knowledge/e4bReportGenerator.service');

const MANUAL_GEN_COOLDOWN_MS = 30 * 1000;
const JOB_STALE_MS = 8 * 60 * 1000;
const manualGenCooldownMap = new Map();
const reportJobStateMap = new Map();

function getJobSnapshot(userId, reportType) {
    const key = `${userId}:${reportType}`;
    const job = reportJobStateMap.get(key);
    if (!job) return null;
    if (job.status === 'running' && (Date.now() - job.startedAt) > JOB_STALE_MS) {
        const timedOut = {
            status: 'error',
            mode: job.mode,
            startedAt: job.startedAt,
            finishedAt: Date.now(),
            error: '생성 시간이 초과되었습니다. 다시 시도해 주세요.'
        };
        reportJobStateMap.set(key, timedOut);
        return timedOut;
    }
    return job;
}

router.get('/latest', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    try {
        const [daily, weekly, preferences] = await Promise.all([
            getLatestReport(userId, 'daily'),
            getLatestReport(userId, 'weekly'),
            getUserReportPrefs(userId)
        ]);
        res.json({
            success: true,
            daily,
            weekly,
            preferences,
            jobs: {
                daily: getJobSnapshot(userId, 'daily'),
                weekly: getJobSnapshot(userId, 'weekly')
            }
        });
    } catch (_) {
        res.status(500).json({ success: false, message: '최신 리포트를 불러오지 못했습니다.' });
    }
});

router.get('/history', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const typeRaw = String(req.query.type || '').trim();
    const reportType = (typeRaw === 'daily' || typeRaw === 'weekly') ? typeRaw : '';
    const limit = Math.min(30, Math.max(1, parseInt(req.query.limit, 10) || 10));
    try {
        const reports = await listUserReports(userId, { reportType, limit });
        res.json({ success: true, reports });
    } catch (_) {
        res.status(500).json({ success: false, message: '리포트 이력을 불러오지 못했습니다.' });
    }
});

router.get('/preferences', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    try {
        const preferences = await getUserReportPrefs(userId);
        res.json({ success: true, preferences });
    } catch (_) {
        res.status(500).json({ success: false, message: '리포트 알림 설정을 불러오지 못했습니다.' });
    }
});

router.put('/preferences', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const body = req.body || {};
    try {
        const preferences = await saveUserReportPrefs(userId, {
            dailyEnabled: body.dailyEnabled,
            weeklyEnabled: body.weeklyEnabled,
            telegramDaily: body.telegramDaily,
            telegramWeekly: body.telegramWeekly
        });
        res.json({ success: true, preferences });
    } catch (_) {
        res.status(500).json({ success: false, message: '리포트 알림 설정 저장에 실패했습니다.' });
    }
});

router.post('/generate', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const typeRaw = String(req.body?.type || 'daily').trim();
    const modeRaw = String(req.body?.mode || 'fast').trim();
    const mode = modeRaw === 'precision' ? 'precision' : 'fast';

    if (typeRaw !== 'daily' && typeRaw !== 'weekly') {
        return res.status(400).json({ success: false, message: '리포트 유형은 daily 또는 weekly만 허용됩니다.' });
    }

    const jobKey = `${userId}:${typeRaw}`;
    const currentJob = getJobSnapshot(userId, typeRaw);
    if (currentJob && currentJob.status === 'running') {
        return res.status(202).json({
            success: true,
            status: 'running',
            type: typeRaw,
            mode: currentJob.mode,
            startedAt: currentJob.startedAt,
            message: '이미 로컬 AI가 리포트를 작성 중입니다.'
        });
    }

    const lastTs = manualGenCooldownMap.get(jobKey) || 0;
    const remainSec = Math.ceil((MANUAL_GEN_COOLDOWN_MS - (Date.now() - lastTs)) / 1000);
    if (remainSec > 0) {
        return res.status(429).json({
            success: false,
            message: `잠시 후 다시 시도해 주세요. (${remainSec}초 대기)`
        });
    }

    const startedAt = Date.now();
    manualGenCooldownMap.set(jobKey, startedAt);
    reportJobStateMap.set(jobKey, {
        status: 'running',
        mode,
        startedAt,
        finishedAt: null,
        error: null,
        reportId: null
    });

    const userSnapshot = {
        username: userId,
        role: req.user.role || 'family',
        nickname: req.user.nickname || userId,
        allowed_services: req.user.allowed_services || null,
        weather_city: req.user.weather_city || 'Seoul'
    };

    // Cloudflare 100초 프록시 타임아웃(524) 방지를 위해 비동기 백그라운드 실행 후 202 즉시 응답
    setImmediate(async () => {
        try {
            const result = await generateReportForUser(userSnapshot, typeRaw, {
                force: true,
                mode,
                unloadAfter: mode === 'precision'
            });
            reportJobStateMap.set(jobKey, {
                status: 'done',
                mode,
                startedAt,
                finishedAt: Date.now(),
                error: null,
                reportId: result?.report?.id || null
            });
        } catch (err) {
            manualGenCooldownMap.delete(jobKey);
            console.error('[KnowledgeReports] generate 오류:', err && err.message ? err.message : err);
            reportJobStateMap.set(jobKey, {
                status: 'error',
                mode,
                startedAt,
                finishedAt: Date.now(),
                error: '리포트 생성 중 오류가 발생했습니다.',
                reportId: null
            });
        }
    });

    return res.status(202).json({
        success: true,
        status: 'running',
        type: typeRaw,
        mode,
        startedAt,
        message: mode === 'fast'
            ? '로컬 AI(빠른 모드)가 리포트 작성을 시작했습니다.'
            : '로컬 AI(정밀 모드)가 리포트 작성을 시작했습니다.'
    });
});

module.exports = router;
