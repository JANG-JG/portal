/**
 * 관리자 가족 한 줄 공지 / 점검 안내 배너 제어 API
 * 마운트 경로: /api/admin/notice
 */
const express = require('express');
const router = express.Router();
const {
    loadNoticeConfig,
    saveNoticeConfig,
    isNoticeActiveNow
} = require('../../services/noticeConfig.service');

router.get('/', (req, res) => {
    try {
        const notice = loadNoticeConfig();
        res.json({
            success: true,
            notice,
            isActiveNow: isNoticeActiveNow(notice)
        });
    } catch (e) {
        console.error('[AdminNotice] 조회 실패:', e.message);
        res.status(500).json({ success: false, message: '공지 설정 조회 중 오류가 발생했습니다.' });
    }
});

router.put('/', (req, res) => {
    try {
        const actor = (req.user && req.user.username) ? req.user.username : 'admin';
        const result = saveNoticeConfig(req.body || {}, actor);
        if (!result.ok) {
            return res.status(400).json({ success: false, message: result.error });
        }
        res.json({
            success: true,
            message: result.notice.enabled
                ? '가족 한 줄 공지 배너가 저장·게시되었습니다.'
                : '가족 한 줄 공지 배너가 숨김(OFF) 처리되었습니다.',
            notice: result.notice,
            isActiveNow: result.isActiveNow
        });
    } catch (e) {
        console.error('[AdminNotice] 저장 실패:', e.message);
        res.status(500).json({ success: false, message: '공지 설정 저장 중 오류가 발생했습니다.' });
    }
});

module.exports = router;
