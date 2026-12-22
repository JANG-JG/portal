/**
 * 자산 배당락·실적발표 D-1 알림 스케줄러 (assetCalendar.scheduler.js)
 * - 매일 오전 08:30 KST 1회 실행
 * - 내일 예정된 보유 종목 배당락일·실적발표일만 관리자 전용으로 발송
 */
const { publishNotificationEvent } = require('../push.service');
const { fetchAssetEventsForDate } = require('../calendar/providers/asset.provider');

function getTomorrowDateStr(kstDateStr) {
    const baseMs = Date.parse(`${kstDateStr}T12:00:00+09:00`);
    if (Number.isNaN(baseMs)) return '';
    const next = new Date(baseMs + 24 * 60 * 60 * 1000);
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(next);
}

async function checkAndDispatchAssetEvents(kstDateStr, kstTimeStr, sentHistoryCache, forceRun = false) {
    const TARGET_TIME = '08:30';
    if (!forceRun && kstTimeStr !== TARGET_TIME) return 0;

    const runKey = `asset_d1_run_${kstDateStr}`;
    if (!forceRun && sentHistoryCache && sentHistoryCache.has(runKey)) return 0;
    if (sentHistoryCache) sentHistoryCache.add(runKey);

    const tomorrowStr = getTomorrowDateStr(kstDateStr);
    if (!tomorrowStr) return 0;

    let dispatched = 0;
    try {
        const events = await fetchAssetEventsForDate(tomorrowStr);
        if (!events || events.length === 0) return 0;

        for (const ev of events) {
            const isEarnings = ev.kind === 'earnings';
            const estSuffix = (!isEarnings && ev.estimated) ? ' (예상)' : '';
            const title = isEarnings
                ? `📊 내일 실적발표: ${ev.displayName}`
                : `💰 내일 배당락일: ${ev.displayName}`;
            const body = isEarnings
                ? `${ev.displayName}(${ev.symbol})의 실적발표가 내일(${ev.date}) 예정되어 있습니다.`
                : `${ev.displayName}(${ev.symbol})의 배당락일이 내일(${ev.date})${estSuffix}입니다. 일정과 보유 수량을 미리 확인하세요.`;

            const res = await publishNotificationEvent({
                service_key: 'asset',
                event_type: 'asset.dividend_upcoming',
                recipient_id: 'role:admin',
                severity: 'normal',
                title,
                body,
                action_url: 'https://j-jg.cc/go/asset',
                dedup_key: `asset_d1:${ev.kind}:${ev.symbol}:${ev.date}`
            });
            if (res && res.success) dispatched += 1;
        }

        if (dispatched > 0) {
            console.log(`💰 [자산 D-1 알림] ${tomorrowStr} 일정 ${dispatched}건 알림 허브 발행 완료`);
        }
    } catch (err) {
        console.error('⚠️ [자산 D-1 알림 오류]:', err && err.message ? err.message : err);
    }
    return dispatched;
}

module.exports = {
    getTomorrowDateStr,
    checkAndDispatchAssetEvents
};
