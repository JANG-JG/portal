/**
 * 🤖 관리자 AI 비서 제어 라우터 (ai.admin.routes.js)
 * - 첫 환영 인사말 및 1회 질문 글자 수 제한 관리
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const express = require('express');
const router = express.Router();
const { getAiConfig, updateAiConfig } = require('../../services/aiConfig.service');
const { checkAiHealth } = require('../../services/aiAssistant.service');
const { CHAT_MODEL, BALANCED_MODEL, GEMMA4B_MODEL, REASONING_MODEL } = require('../../services/aiModelRouter.service');

// 1. AI 설정 조회 (관리자)
router.get('/', (req, res) => {
    try {
        const config = getAiConfig();
        res.json({ success: true, config, envDefaults: { chatModel: CHAT_MODEL, balancedModel: BALANCED_MODEL, gemma4bModel: GEMMA4B_MODEL, reasoningModel: REASONING_MODEL } });
    } catch (err) {
        console.error('[ai.admin] AI 설정 조회 실패:', err);
        res.status(500).json({ success: false, message: 'AI 설정을 불러오지 못했습니다.' });
    }
});

// 2. AI 설정 저장 (관리자)
router.post('/', async (req, res) => {
    try {
        const { welcomeMessage, maxPromptLength, heroIcon, heroTitle, heroDescription } = req.body;
        const { chatModel, balancedModel, gemma4bModel, reasoningModel, chatNumCtx, balancedNumCtx, gemma4bNumCtx, reasoningNumCtx, chatModelLabel, balancedModelLabel, gemma4bModelLabel, reasoningModelLabel } = req.body;
        const MODEL_RE = /^[A-Za-z0-9._:\/-]{0,100}$/;
        if ((chatModel !== undefined && !MODEL_RE.test(String(chatModel).trim())) ||
            (balancedModel !== undefined && !MODEL_RE.test(String(balancedModel).trim())) ||
            (gemma4bModel !== undefined && !MODEL_RE.test(String(gemma4bModel).trim())) ||
            (reasoningModel !== undefined && !MODEL_RE.test(String(reasoningModel).trim()))) {
            return res.status(400).json({ success: false, message: '모델명은 영문/숫자/.:_-/ 만 사용할 수 있습니다. (예: gemma3:1b, gemma3:4b, exaone4:opt)' });
        }
        for (const v of [chatNumCtx, balancedNumCtx, gemma4bNumCtx, reasoningNumCtx]) {
            const n = parseInt(v, 10);
            if (v !== undefined && v !== '' && !(n === 0 || (n >= 512 && n <= 131072))) {
                return res.status(400).json({ success: false, message: '컨텍스트 창은 0(기본값) 또는 512~131,072 사이여야 합니다.' });
            }
        }

        if (welcomeMessage !== undefined && (typeof welcomeMessage !== 'string' || !welcomeMessage.trim())) {
            return res.status(400).json({ success: false, message: '첫 인사말을 올바르게 입력해 주세요.' });
        }

        if (maxPromptLength !== undefined) {
            const len = parseInt(maxPromptLength, 10);
            if (isNaN(len) || len < 100 || len > 4000) {
                return res.status(400).json({ success: false, message: '최대 글자 수는 100자에서 4,000자 사이여야 합니다.' });
            }
        }

        if (heroIcon !== undefined && (typeof heroIcon !== 'string' || !heroIcon.trim())) {
            return res.status(400).json({ success: false, message: '히어로 아이콘을 올바르게 입력해 주세요.' });
        }

        if (heroTitle !== undefined && (typeof heroTitle !== 'string' || !heroTitle.trim())) {
            return res.status(400).json({ success: false, message: '히어로 타이틀을 올바르게 입력해 주세요.' });
        }

        const {
            actionCalendarEnabled,
            actionMemoEnabled,
            actionHealthEnabled,
            actionWikiEnabled,
            actionOutingEnabled,
            smartCardProvider
        } = req.body;

        if (smartCardProvider !== undefined && !['local_first', 'local_only', 'gemini_first'].includes(String(smartCardProvider).trim())) {
            return res.status(400).json({ success: false, message: '프로바이더 모드는 local_first, local_only, gemini_first 중 하나여야 합니다.' });
        }

        const result = await updateAiConfig({
            welcomeMessage,
            maxPromptLength,
            heroIcon,
            heroTitle,
            heroDescription,
            chatModel,
            balancedModel,
            gemma4bModel,
            reasoningModel,
            chatNumCtx,
            balancedNumCtx,
            gemma4bNumCtx,
            reasoningNumCtx,
            chatModelLabel,
            balancedModelLabel,
            gemma4bModelLabel,
            reasoningModelLabel,
            actionCalendarEnabled,
            actionMemoEnabled,
            actionHealthEnabled,
            actionWikiEnabled,
            actionOutingEnabled,
            smartCardProvider
        });

        if (!result.success) {
            return res.status(500).json({ success: false, message: '설정 데이터베이스 저장에 실패했습니다.' });
        }

        res.json({ success: true, message: 'AI 비서 설정이 성공적으로 저장되었습니다.', config: result.config });
    } catch (err) {
        console.error('[ai.admin] AI 설정 저장 실패:', err);
        res.status(500).json({ success: false, message: '설정 저장 중 오류가 발생했습니다.' });
    }
});

// 3. AI 노드 상태, 적재 모델 및 VRAM/메모리 점유 진단 (관리자)
router.get('/health', async (req, res) => {
    try {
        const { getOllamaRuntimeDetails } = require('../../services/aiAuditLog.service');
        const health = await getOllamaRuntimeDetails();
        res.json({ success: true, health });
    } catch (err) {
        console.error('[ai.admin] AI 헬스체크 실패:', err);
        res.status(500).json({ success: false, message: 'AI 헬스체크 실패' });
    }
});

// 3-1. 포털 AI 비서 대화·라우팅 비식별 감사 로그 조회 (관리자)
router.get('/audit-logs', async (req, res) => {
    try {
        const { getAiAuditSummary } = require('../../services/aiAuditLog.service');
        const summary = await getAiAuditSummary(req.query.limit || 60);
        res.json({ success: true, ...summary });
    } catch (err) {
        console.error('[ai.admin] AI 감사 로그 조회 실패:', err);
        res.status(500).json({ success: false, message: 'AI 감사 로그 조회에 실패했습니다.' });
    }
});

// 4. AI 브리핑 최신 상태 및 기상청 데이터 연동 현황 (관리자 관제)
router.get('/briefing-status', async (req, res) => {
    try {
        const { getLiveWeatherData } = require('../../services/weather.service');
        const weather = await getLiveWeatherData();
        res.json({
            success: true,
            weather: {
                city: weather?.city,
                temp: weather?.temp,
                condition: weather?.condition,
                min_temp: weather?.min_temp,
                max_temp: weather?.max_temp,
                feels_like: weather?.feels_like,
                data_source: weather?.data_source,
                source_label: weather?.source_label,
                is_kma: (weather?.data_source === 'kma' || weather?.source_label === '기상청 공식'),
                updated_at: weather?.updated_at
            }
        });
    } catch (err) {
        console.error('[ai.admin] 브리핑 날씨 상태 조회 실패:', err);
        res.status(500).json({ success: false, message: '브리핑 날씨 상태 조회 실패' });
    }
});

// 5. 사용 비중 기반 자동 VRAM 상주 상태 조회 (관리자)
router.get('/warmup-status', async (req, res) => {
    try {
        const { getWarmupDashboardStatus } = require('../../services/ai/aiModelWarmup.service');
        const status = await getWarmupDashboardStatus();
        res.json({ success: true, status });
    } catch (err) {
        console.error('[ai.admin] 자동 상주 상태 조회 실패:', err);
        res.status(500).json({ success: false, message: '자동 상주 상태 조회에 실패했습니다.' });
    }
});

// 6. 사용 비중 기반 자동 VRAM 상주 On/Off 전환 (관리자)
router.post('/warmup-toggle', async (req, res) => {
    try {
        const { setAutoWarmupEnabled, isAutoWarmupEnabled } = require('../../services/ai/aiModelWarmup.service');
        const enabled = req.body && typeof req.body.enabled === 'boolean'
            ? req.body.enabled
            : !(await isAutoWarmupEnabled());
        await setAutoWarmupEnabled(enabled);
        res.json({
            success: true,
            enabled,
            message: enabled ? '사용 비중 기반 자동 상주가 켜졌습니다.' : '사용 비중 기반 자동 상주가 꺼졌습니다.'
        });
    } catch (err) {
        console.error('[ai.admin] 자동 상주 토글 실패:', err);
        res.status(500).json({ success: false, message: '자동 상주 설정 변경에 실패했습니다.' });
    }
});

// 7. 사용 비중 기반 VRAM 즉시 최적화 탑재 (관리자)
router.post('/warmup-now', async (req, res) => {
    try {
        const { runAutoWarmup } = require('../../services/ai/aiModelWarmup.service');
        const result = await runAutoWarmup({ force: true });
        res.json({ success: true, result });
    } catch (err) {
        console.error('[ai.admin] 수동 워밍업 실행 실패:', err);
        res.status(500).json({ success: false, message: '즉시 최적화 탑재 실행에 실패했습니다.' });
    }
});

module.exports = router;
