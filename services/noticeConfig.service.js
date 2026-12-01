/**
 * JG Portal 가족 한 줄 공지 / 점검 안내 배너 설정 서비스
 * 원격 런타임 상태를 보존하기 위해 portal/data/portal-notice.json (.gitignore)에 저장
 */
const fs = require('fs');
const path = require('path');

const NOTICE_FILE = path.join(__dirname, '..', 'data', 'portal-notice.json');
const ALLOWED_TYPES = new Set(['info', 'warning', 'celebration']);

const DEFAULT_NOTICE = {
    enabled: false,
    type: 'info',
    message: '',
    linkUrl: '',
    linkText: '',
    expiresAt: '',
    updatedAt: null,
    updatedBy: ''
};

function sanitizeNoticeText(val, maxLen) {
    if (typeof val !== 'string') return '';
    return val.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function validateLinkUrl(raw) {
    const cleaned = sanitizeNoticeText(raw, 240);
    if (!cleaned) return { ok: true, value: '' };
    if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
        return { ok: true, value: cleaned };
    }
    try {
        const parsed = new URL(cleaned);
        if (parsed.protocol === 'https:') {
            return { ok: true, value: parsed.toString() };
        }
    } catch (e) {}
    return { ok: false, error: '링크 주소는 내부 경로(/...) 또는 https:// 주소만 허용됩니다.' };
}

function validateExpiresAt(raw) {
    const cleaned = sanitizeNoticeText(raw, 32);
    if (!cleaned) return { ok: true, value: '' };
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(cleaned)) {
        return { ok: false, error: '만료 일시 형식이 올바르지 않습니다.' };
    }
    const ts = Date.parse(`${cleaned}+09:00`);
    if (Number.isNaN(ts)) {
        return { ok: false, error: '유효한 만료 일시가 아닙니다.' };
    }
    return { ok: true, value: cleaned };
}

function loadNoticeConfig() {
    try {
        if (fs.existsSync(NOTICE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(NOTICE_FILE, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                return {
                    ...DEFAULT_NOTICE,
                    enabled: Boolean(parsed.enabled),
                    type: ALLOWED_TYPES.has(parsed.type) ? parsed.type : 'info',
                    message: sanitizeNoticeText(parsed.message || '', 160),
                    linkUrl: typeof parsed.linkUrl === 'string' ? parsed.linkUrl.slice(0, 240) : '',
                    linkText: sanitizeNoticeText(parsed.linkText || '', 24),
                    expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt.slice(0, 32) : '',
                    updatedAt: parsed.updatedAt || null,
                    updatedBy: sanitizeNoticeText(parsed.updatedBy || '', 40)
                };
            }
        }
    } catch (e) {}
    return { ...DEFAULT_NOTICE };
}

function isNoticeActiveNow(cfg) {
    if (!cfg || !cfg.enabled || !cfg.message) return false;
    if (cfg.expiresAt) {
        const expTs = Date.parse(`${cfg.expiresAt}+09:00`);
        if (!Number.isNaN(expTs) && Date.now() > expTs) {
            return false;
        }
    }
    return true;
}

function getActiveNotice() {
    const cfg = loadNoticeConfig();
    if (!isNoticeActiveNow(cfg)) return null;
    return {
        type: cfg.type,
        message: cfg.message,
        linkUrl: cfg.linkUrl,
        linkText: cfg.linkText,
        expiresAt: cfg.expiresAt,
        updatedAt: cfg.updatedAt
    };
}

function saveNoticeConfig(payload, updatedBy = 'admin') {
    const enabled = Boolean(payload && payload.enabled);
    const type = payload && ALLOWED_TYPES.has(payload.type) ? payload.type : 'info';
    const message = sanitizeNoticeText(payload ? payload.message : '', 160);
    const linkText = sanitizeNoticeText(payload ? payload.linkText : '', 24);

    if (enabled && !message) {
        return { ok: false, error: '공지 배너를 켜려면 안내 문구를 입력해 주세요.' };
    }

    const linkCheck = validateLinkUrl(payload ? payload.linkUrl : '');
    if (!linkCheck.ok) return { ok: false, error: linkCheck.error };

    const expCheck = validateExpiresAt(payload ? payload.expiresAt : '');
    if (!expCheck.ok) return { ok: false, error: expCheck.error };

    const next = {
        enabled,
        type,
        message,
        linkUrl: linkCheck.value,
        linkText,
        expiresAt: expCheck.value,
        updatedAt: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }),
        updatedBy: sanitizeNoticeText(updatedBy, 40) || 'admin'
    };

    try {
        fs.mkdirSync(path.dirname(NOTICE_FILE), { recursive: true });
        fs.writeFileSync(NOTICE_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
        return { ok: true, notice: next, isActiveNow: isNoticeActiveNow(next) };
    } catch (e) {
        console.error('[NoticeConfig] 저장 실패:', e.message);
        return { ok: false, error: '공지 설정 파일 저장에 실패했습니다.' };
    }
}

module.exports = {
    loadNoticeConfig,
    saveNoticeConfig,
    getActiveNotice,
    isNoticeActiveNow
};
