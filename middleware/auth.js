const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, COOKIE_DOMAIN, ADMIN_USERS } = require('../config/constants');
const { db } = require('../services/db');

// 🛡️ [보안 강화] 로그아웃된 JWT 무효화(Blacklist) 파일 기반 영속 관리 (DB 스키마 무변경)
const REVOKED_TOKENS_FILE = path.resolve(__dirname, '../data/revoked-tokens.json');
const revokedTokenHashes = new Map(); // sha256(token) -> expiresAt (timestamp)
let persistTimer = null;

function hashRevokedToken(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function loadRevokedTokensFromDisk() {
    try {
        if (!fs.existsSync(REVOKED_TOKENS_FILE)) return;
        const raw = fs.readFileSync(REVOKED_TOKENS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        const now = Date.now();
        for (const [key, exp] of Object.entries(parsed)) {
            if (typeof exp === 'number' && exp > now) {
                revokedTokenHashes.set(key, exp);
            }
        }
    } catch (e) {
        console.warn('⚠️ [Auth] 블랙리스트 파일 복원 실패 (무시됨):', e.message);
    }
}

function persistRevokedTokensSync() {
    try {
        const dir = path.dirname(REVOKED_TOKENS_FILE);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        const now = Date.now();
        const out = {};
        for (const [k, exp] of revokedTokenHashes.entries()) {
            if (exp > now) out[k] = exp;
        }
        const tmpFile = `${REVOKED_TOKENS_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(out), { mode: 0o600 });
        fs.renameSync(tmpFile, REVOKED_TOKENS_FILE);
        try { fs.chmodSync(REVOKED_TOKENS_FILE, 0o600); } catch (_) {}
    } catch (e) {
        console.warn('⚠️ [Auth] 블랙리스트 파일 저장 실패:', e.message);
    }
}

function scheduleRevokedTokensPersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
        persistTimer = null;
        persistRevokedTokensSync();
    }, 300);
    if (typeof persistTimer.unref === 'function') persistTimer.unref();
}

loadRevokedTokensFromDisk();

const revokedTokens = {
    has(token) {
        if (!token) return false;
        const key = hashRevokedToken(token);
        const exp = revokedTokenHashes.get(key);
        if (exp === undefined) return false;
        if (exp <= Date.now()) {
            revokedTokenHashes.delete(key);
            return false;
        }
        return true;
    },
    set(token, expiresAt) {
        if (!token) return this;
        const exp = typeof expiresAt === 'number' ? expiresAt : (Date.now() + 7 * 24 * 60 * 60 * 1000);
        revokedTokenHashes.set(hashRevokedToken(token), exp);
        scheduleRevokedTokensPersist();
        return this;
    },
    delete(token) {
        if (!token) return false;
        const deleted = revokedTokenHashes.delete(hashRevokedToken(token));
        if (deleted) scheduleRevokedTokensPersist();
        return deleted;
    }
};

// 30분마다 만료된 블랙리스트 토큰 및 token_version 캐시 정리
setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [t, exp] of revokedTokenHashes.entries()) {
        if (exp <= now) {
            revokedTokenHashes.delete(t);
            changed = true;
        }
    }
    if (changed) persistRevokedTokensSync();
    for (const [u, entry] of userAuthStateCache.entries()) {
        if (!entry || now - entry.fetchedAt > USER_AUTH_CACHE_TTL_MS * 4) {
            userAuthStateCache.delete(u);
        }
    }
}, 30 * 60 * 1000).unref();

// 🛡️ [AUD-05] token_version 전역 세션 무효화 15초 TTL 캐시
const USER_AUTH_CACHE_TTL_MS = 15 * 1000;
const USER_AUTH_CACHE_MAX = 200;
const userAuthStateCache = new Map(); // username -> { exists, tokenVersion, fetchedAt }

function invalidateTokenVersionCache(username) {
    if (!username) return;
    userAuthStateCache.delete(String(username));
}

function getUserTokenVersionState(username) {
    const key = String(username || '');
    if (!key) return Promise.resolve({ exists: false, tokenVersion: 0 });
    const now = Date.now();
    const cached = userAuthStateCache.get(key);
    if (cached && now - cached.fetchedAt < USER_AUTH_CACHE_TTL_MS) {
        return Promise.resolve({ exists: cached.exists, tokenVersion: cached.tokenVersion });
    }
    return new Promise((resolve) => {
        db.get('SELECT token_version FROM users WHERE username = ?', [key], (err, row) => {
            if (err) {
                if (cached) return resolve({ exists: cached.exists, tokenVersion: cached.tokenVersion });
                return resolve({ exists: true, tokenVersion: 1 });
            }
            const state = row
                ? { exists: true, tokenVersion: Number(row.token_version || 1) }
                : { exists: false, tokenVersion: 0 };
            if (!userAuthStateCache.has(key) && userAuthStateCache.size >= USER_AUTH_CACHE_MAX) {
                const oldestKey = userAuthStateCache.keys().next().value;
                if (oldestKey) userAuthStateCache.delete(oldestKey);
            }
            userAuthStateCache.set(key, { ...state, fetchedAt: Date.now() });
            resolve(state);
        });
    });
}

function bumpUserTokenVersion(username) {
    const key = String(username || '');
    if (!key) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        db.run(
            'UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE username = ?',
            [key],
            function (err) {
                invalidateTokenVersionCache(key);
                if (err) return reject(err);
                if (this.changes === 0) return resolve(null);
                db.get('SELECT token_version FROM users WHERE username = ?', [key], (qErr, row) => {
                    if (qErr || !row) return resolve(null);
                    const nextTv = Number(row.token_version || 1);
                    userAuthStateCache.set(key, { exists: true, tokenVersion: nextTv, fetchedAt: Date.now() });
                    resolve(nextTv);
                });
            }
        );
    });
}

function buildLoginRedirect(req) {
    const origUrl = req.originalUrl || req.path || '';
    const cleanPath = origUrl.split('?')[0];
    if (cleanPath === '/study' || cleanPath.startsWith('/study/')) {
        const nextQuery = (cleanPath !== '/study' && cleanPath !== '/study/' && !cleanPath.startsWith('/study/login') && !cleanPath.startsWith('/study/logout'))
            ? `?next=${encodeURIComponent(origUrl)}`
            : '';
        return `/study/login${nextQuery}`;
    }
    const nextQuery = (origUrl.startsWith('/') && !origUrl.startsWith('//') && origUrl !== '/' && origUrl !== '/login')
        ? `?next=${encodeURIComponent(origUrl)}`
        : '';
    return `/login${nextQuery}`;
}

function isApiPath(req) {
    return ((req.originalUrl || req.path || '').split('?')[0]).startsWith('/api/');
}

// 토큰 인증 미들웨어
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const bearerToken = (authHeader && authHeader.startsWith('Bearer ')) ? authHeader.split(' ')[1] : null;
    const token = req.cookies?.portal_token || bearerToken;
    if (!token) {
        if (isApiPath(req)) {
            return res.status(401).json({ success: false, message: '인증이 필요합니다.' });
        }
        return res.redirect(buildLoginRedirect(req));
    }

    // 🛡️ 로그아웃된 무효화 토큰(블랙리스트) 검증
    if (revokedTokens.has(token)) {
        if (req.cookies && req.cookies.portal_token) {
            res.clearCookie('portal_token', { path: '/', domain: COOKIE_DOMAIN });
        }
        if (isApiPath(req)) {
            return res.status(401).json({ success: false, message: '로그아웃된 토큰입니다. 다시 로그인해 주세요.' });
        }
        return res.redirect(buildLoginRedirect(req));
    }

    let user = null;
    try {
        user = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        user = null;
    }

    if (!user || !user.username || user.purpose) {
        if (req.cookies && req.cookies.portal_token) {
            res.clearCookie('portal_token', { path: '/', domain: COOKIE_DOMAIN });
        }
        if (isApiPath(req)) {
            return res.status(401).json({ success: false, message: '인증이 만료되었습니다.' });
        }
        return res.redirect(buildLoginRedirect(req));
    }

    getUserTokenVersionState(user.username).then((state) => {
        const tokenTv = Number(user.tv || 1);
        if (!state.exists || tokenTv !== Number(state.tokenVersion || 1)) {
            if (req.cookies && req.cookies.portal_token) {
                res.clearCookie('portal_token', { path: '/', domain: COOKIE_DOMAIN });
                res.clearCookie('portal_token', { path: '/' });
            }
            if (isApiPath(req)) {
                return res.status(401).json({ success: false, message: '인증이 만료되었거나 로그아웃되었습니다. 다시 로그인해 주세요.' });
            }
            return res.redirect(buildLoginRedirect(req));
        }

        // 🧒 어린이(kid) 계정은 오직 학습실(/study, /api/study/*)만 접근 가능
        if (user.role === 'kid') {
            const reqPath = (req.originalUrl || req.path || '').split('?')[0];
            const isKidAllowed =
                reqPath === '/study' ||
                reqPath.startsWith('/study/') ||
                reqPath === '/api/study' ||
                reqPath.startsWith('/api/study/') ||
                reqPath === '/api/me' ||
                reqPath.startsWith('/api/auth/') ||
                reqPath === '/api/jg-ui' ||
                reqPath === '/logout' ||
                reqPath === '/login' ||
                reqPath.startsWith('/invite/');

            if (!isKidAllowed) {
                if (reqPath.startsWith('/api/')) {
                    return res.status(403).json({ success: false, message: '학습 전용 계정에서는 이용할 수 없습니다.' });
                }
                return res.redirect('/study');
            }
        }

        user.tv = state.tokenVersion;
        req.user = user;
        return next();
    }).catch(() => {
        if (isApiPath(req)) {
            return res.status(401).json({ success: false, message: '인증 확인 중 오류가 발생했습니다.' });
        }
        return res.redirect(buildLoginRedirect(req));
    });
}

// 🛡️ [보안 강화] 관리자 권한(RBAC) 검증 미들웨어
function requireAdmin(req, res, next) {
    if (!req.user || !req.user.username || (req.user.role !== 'admin' && !ADMIN_USERS.has(req.user.username))) {
        if (isApiPath(req)) {
            return res.status(403).json({ success: false, message: '관리자 전용 기능입니다. 접근 권한이 없습니다.' });
        }
        return res.redirect('/error?code=403&path=' + encodeURIComponent(req.originalUrl || req.path));
    }
    next();
}

// 클라이언트 실제 접속 IP 추출 유틸리티 (로컬 Cloudflared/프록시 경유 시에만 CF/XFF 헤더 신뢰)
function getClientIp(req) {
    const remote = req.socket?.remoteAddress || req.ip || '';
    const isTrustedLoopbackProxy = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (isTrustedLoopbackProxy) {
        if (req.headers['cf-connecting-ip']) {
            return req.headers['cf-connecting-ip'].toString().trim();
        }
        const forwarded = req.headers['x-forwarded-for'];
        if (forwarded) {
            return forwarded.split(',')[0].trim();
        }
    }
    return remote || '127.0.0.1';
}

// 🛡️ [보안 강화] 로그인 무차별 대입(Brute-Force) 방어 인메모리 레이트 리미터
const loginAttemptsMap = new Map(); // IP -> { count, lockedUntil, firstAttemptAt }

function checkLoginRateLimit(ip) {
    const now = Date.now();
    const entry = loginAttemptsMap.get(ip);
    if (!entry) return { allowed: true };

    if (entry.lockedUntil && entry.lockedUntil > now) {
        const remainingMinutes = Math.ceil((entry.lockedUntil - now) / 60000);
        return { allowed: false, remainingMinutes };
    }

    if (now - entry.firstAttemptAt > 15 * 60 * 1000) {
        loginAttemptsMap.delete(ip);
        return { allowed: true };
    }

    return { allowed: true };
}

function recordLoginFailure(ip) {
    const now = Date.now();
    const entry = loginAttemptsMap.get(ip) || { count: 0, lockedUntil: 0, firstAttemptAt: now };
    entry.count += 1;
    if (entry.count >= 5) {
        entry.lockedUntil = now + 15 * 60 * 1000; // 15분 잠금
    }
    loginAttemptsMap.set(ip, entry);
}

function recordLoginSuccess(ip) {
    loginAttemptsMap.delete(ip);
}

// 30분마다 만료된 엔트리 정리
setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of loginAttemptsMap.entries()) {
        if ((entry.lockedUntil && entry.lockedUntil <= now) || (now - entry.firstAttemptAt > 30 * 60 * 1000)) {
            loginAttemptsMap.delete(ip);
        }
    }
}, 30 * 60 * 1000).unref();

// 보안 로그인 시도 이력 기록 헬퍼
function recordLoginLog(username, ip, status) {
    try {
        db.run(
            `INSERT INTO login_logs (username, ip, status, attempted_at) VALUES (?, ?, ?, datetime('now', 'localtime'))`,
            [username || 'unknown', ip || 'unknown', status],
            (err) => {
                if (err) console.error('로그인 이력 DB 저장 실패:', err);
            }
        );
    } catch (e) {
        console.error('로그인 이력 DB 예외:', e);
    }
}

module.exports = {
    revokedTokens,
    authenticateToken,
    requireAdmin,
    getClientIp,
    checkLoginRateLimit,
    recordLoginFailure,
    recordLoginSuccess,
    recordLoginLog,
    invalidateTokenVersionCache,
    getUserTokenVersionState,
    bumpUserTokenVersion
};
