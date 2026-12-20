const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const { db } = require('../services/db');

// 서브 관리자 라우터 마운트
const bloodAdminRoutes = require('./admin/blood.admin.routes');
const newsAdminRoutes = require('./admin/news.admin.routes');
const familyAdminRoutes = require('./admin/family.admin.routes');
const albumAdminRoutes = require('./admin/album.admin.routes');
const backupAdminRoutes = require('./admin/backup.admin.routes');
const dbAdminRoutes = require('./admin/db.admin.routes');
const assetAdminRoutes = require('./admin/asset.admin.routes');
const aiOpsAdminRoutes = require('./admin/aiOps.admin.routes');
const aiAdminRoutes = require('./admin/ai.admin.routes');
const wikiAdminRoutes = require('./admin/wiki.admin.routes');
const pushAdminRoutes = require('./admin/push.admin.routes');
const systemAdminRoutes = require('./admin/system.admin.routes');
const serverAlertsAdminRoutes = require('./admin/serverAlerts.admin.routes');
const studyAdminRoutes = require('./admin/study.admin.routes');
const searchAdminRoutes = require('./admin/search.admin.routes');
const overviewHomeAdminRoutes = require('./admin/overviewHome.admin.routes');
const schedulerAdminRoutes = require('./admin/scheduler.admin.routes');
const noticeAdminRoutes = require('./admin/notice.admin.routes');
const lifeAdminRoutes = require('./admin/life.admin.routes');
const newsWeatherAdminRoutes = require('./admin/newsWeather.admin.routes');
const securityAuditAdminRoutes = require('./admin/securityAudit.admin.routes');
const { adminAuditMiddleware } = require('../services/adminAudit.service');
const { isAdminOriginAllowed } = require('../config/constants');

// 🛡️ 서브도메인 XSS → 관리자 API 연쇄 호출 및 CSRF 차단 가드
function verifyAdminOriginGuard(req, res, next) {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        return res.status(403).json({ success: false, message: '허용되지 않은 출처의 관리자 요청입니다.' });
    }
    const origin = req.headers.origin;
    if (origin && !isAdminOriginAllowed(origin)) {
        return res.status(403).json({ success: false, message: '허용되지 않은 출처의 관리자 요청입니다.' });
    }
    if (!origin && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers.referer) {
        try {
            const refOrigin = new URL(req.headers.referer).origin;
            if (!isAdminOriginAllowed(refOrigin)) {
                return res.status(403).json({ success: false, message: '허용되지 않은 출처의 관리자 요청입니다.' });
            }
        } catch (_) {
            return res.status(403).json({ success: false, message: '허용되지 않은 출처의 관리자 요청입니다.' });
        }
    }
    next();
}

router.use(verifyAdminOriginGuard);

// 관리자 상태 변경 작업 자동 감사 로그 미들웨어
router.use(adminAuditMiddleware);

router.use('/blood', bloodAdminRoutes);
router.use('/news', newsAdminRoutes);
router.use('/news', newsWeatherAdminRoutes);
router.use('/family', familyAdminRoutes);
router.use('/album', albumAdminRoutes);
router.use('/backup', backupAdminRoutes);
router.use('/db', dbAdminRoutes);
router.use('/asset', assetAdminRoutes);
router.use('/ai/ops', aiOpsAdminRoutes);
router.use('/ai', aiAdminRoutes);
router.use('/wiki', wikiAdminRoutes);
router.use('/push', pushAdminRoutes);
router.use('/study', studyAdminRoutes);
router.use('/search', searchAdminRoutes);
router.use('/schedulers', schedulerAdminRoutes);
router.use('/notice', noticeAdminRoutes);
router.use('/life', lifeAdminRoutes);
router.use('/security', securityAuditAdminRoutes);
router.use('/', overviewHomeAdminRoutes);
router.use('/', systemAdminRoutes);
router.use('/', serverAlertsAdminRoutes);

// 관리자 마스터 비밀번호 변경
router.post('/change-password', async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || newPassword.length < 6) {
        return res.status(400).json({ success: false, message: '새 비밀번호는 6자리 이상이어야 합니다.' });
    }

    db.get('SELECT * FROM users WHERE username = ?', [req.user.username], async (err, user) => {
        if (err || !user) {
            return res.status(404).json({ success: false, message: '사용자를 찾을 수 없습니다.' });
        }

        const match = await bcrypt.compare(currentPassword, user.password);
        if (!match) {
            return res.status(400).json({ success: false, message: '현재 비밀번호가 일치하지 않습니다.' });
        }

        const newHash = await bcrypt.hash(newPassword, 10);
        db.run('UPDATE users SET password = ? WHERE username = ?', [newHash, req.user.username], (updateErr) => {
            if (updateErr) {
                return res.status(500).json({ success: false, message: '비밀번호 변경 중 데이터베이스 오류가 발생했습니다.' });
            }
            res.json({ success: true, message: '관리자 마스터 비밀번호가 성공적으로 변경되었습니다.' });
        });
    });
});

module.exports = router;
