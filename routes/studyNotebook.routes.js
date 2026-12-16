/**
 * ==============================================================================
 * 어린이 학습실 「말하는 종합장」 API & 페이지 라우터 (studyNotebook.routes.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 인증·인가·격리
 * ==============================================================================
 */

const path = require('path');
const express = require('express');
const router = express.Router();
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const {
    getProfiles,
    resolveChildProfileId
} = require('../services/study/studyDb.service');
const {
    getNotebookConfig,
    updateNotebookConfig,
    getTodayUsageCount,
    recognizeHandwriting,
    listNotebookWords,
    deleteNotebookWord,
    getNotebookAdminSummary
} = require('../services/study/studyNotebook.service');
const { callGeminiAudioStt } = require('../services/study/studyNotebookVision.helper');

const recognizeRateMap = new Map();
function allowRecognize(key, maxCount = 20, windowMs = 5 * 60 * 1000) {
    const now = Date.now();
    const list = (recognizeRateMap.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= maxCount) return false;
    list.push(now);
    recognizeRateMap.set(key, list);
    return true;
}

// 1. 전용 페이지: /study/notebook
router.get('/study/notebook', authenticateToken, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.sendFile(path.join(__dirname, '..', 'public', 'study', 'notebook.html'));
});

// 2. 상태 + 단어장 초기 조회
router.get('/api/study/notebook/status', authenticateToken, async (req, res) => {
    try {
        const [profiles, config] = await Promise.all([
            getProfiles(),
            getNotebookConfig()
        ]);
        const childId = await resolveChildProfileId(req.query.childId, req.user);
        const [todayUsed, words] = await Promise.all([
            getTodayUsageCount(childId),
            listNotebookWords(childId, 30)
        ]);
        const profile = profiles.find((p) => p.id === childId) || profiles[0] || null;
        res.json({
            success: true,
            enabled: config.enabled,
            dailyLimit: config.dailyLimit,
            todayUsed,
            remaining: Math.max(0, config.dailyLimit - todayUsed),
            childId,
            childName: profile?.display_name || (childId === 'second' ? '둘째' : '첫째'),
            profiles: profiles.map((p) => ({
                id: p.id,
                displayName: p.display_name,
                avatarEmoji: p.avatar_emoji || '🧒'
            })),
            words
        });
    } catch (err) {
        console.error('말하는 종합장 상태 조회 오류:', err);
        res.status(500).json({ success: false, message: '종합장 정보를 불러오지 못했어요.' });
    }
});

// 3. 손글씨 인식 + 뜻/음절/칭찬 팁 반환
router.post('/api/study/notebook/recognize', authenticateToken, async (req, res) => {
    const userKey = req.user?.username || req.ip || 'study';
    if (!allowRecognize(`nb:${userKey}`)) {
        return res.status(429).json({
            success: false,
            message: '잠깐 숨 고르고 다시 눌러 볼까요? (잠시 후 다시 시도해 주세요)'
        });
    }

    try {
        const config = await getNotebookConfig();
        if (!config.enabled) {
            return res.status(403).json({
                success: false,
                message: '말하는 종합장 글씨 읽기 기능이 잠시 꺼져 있어요.'
            });
        }

        const { childId: rawChildId, imageDataUrl, lang, mode, targetWord, saveToWordbook } = req.body || {};
        if (!imageDataUrl || typeof imageDataUrl !== 'string') {
            return res.status(400).json({
                success: false,
                message: '글씨 그림이 비어 있어요. 먼저 종합장에 글씨를 써 보세요!'
            });
        }

        const childId = await resolveChildProfileId(rawChildId, req.user);
        const todayUsed = await getTodayUsageCount(childId);
        if (todayUsed >= config.dailyLimit) {
            return res.status(429).json({
                success: false,
                code: 'QUOTA_EXCEEDED',
                todayUsed,
                dailyLimit: config.dailyLimit,
                remaining: 0,
                message: `오늘 글씨 읽기 횟수(${config.dailyLimit}번)를 모두 사용했어요! 내일 또 써 보아요.`
            });
        }

        const result = await recognizeHandwriting({
            childId,
            imageDataUrl,
            lang,
            mode,
            targetWord,
            saveToWordbook: saveToWordbook !== false
        });

        const nextUsed = todayUsed + 1;
        res.json({
            success: true,
            result,
            quota: {
                todayUsed: nextUsed,
                dailyLimit: config.dailyLimit,
                remaining: Math.max(0, config.dailyLimit - nextUsed)
            }
        });
    } catch (err) {
        console.error('말하는 종합장 인식 오류:', err?.message || err);
        const isClientErr = /형식|크기|비어/.test(String(err?.message || ''));
        res.status(isClientErr ? 400 : 500).json({
            success: false,
            message: isClientErr
                ? err.message
                : '글씨를 읽는 중 잠시 문제가 생겼어요. 다시 한 번 눌러 주세요!'
        });
    }
});

