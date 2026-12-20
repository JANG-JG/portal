const { fetchPersonalEvents } = require('./providers/personal.provider');
const { fetchHospitalEvents, fetchHealthRecordEvents } = require('./providers/blood.provider');
const { fetchHolidayEvents } = require('./providers/holiday.provider');
const { fetchOutingEvents } = require('./providers/outing.provider');
const { fetchWikiDdayEvents, fetchWikiTodoEvents } = require('./providers/wiki.provider');
const { fetchAssetEvents } = require('./providers/asset.provider');

const providers = [];

/**
 * 캘린더 이벤트 프로바이더 등록 (동일 key 재등록 시 교체)
 * - Phase 1(outing, wiki), Phase 2(asset)에서 본 함수로 손쉽게 확장
 */
function registerCalendarProvider(provider) {
    if (!provider || !provider.key || typeof provider.fetch !== 'function') {
        throw new Error('유효한 캘린더 프로바이더(key, fetch)가 필요합니다.');
    }
    const normalized = {
        key: String(provider.key),
        label: String(provider.label || provider.key),
        icon: String(provider.icon || '📌'),
        color: String(provider.color || '#64748b'),
        defaultOn: provider.defaultOn !== false,
        adminOnly: Boolean(provider.adminOnly),
        serviceFlag: provider.serviceFlag || null,
        fetch: provider.fetch
    };
    const idx = providers.findIndex(p => p.key === normalized.key);
    if (idx >= 0) {
        providers[idx] = normalized;
    } else {
        providers.push(normalized);
    }
}

// 기본 프로바이더 등록
registerCalendarProvider({
    key: 'personal',
    label: '일정',
    icon: '📅',
    color: '#4f46e5',
    defaultOn: true,
    adminOnly: false,
    fetch: fetchPersonalEvents
});

registerCalendarProvider({
    key: 'hospital',
    label: '병원·접종',
    icon: '🏥',
    color: '#059669',
    defaultOn: true,
    adminOnly: false,
    serviceFlag: 'blood',
    fetch: fetchHospitalEvents
});

registerCalendarProvider({
    key: 'holiday',
    label: '공휴일',
    icon: '🚩',
    color: '#dc2626',
    defaultOn: true,
    adminOnly: false,
    fetch: fetchHolidayEvents
});

registerCalendarProvider({
    key: 'health',
    label: '혈압·복약',
    icon: '❤️',
    color: '#e11d48',
    defaultOn: false,
    adminOnly: true,
    serviceFlag: 'blood',
    fetch: fetchHealthRecordEvents
});

registerCalendarProvider({
    key: 'outing',
    label: '나들이',
    icon: '🗺️',
    color: '#0ea5e9',
    defaultOn: true,
    adminOnly: false,
    fetch: fetchOutingEvents
});

registerCalendarProvider({
    key: 'wiki-dday',
    label: '위키 D-Day',
    icon: '⏳',
    color: '#d97706',
    defaultOn: true,
    adminOnly: false,
    fetch: fetchWikiDdayEvents
});

registerCalendarProvider({
    key: 'wiki-todo',
    label: '위키 할일',
    icon: '✅',
    color: '#7c3aed',
    defaultOn: false,
    adminOnly: false,
    fetch: fetchWikiTodoEvents
});

registerCalendarProvider({
    key: 'asset',
    label: '배당·실적',
    icon: '💰',
    color: '#0f766e',
    defaultOn: false,
    adminOnly: true,
    serviceFlag: 'asset',
    fetch: fetchAssetEvents
});

function getAllowedProviders({ isAdmin }) {
    return providers.filter(p => !p.adminOnly || Boolean(isAdmin));
}

function getAvailableLayers({ isAdmin }) {
    return getAllowedProviders({ isAdmin }).map(p => ({
        key: p.key,
        label: p.label,
        icon: p.icon,
        color: p.color,
        defaultOn: p.defaultOn,
        adminOnly: p.adminOnly
    }));
}

/**
 * 허용된 모든 프로바이더를 병렬 실행하여 통합 이벤트 및 레이어 메타 반환
 * - 일부 프로바이더가 실패해도 나머지 정상 데이터 반환
 */
async function collectCalendarEvents({ userId, isAdmin }) {
    const allowed = getAllowedProviders({ isAdmin });
    const layers = allowed.map(p => ({
        key: p.key,
        label: p.label,
        icon: p.icon,
        color: p.color,
        defaultOn: p.defaultOn,
        adminOnly: p.adminOnly
    }));

    const results = await Promise.allSettled(
        allowed.map(p => Promise.resolve().then(() => p.fetch({ userId, isAdmin: Boolean(isAdmin) })))
    );

    const events = [];
    results.forEach((res, idx) => {
        if (res.status === 'fulfilled' && Array.isArray(res.value)) {
            res.value.forEach(ev => {
                events.push(ev && ev.source ? ev : { ...ev, source: allowed[idx].key });
            });
        } else if (res.status === 'rejected') {
            console.error(`[Calendar Provider Error:${allowed[idx].key}]`, res.reason && res.reason.message ? res.reason.message : res.reason);
        }
    });

    return { events, layers };
}

module.exports = {
    registerCalendarProvider,
    getAvailableLayers,
    collectCalendarEvents
};
