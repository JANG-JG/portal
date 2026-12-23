/**
 * 인증 초대 링크 / 기기 해제 / 전체 로그아웃 / 내 정보 서브 라우터 (authDevice.routes.js)
 */
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { JWT_SECRET, COOKIE_DOMAIN } = require('../config/constants');
const { db } = require('../services/db');
const {
    authenticateToken,
    revokedTokens,
    getClientIp,
    recordLoginLog,
    bumpUserTokenVersion
} = require('../middleware/auth');

// 4. 카톡 원터치 초대 링크 처리 (GET /invite/:token)
router.get('/invite/:token', (req, res) => {
    const inviteToken = req.params.token;
    if (!inviteToken) return res.redirect('/login');

    db.get('SELECT * FROM users WHERE invite_token = ?', [inviteToken], (err, user) => {
        if (err || !user) {
            return res.redirect('/login?error=invalid_invite');
        }

        // 1) 아직 가입하지 않은 초대 링크인 경우: 회원가입 모달로 연결
        if (user.is_registered === 0 || !user.password) {
            return res.redirect(`/login?register_invite=${encodeURIComponent(inviteToken)}&memo=${encodeURIComponent(user.admin_memo || user.nickname || '')}`);
        }

        // 2) 가입 완료되었으나 초기 PIN 변경이 필요한 경우: PIN 변경 모달로 연결
        if (user.pin_reset_required === 1 || !user.pin) {
            const tempToken = jwt.sign(
                { username: user.username, role: user.role || 'family', purpose: 'pin_change_required' },
                JWT_SECRET,
                { expiresIn: '30m' }
            );
            return res.redirect(`/login?invite_token=${encodeURIComponent(tempToken)}&username=${encodeURIComponent(user.username)}&nickname=${encodeURIComponent(user.nickname || '')}`);
        }

        // 이미 PIN 설정이 완료된 가족인 경우: PIN 검증을 거쳐야만 기기 인증이 완료되도록 일회용 검증 토큰 발급
        const verifyToken = jwt.sign(
            { username: user.username, role: user.role || 'family', purpose: 'invite_verify' },
            JWT_SECRET,
            { expiresIn: '30m' }
        );
        return res.redirect(`/login?verify_invite=${encodeURIComponent(verifyToken)}&username=${encodeURIComponent(user.username)}&nickname=${encodeURIComponent(user.nickname || '')}`);
    });
});

// 5. 기기 간편입장 등록 해제 API (POST /api/auth/unlink-device)
router.post('/api/auth/unlink-device', (req, res) => {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const clearOpts = { path: '/', sameSite: 'lax', secure: isHttps };
    const reqHost = (req.hostname || req.headers.host || '').split(':')[0];
    if (reqHost === 'j-jg.cc' || reqHost.endsWith('.j-jg.cc')) {
        clearOpts.domain = COOKIE_DOMAIN;
    }
    res.clearCookie('jg_family_device', clearOpts);
    res.clearCookie('jg_family_device', { path: '/' });
    res.json({ success: true, message: '이 기기에서 간편 입장이 해제되었습니다.' });
});

