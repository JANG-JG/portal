/**
 * ==============================================================================
 * 🌙 JG 통합 알림 방해금지(DND) API 라우터
 * (portal/routes/dnd.routes.js)
 * ------------------------------------------------------------------------------
 * - 마운트 경로: /api/notification/dnd
 * - 사용자별 방해금지 설정 조회/저장, 즉시 일시 방해금지(1시간/3시간/내일 아침까지)
 * - 내부 서비스(뉴스·자산 직접 텔레그램 발송)용 로컬 상태 조회 엔드포인트 제공
 * ==============================================================================
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const { INTERNAL_API_SECRET } = require('../config/constants');
const {
    isValidTimeStr,
    isDndBypassEvent,
    evaluateDndStatus,
    computeQuickMuteUntil,
    getUserDndConfig,
    saveUserDndConfig
} = require('../services/notification/dnd.service');

const ALLOWED_PRESETS = new Set(['1h', '3h', 'tomorrow_morning']);
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isInternalAllowed(req) {
    const internalSecret = req.headers['x-internal-secret'];
    if (
        typeof INTERNAL_API_SECRET === 'string' &&
        INTERNAL_API_SECRET.length > 0 &&
        typeof internalSecret === 'string' &&
        internalSecret.length === INTERNAL_API_SECRET.length &&
        crypto.timingSafeEqual(Buffer.from(internalSecret), Buffer.from(INTERNAL_API_SECRET))
    ) {
        return true;
    }

    // 동일 호스트 로컬 프로세스(뉴스·자산 등)의 직접 호출만 허용 (외부 프록시/터널 헤더 존재 시 차단)
    const remoteAddr = String((req.socket && req.socket.remoteAddress) || '');
    const hasProxyHeader = Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
    return LOOPBACK_ADDRS.has(remoteAddr) && !hasProxyHeader;
}

// 1. 내 방해금지 설정 및 현재 적용 상태 조회
router.get('/', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    try {
        const dnd = await getUserDndConfig(userId);
        const status = evaluateDndStatus(dnd);
        res.json({ success: true, dnd, status });
    } catch (e) {
        res.status(500).json({ success: false, message: '방해금지 설정 조회에 실패했습니다.' });
    }
});

// 2. 내 방해금지 예약 시간표 저장
router.put('/', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const body = req.body || {};

    // 입력 시각 형식 검증
    if (body.weekday !== undefined) {
        if (typeof body.weekday !== 'object' || !body.weekday ||
            !isValidTimeStr(body.weekday.start) || !isValidTimeStr(body.weekday.end)) {
            return res.status(400).json({ success: false, message: '평일 방해금지 시각 형식이 올바르지 않습니다. (HH:MM)' });
        }
    }
    if (body.weekend !== undefined) {
        if (typeof body.weekend !== 'object' || !body.weekend ||
            !isValidTimeStr(body.weekend.start) || !isValidTimeStr(body.weekend.end)) {
            return res.status(400).json({ success: false, message: '주말 방해금지 시각 형식이 올바르지 않습니다. (HH:MM)' });
        }
    }

    try {
        const current = await getUserDndConfig(userId);
        const nextConfig = {
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : current.enabled,
            splitWeekend: body.splitWeekend !== undefined ? Boolean(body.splitWeekend) : current.splitWeekend,
            weekday: body.weekday ? { start: body.weekday.start.trim(), end: body.weekday.end.trim() } : current.weekday,
            weekend: body.weekend ? { start: body.weekend.start.trim(), end: body.weekend.end.trim() } : current.weekend,
            muteUntil: body.muteUntil !== undefined ? body.muteUntil : current.muteUntil
        };
        const saved = await saveUserDndConfig(userId, nextConfig);
        const status = evaluateDndStatus(saved);
        res.json({ success: true, dnd: saved, status, message: '방해금지 설정이 저장되었습니다.' });
    } catch (e) {
        res.status(500).json({ success: false, message: '방해금지 설정 저장에 실패했습니다.' });
    }
});

// 3. 즉시 일시 방해금지 설정 (1시간 / 3시간 / 내일 아침까지)
router.post('/quick-mute', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    const preset = String((req.body && req.body.preset) || '').trim();
    if (!ALLOWED_PRESETS.has(preset)) {
        return res.status(400).json({ success: false, message: '지원하지 않는 일시 방해금지 프리셋입니다.' });
    }

    try {
        const current = await getUserDndConfig(userId);
        const muteUntil = computeQuickMuteUntil(preset, current);
        const saved = await saveUserDndConfig(userId, { ...current, muteUntil });
        const status = evaluateDndStatus(saved);
        res.json({ success: true, dnd: saved, status, message: `${status.label || '일시 방해금지가 설정되었습니다.'}` });
    } catch (e) {
        res.status(500).json({ success: false, message: '일시 방해금지 설정에 실패했습니다.' });
    }
});

// 4. 즉시 일시 방해금지 해제
router.delete('/quick-mute', authenticateToken, async (req, res) => {
    const userId = req.user.username || 'admin';
    try {
        const current = await getUserDndConfig(userId);
        const saved = await saveUserDndConfig(userId, { ...current, muteUntil: null });
        const status = evaluateDndStatus(saved);
        res.json({ success: true, dnd: saved, status, message: '일시 방해금지가 해제되었습니다.' });
    } catch (e) {
        res.status(500).json({ success: false, message: '일시 방해금지 해제에 실패했습니다.' });
    }
});

// 5. 내부 서비스(뉴스·자산 직접 텔레그램 발송)용 DND 상태 조회
router.get('/internal-status', async (req, res) => {
    if (!isInternalAllowed(req)) {
        return res.status(403).json({ success: false, message: '내부 전용 API입니다.' });
    }

    const userId = String(req.query.user_id || 'admin').trim().slice(0, 64) || 'admin';
    const severity = String(req.query.severity || 'normal').trim().slice(0, 32);
    const eventType = String(req.query.event_type || '').trim().slice(0, 64);

    if (isDndBypassEvent({ severity, eventType })) {
        return res.json({ success: true, active: false, bypassed: true, reason: null, until: null });
    }

    try {
        const config = await getUserDndConfig(userId);
        const status = evaluateDndStatus(config);
        res.json({
            success: true,
            active: status.active,
            bypassed: false,
            reason: status.reason,
            until: status.until,
            label: status.label
        });
    } catch (e) {
        res.status(500).json({ success: false, active: false, message: '상태 조회 실패' });
    }
});

module.exports = router;