// 3-2. 말하고 따라쓰기 음성 받아쓰기 (Gemini Audio STT, 전 기기 호환)
router.post('/api/study/notebook/transcribe', authenticateToken, async (req, res) => {
    try {
        const rateKey = `stt:${req.user?.id || req.ip || 'anon'}`;
        if (!allowRecognize(rateKey, 25, 5 * 60 * 1000)) {
            return res.status(429).json({
                success: false,
                message: '잠시 숨을 고른 뒤 다시 말해 볼까요?'
            });
        }
        const config = await getNotebookConfig();
        if (!config.enabled) {
            return res.status(403).json({
                success: false,
                message: '말하는 종합장 기능이 잠시 꺼져 있어요.'
            });
        }
        const { audioDataUrl, lang } = req.body || {};
        const result = await callGeminiAudioStt({
            audioDataUrl,
            lang: lang === 'en' ? 'en' : 'ko'
        });
        if (result.blocked) {
            return res.json({
                success: true,
                heard: false,
                text: '',
                message: '예쁘고 고운 말로 다시 말해 볼까요?'
            });
        }
        res.json({
            success: true,
            heard: Boolean(result.heard),
            text: result.text || ''
        });
    } catch (err) {
        console.error('말하는 종합장 음성 인식 오류:', err?.message || err);
        const isClientErr = /형식|크기|짧아요|올바르지/.test(String(err?.message || ''));
        res.status(isClientErr ? 400 : 500).json({
            success: false,
            message: isClientErr
                ? err.message
                : '목소리를 알아듣는 중 잠시 문제가 생겼어요. 다시 말해 보거나 아래에 직접 입력해 주세요!'
        });
    }
});

// 4. 내가 쓴 단어장 목록 조회
router.get('/api/study/notebook/words', authenticateToken, async (req, res) => {
    try {
        const childId = await resolveChildProfileId(req.query.childId, req.user);
        const words = await listNotebookWords(childId, req.query.limit || 30);
        res.json({ success: true, childId, words });
    } catch (err) {
        console.error('단어장 목록 조회 오류:', err);
        res.status(500).json({ success: false, message: '단어장을 불러오지 못했어요.' });
    }
});

// 5. 내가 쓴 단어장 항목 삭제 (child_id 격리)
router.delete('/api/study/notebook/words/:id', authenticateToken, async (req, res) => {
    try {
        const childId = await resolveChildProfileId(req.query.childId || req.body?.childId, req.user);
        const deleted = await deleteNotebookWord(childId, req.params.id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: '삭제할 단어를 찾지 못했어요.' });
        }
        res.json({ success: true });
    } catch (err) {
        console.error('단어장 삭제 오류:', err);
        res.status(500).json({ success: false, message: '단어를 삭제하지 못했어요.' });
    }
});

// 6. 관리자: 말하는 종합장 요약·설정·로그 조회
router.get('/api/admin/study/notebook', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const summary = await getNotebookAdminSummary();
        res.json({ success: true, ...summary });
    } catch (err) {
        console.error('관리자 말하는 종합장 조회 오류:', err);
        res.status(500).json({ success: false, message: '말하는 종합장 운영 정보를 불러오지 못했습니다.' });
    }
});

// 7. 관리자: 말하는 종합장 ON/OFF 및 일일 한도 저장
router.put('/api/admin/study/notebook/settings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { enabled, dailyLimit } = req.body || {};
        const config = await updateNotebookConfig({
            enabled: typeof enabled === 'boolean' ? enabled : undefined,
            dailyLimit
        });
        res.json({ success: true, config, message: '말하는 종합장 설정을 저장했습니다.' });
    } catch (err) {
        console.error('관리자 말하는 종합장 설정 저장 오류:', err);
        res.status(500).json({ success: false, message: '설정을 저장하지 못했습니다.' });
    }
});

module.exports = router;