// 5-1. 모든 기기 로그아웃 API (token_version 증가로 전 기기/서브앱 세션 즉시 무효화)
router.post('/api/auth/logout-all', authenticateToken, async (req, res) => {
    try {
        await bumpUserTokenVersion(req.user.username);
        const authHeader = req.headers['authorization'];
        const bearerToken = (authHeader && authHeader.startsWith('Bearer ')) ? authHeader.split(' ')[1] : null;
        const tokensToRevoke = [req.cookies?.portal_token, bearerToken].filter(Boolean);
        for (const token of tokensToRevoke) {
            try {
                const decoded = jwt.decode(token);
                const expTime = (decoded && decoded.exp) ? decoded.exp * 1000 : Date.now() + 7 * 24 * 60 * 60 * 1000;
                revokedTokens.set(token, expTime);
            } catch (e) {
                revokedTokens.set(token, Date.now() + 7 * 24 * 60 * 60 * 1000);
            }
        }
        const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
        res.clearCookie('portal_token', { path: '/', domain: COOKIE_DOMAIN, secure: isHttps });
        res.clearCookie('portal_token', { path: '/', secure: isHttps });
        res.clearCookie('portal_token', { path: '/', domain: 'j-jg.cc', secure: isHttps });
        res.clearCookie('jg_user_role', { path: '/', domain: COOKIE_DOMAIN, secure: isHttps });
        res.clearCookie('jg_user_role', { path: '/', secure: isHttps });
        res.clearCookie('jg_allowed_services', { path: '/', domain: COOKIE_DOMAIN, secure: isHttps });
        res.clearCookie('jg_allowed_services', { path: '/', secure: isHttps });
        recordLoginLog(req.user.username, getClientIp(req), 'LOGOUT_ALL');
        return res.json({ success: true, message: '모든 기기에서 로그아웃되었습니다. 다시 로그인해 주세요.' });
    } catch (err) {
        console.error('[logout-all] 오류:', err);
        return res.status(500).json({ success: false, message: '전체 로그아웃 처리 중 오류가 발생했습니다.' });
    }
});

// 로그아웃 API
router.get('/logout', (req, res) => {
    const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    if (fetchDest && fetchDest !== 'document' && fetchDest !== 'empty') {
        return res.status(403).send('Forbidden');
    }

    const authHeader = req.headers['authorization'];
    const bearerToken = (authHeader && authHeader.startsWith('Bearer ')) ? authHeader.split(' ')[1] : null;
    const tokensToRevoke = [req.cookies?.portal_token, bearerToken].filter(Boolean);
    for (const token of tokensToRevoke) {
        try {
            const decoded = jwt.decode(token);
            const expTime = (decoded && decoded.exp) ? decoded.exp * 1000 : Date.now() + 7 * 24 * 60 * 60 * 1000;
            revokedTokens.set(token, expTime);
        } catch (e) {
            revokedTokens.set(token, Date.now() + 7 * 24 * 60 * 60 * 1000);
        }
    }

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const secureAttr = isHttps ? '; Secure' : '';

    res.setHeader('Set-Cookie', [
        `portal_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secureAttr}`,
        `portal_token=; Path=/; Domain=${COOKIE_DOMAIN}; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secureAttr}`,
        `portal_token=; Path=/; Domain=j-jg.cc; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secureAttr}`,
        `jg_user_role=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secureAttr}`,
        `jg_user_role=; Path=/; Domain=${COOKIE_DOMAIN}; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secureAttr}`,
        `jg_allowed_services=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secureAttr}`,
        `jg_allowed_services=; Path=/; Domain=${COOKIE_DOMAIN}; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secureAttr}`
    ]);
    if (isHttps) {
        res.setHeader('Clear-Site-Data', '"cookies", "storage", "cache"');
    }

    res.redirect('/login?logout=success');
});

// 내 정보 조회 API (역할, 닉네임, 허용 서비스 포함)
router.get('/api/me', authenticateToken, (req, res) => {
    db.get('SELECT rowid, username, nickname, role, allowed_services FROM users WHERE username = ?', [req.user.username], (err, user) => {
        let allowedServices = ['album', 'news'];
        let role = req.user.role || 'family';
        let nickname = req.user.username;

        if (user) {
            role = user.role || (user.rowid === 1 ? 'admin' : 'family');
            nickname = user.nickname || user.username;
            try {
                if (user.allowed_services) allowedServices = JSON.parse(user.allowed_services);
            } catch (e) {}
        }

        res.json({
            success: true,
            username: req.user.username,
            nickname,
            role,
            isAdmin: role === 'admin',
            allowedServices
        });
    });
});

module.exports = router;
