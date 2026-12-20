const { INTERNAL_API_SECRET, SECONDARY_HOST, WIKI_HOST, WIKI_PORT, WIKI_BASE_URL } = require('../config/constants');

const ALLOWED_INTERNAL_HOSTS = new Set(
    [
        'localhost',
        '127.0.0.1',
        '192.168.50.111',
        SECONDARY_HOST,
        WIKI_HOST,
        process.env.LAN_IP
    ].filter(Boolean)
);

const ALLOWED_INTERNAL_PORTS = new Set(
    ['3000', '3001', '3002', '3003', '3004', '3005', '5050', '5060', String(WIKI_PORT)].filter(Boolean)
);

function getInternalServiceUrls() {
    return {
        blood: process.env.BLOOD_INTERNAL_URL || 'http://127.0.0.1:3000',
        asset: process.env.ASSET_INTERNAL_URL || 'http://127.0.0.1:3003',
        portal: process.env.PORTAL_INTERNAL_URL || 'http://127.0.0.1:3004',
        album: process.env.ALBUM_INTERNAL_URL || 'http://127.0.0.1:3005',
        news: process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050',
        wiki: process.env.WIKI_INTERNAL_URL || WIKI_BASE_URL || 'http://192.168.50.75:5060'
    };
}

/**
 * SSRF 방지: 사전 허용된 내부 호스트/포트/프로토콜만 통과
 */
function isAllowedInternalTarget(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
        const u = new URL(rawUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (!ALLOWED_INTERNAL_HOSTS.has(u.hostname)) return false;
        const port = u.port || (u.protocol === 'https:' ? '443' : '80');
        return ALLOWED_INTERNAL_PORTS.has(port);
    } catch (_) {
        return false;
    }
}

/**
 * 내부 HTTP API 공통 JSON 요청 클라이언트
 * - x-internal-secret 헤더 자동 첨부
 * - SSRF 화이트리스트 검증 및 AbortController 타임아웃 적용
 * - 에러 반환 시 시크릿/스택 미노출
 */
async function requestInternalJson({
    baseUrl,
    path = '/',
    method = 'GET',
    body = null,
    timeoutMs = 5000,
    headers = {}
} = {}) {
    if (!baseUrl || typeof baseUrl !== 'string') {
        return { ok: false, status: 0, data: null, error: '허용되지 않은 내부 대상 주소입니다.' };
    }

    const cleanBase = baseUrl.replace(/\/+$/, '');
    const cleanPath = String(path || '/').startsWith('/') ? String(path || '/') : `/${path}`;
    const fullUrl = `${cleanBase}${cleanPath}`;

    if (!isAllowedInternalTarget(fullUrl)) {
        return { ok: false, status: 0, data: null, error: '허용되지 않은 내부 대상 주소입니다.' };
    }

    const safeTimeout = Math.max(500, Math.min(30000, Number(timeoutMs) || 5000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), safeTimeout);

    const upperMethod = String(method || 'GET').toUpperCase();
    const reqHeaders = {
        Accept: 'application/json',
        ...headers,
        'x-internal-secret': INTERNAL_API_SECRET
    };

    const fetchOpts = {
        method: upperMethod,
        headers: reqHeaders,
        signal: controller.signal
    };

    if (body !== null && body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
        reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
        fetchOpts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    try {
        const res = await fetch(fullUrl, fetchOpts);
        const text = await res.text();
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            } catch (_) {
                data = null;
            }
        }
        return {
            ok: res.ok,
            status: res.status,
            data,
            error: res.ok ? null : `내부 서비스 응답 오류 (HTTP ${res.status})`
        };
    } catch (err) {
        const isTimeout = err && err.name === 'AbortError';
        return {
            ok: false,
            status: 0,
            data: null,
            error: isTimeout ? '내부 서비스 응답 시간이 초과되었습니다.' : '내부 서비스 연결에 실패했습니다.'
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    getInternalServiceUrls,
    isAllowedInternalTarget,
    requestInternalJson
};
