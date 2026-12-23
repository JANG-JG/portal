const express = require('express');
const router = express.Router();
const { db } = require('../services/db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const {
    getAllModules,
    getUserModules,
    getNavModules,
    getQuickStripItems,
    getModuleById,
    toggleModuleEnabled,
    createOrUpdateModule,
    moveModuleOrder,
    reorderAllModules,
    deleteModule,
    CORE_MODULE_IDS
} = require('../services/moduleRegistry.service');
const { getModuleMetrics, getAllModulesKpiSummary } = require('../services/moduleMetrics.service');
const { getDashboardState, saveDashboardConfig, resetDashboardConfig } = require('../services/dashboardConfig.service');

const INTERNAL_ERR_RE = /SQLITE_|ENOENT|EACCES|ECONN|TypeError|ReferenceError|SyntaxError|Cannot read|not a function|stack/i;
function safeClientError(err, fallback, tag) {
    const msg = err && typeof err.message === 'string' ? err.message.trim() : '';
    if (!msg || msg.length > 120 || INTERNAL_ERR_RE.test(msg)) {
        console.error(`[modules:${tag}]`, err && err.message ? err.message : err);
        return fallback;
    }
    return msg;
}

/**
 * DB에서 사용자의 최신 allowed_services 및 role을 가져오는 헬퍼
 * @param {object} reqUser - JWT 토큰에서 디코딩된 req.user
 * @returns {Promise<object>} 최신 권한이 반영된 user 객체
 */
function fetchFreshUserData(reqUser) {
    return new Promise((resolve) => {
        if (!reqUser || !reqUser.username) {
            return resolve(reqUser);
        }
        db.get('SELECT username, role, nickname, allowed_services FROM users WHERE username = ?', [reqUser.username], (err, row) => {
            if (err || !row) {
                return resolve(reqUser);
            }
            resolve({
                ...reqUser,
                role: row.role || reqUser.role,
                nickname: row.nickname || reqUser.nickname,
                allowed_services: row.allowed_services
            });
        });
    });
}

// 1. 현재 사용자에게 허용된 모듈 전체 메타데이터 조회
router.get('/', authenticateToken, async (req, res) => {
    try {
        const freshUser = await fetchFreshUserData(req.user);
        const modules = getUserModules(freshUser);
        res.json({
            success: true,
            count: modules.length,
            modules
        });
    } catch (err) {
        console.error('[API /api/modules] 오류:', err);
        res.status(500).json({ success: false, message: '모듈 목록 조회 실패' });
    }
});

// 2. 상단 내비게이션 바 전용 메뉴 데이터 조회
router.get('/nav', authenticateToken, async (req, res) => {
    try {
        const freshUser = await fetchFreshUserData(req.user);
        const navModules = getNavModules(freshUser);
        res.json({
            success: true,
            navModules
        });
    } catch (err) {
        console.error('[API /api/modules/nav] 오류:', err);
        res.status(500).json({ success: false, message: '내비게이션 모듈 조회 실패' });
    }
});

// 3. 원터치 빠른 실행(Quick Strip) 전용 데이터 조회
router.get('/quick-strip', authenticateToken, async (req, res) => {
    try {
        const freshUser = await fetchFreshUserData(req.user);
        const quickItems = getQuickStripItems(freshUser);
        res.json({
            success: true,
            quickItems
        });
    } catch (err) {
        console.error('[API /api/modules/quick-strip] 오류:', err);
        res.status(500).json({ success: false, message: '빠른 실행 목록 조회 실패' });
    }
});

// 4. 단일 모듈 상세 조회
router.get('/detail/:id', authenticateToken, async (req, res) => {
    try {
        const freshUser = await fetchFreshUserData(req.user);
        const permittedModules = getUserModules(freshUser);
        const permittedMod = permittedModules.find(m => m.id === req.params.id);
        if (!permittedMod) {
            return res.status(403).json({ success: false, message: '해당 모듈에 접근할 권한이 없거나 존재하지 않습니다.' });
        }
        const mod = getModuleById(req.params.id);
        if (!mod || mod.enabled === false) {
            return res.status(404).json({ success: false, message: '해당 모듈을 찾을 수 없습니다.' });
        }
        res.json({ success: true, module: mod });
    } catch (err) {
        res.status(500).json({ success: false, message: '모듈 상세 조회 실패' });
    }
});

// 5. 관리자 전용 전체 모듈 목록 조회 (비활성 모듈 및 관리자 설정 포함)
router.get('/admin/all', authenticateToken, requireAdmin, (req, res) => {
    try {
        const all = getAllModules(true);
        res.json({
            success: true,
            count: all.length,
            modules: all,
            coreModuleIds: Array.from(CORE_MODULE_IDS)
        });
    } catch (err) {
        console.error('[API /api/modules/admin/all] 오류:', err);
        res.status(500).json({ success: false, message: '관리자 모듈 목록 조회 실패' });
    }
});

// 6. 관리자: 모듈 On/Off 활성화 토글
router.patch('/admin/:id/toggle', authenticateToken, requireAdmin, (req, res) => {
    try {
        const updated = toggleModuleEnabled(req.params.id);
        res.json({
            success: true,
            message: `모듈 [${updated.name}] 상태가 [${updated.enabled ? '활성화' : '비활성화'}] 되었습니다.`,
            module: updated
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '상태 변경 실패', 'toggle') });
    }
});

