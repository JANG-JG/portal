/**
 * ==============================================================================
 * 텔레그램 만능 인박스 루트별 ON/OFF 설정 서비스 (telegramInboxConfig.service.js)
 * ------------------------------------------------------------------------------
 * - 처방전·약봉투 / 혈압계 / 가족 사진첩 / Bare URL 스마트 라우터 개별 ON/OFF
 * - studyDb.service.js의 system_configs 테이블을 재사용하여 영구 보관
 * ==============================================================================
 */

const { getSystemConfig, setSystemConfig } = require('../study/studyDb.service');

const INBOX_CONFIG_KEYS = {
    prescription: { dbKey: 'tg_inbox_photo_prescription', prop: 'telegramInboxPrescriptionEnabled', label: '처방전·약봉투 → 약 챙겨먹기' },
    bp_monitor: { dbKey: 'tg_inbox_photo_bp', prop: 'telegramInboxBpEnabled', label: '혈압계 액정 → 혈압 기록' },
    family_photo: { dbKey: 'tg_inbox_photo_album', prop: 'telegramInboxAlbumEnabled', label: '일상 사진 → 가족 사진첩' },
    url_router: { dbKey: 'tg_inbox_url_router', prop: 'telegramInboxUrlRouterEnabled', label: '링크(URL) 스마트 라우터' }
};

async function getTelegramInboxConfig() {
    const out = {};
    for (const [routeKey, meta] of Object.entries(INBOX_CONFIG_KEYS)) {
        try {
            out[routeKey] = (await getSystemConfig(meta.dbKey, '1')) !== '0';
        } catch (_) {
            out[routeKey] = true;
        }
    }
    return out;
}

async function isInboxRouteEnabled(routeKey) {
    const meta = INBOX_CONFIG_KEYS[routeKey];
    if (!meta) return false;
    try {
        return (await getSystemConfig(meta.dbKey, '1')) !== '0';
    } catch (_) {
        return true;
    }
}

async function saveTelegramInboxConfig(patch = {}) {
    const nextProps = {};
    for (const [routeKey, meta] of Object.entries(INBOX_CONFIG_KEYS)) {
        const current = await isInboxRouteEnabled(routeKey);
        let nextVal = current;
        if (typeof patch[meta.prop] === 'boolean') nextVal = patch[meta.prop];
        else if (typeof patch[routeKey] === 'boolean') nextVal = patch[routeKey];
        await setSystemConfig(meta.dbKey, nextVal ? '1' : '0');
        nextProps[meta.prop] = nextVal;
    }
    return nextProps;
}

module.exports = {
    INBOX_CONFIG_KEYS,
    getTelegramInboxConfig,
    isInboxRouteEnabled,
    saveTelegramInboxConfig
};
