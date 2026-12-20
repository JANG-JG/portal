const crypto = require('crypto');
const { INTERNAL_API_SECRET } = require('../config/constants');

/**
 * 내부 서비스 간 HTTP 통신용 x-internal-secret 상수시간 검증
 */
function verifyInternalSecret(req) {
    if (!req || !req.headers) return false;
    const provided = req.headers['x-internal-secret'];
    if (typeof INTERNAL_API_SECRET !== 'string' || INTERNAL_API_SECRET.length === 0) {
        return false;
    }
    if (typeof provided !== 'string' || provided.length !== INTERNAL_API_SECRET.length) {
        return false;
    }
    try {
        return crypto.timingSafeEqual(
            Buffer.from(provided, 'utf8'),
            Buffer.from(INTERNAL_API_SECRET, 'utf8')
        );
    } catch (_) {
        return false;
    }
}

/**
 * 내부 서비스 전용 Express 미들웨어
 */
function requireInternalSecret(req, res, next) {
    if (!verifyInternalSecret(req)) {
        return res.status(401).json({
            success: false,
            message: '내부 서비스 인증이 필요합니다.'
        });
    }
    return next();
}

module.exports = {
    verifyInternalSecret,
    requireInternalSecret
};