// 7. 관리자: 신규 서비스 모듈 등록
router.post('/admin', authenticateToken, requireAdmin, (req, res) => {
    try {
        const created = createOrUpdateModule(req.body, true);
        res.json({
            success: true,
            message: `신규 서비스 [${created.name}] 모듈이 성공적으로 등록되었습니다.`,
            module: created
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '모듈 등록 실패', 'create') });
    }
});

// 8. 관리자: 전체 모듈 순서 일괄 재배열 (동적 :id 라우트보다 먼저 선언)
router.put('/admin/reorder', authenticateToken, requireAdmin, (req, res) => {
    try {
        const { orderedIds } = req.body;
        if (!Array.isArray(orderedIds)) {
            return res.status(400).json({ success: false, message: '모듈 ID 배열(orderedIds)이 필요합니다.' });
        }
        const updatedList = reorderAllModules(orderedIds);
        res.json({
            success: true,
            message: '모듈 노출 순서가 일괄 저장되었습니다.',
            modules: updatedList
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '순서 재정렬 실패', 'reorder') });
    }
});

// 9. 관리자: 기존 모듈 설정 수정
router.put('/admin/:id', authenticateToken, requireAdmin, (req, res) => {
    try {
        const payload = { ...req.body, id: req.params.id };
        const updated = createOrUpdateModule(payload, false);
        res.json({
            success: true,
            message: `서비스 [${updated.name}] 모듈 정보가 성공적으로 수정되었습니다.`,
            module: updated
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '모듈 수정 실패', 'update') });
    }
});

// 10. 관리자: 모듈 순서 한 단계 위/아래 이동
router.patch('/admin/:id/move', authenticateToken, requireAdmin, (req, res) => {
    try {
        const { direction } = req.body;
        if (!['up', 'down'].includes(direction)) {
            return res.status(400).json({ success: false, message: '이동 방향은 up 또는 down 이어야 합니다.' });
        }
        const updatedList = moveModuleOrder(req.params.id, direction);
        res.json({
            success: true,
            message: '모듈 노출 순서가 변경되었습니다.',
            modules: updatedList
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '순서 이동 실패', 'move') });
    }
});

// 11. 관리자: 모듈 삭제 (코어 모듈 보호)
router.delete('/admin/:id', authenticateToken, requireAdmin, (req, res) => {
    try {
        deleteModule(req.params.id);
        res.json({
            success: true,
            message: `모듈 [${req.params.id}]이(가) 안전하게 삭제되었습니다.`
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '모듈 삭제 실패', 'delete') });
    }
});

// 12. 관리자/사용자: 특정 모듈 표준 KPI 메트릭 조회 (허용된 모듈만 조회 가능)
router.get('/:id/metrics', authenticateToken, async (req, res) => {
    try {
        const freshUser = await fetchFreshUserData(req.user);
        const permittedModules = getUserModules(freshUser);
        if (!permittedModules.some(m => m.id === req.params.id)) {
            return res.status(403).json({ success: false, message: '해당 모듈의 메트릭을 조회할 권한이 없습니다.' });
        }
        const metrics = await getModuleMetrics(req.params.id);
        res.json(metrics);
    } catch (err) {
        res.status(404).json({ success: false, message: safeClientError(err, '메트릭 조회 실패', 'metrics') });
    }
});

// 13. 관리자: 전체 모듈 KPI 종합 요약 조회
router.get('/admin/kpis', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const summary = await getAllModulesKpiSummary();
        res.json(summary);
    } catch (err) {
        res.status(500).json({ success: false, message: 'KPI 집계 실패' });
    }
});

// 14. 공통: 대시보드 위젯 + 섹션 배치 설정 조회 (인증 필수)
router.get('/dashboard/config', authenticateToken, (req, res) => {
    try {
        const { widgets, sections } = getDashboardState();
        res.json({ success: true, count: widgets.length, widgets, sections });
    } catch (err) {
        res.status(500).json({ success: false, message: '대시보드 위젯 설정 조회 실패' });
    }
});

// 13. 관리자: 대시보드 위젯 + 섹션 배치 일괄 저장
router.put('/dashboard/config', authenticateToken, requireAdmin, (req, res) => {
    try {
        const { widgets, sections } = req.body;
        if (!Array.isArray(widgets)) {
            return res.status(400).json({ success: false, message: 'widgets 배열이 필요합니다.' });
        }
        const saved = saveDashboardConfig(widgets, sections);
        res.json({
            success: true,
            message: '메인 대시보드 화면 구성이 성공적으로 저장되었습니다.',
            widgets: saved.widgets,
            sections: saved.sections
        });
    } catch (err) {
        res.status(400).json({ success: false, message: safeClientError(err, '대시보드 설정 저장 실패', 'saveDashboard') });
    }
});

// 14. 관리자: 대시보드 위젯 기본 배치로 초기화
router.post('/dashboard/reset', authenticateToken, requireAdmin, (req, res) => {
    try {
        const restored = resetDashboardConfig();
        res.json({
            success: true,
            message: '대시보드 화면 구성이 기본값으로 복원되었습니다.',
            widgets: restored.widgets,
            sections: restored.sections
        });
    } catch (err) {
        res.status(500).json({ success: false, message: '기본값 복원 실패' });
    }
});

module.exports = router;
