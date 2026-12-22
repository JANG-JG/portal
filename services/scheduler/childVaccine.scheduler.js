/**
 * 💉 아이 국가예방접종(NIP) & 영유아 건강검진 D-7 / D-1 알림 스케줄러
 * - 매일 오전 09:00 KST 1회 실행
 * - 알림 허브(health.child_vaccine_due)를 통해 관리자·가족에게 푸시/텔레그램 발송
 * - Admin tab-notify의 세부 알림 이벤트 규칙 제어 ON/OFF와 자동 연동
 */

const { publishNotificationEvent } = require('../push.service');
const { loadAllChildrenGrowthAndSchedule } = require('../childHealthSchedule.util');

const TARGET_DISPATCH_TIME = '09:00';
const ALERT_DAYS = new Set([7, 1]);

async function checkAndDispatchChildVaccines(healthDb, kstDateStr, kstTimeStr, sentHistoryCache, forceRun = false) {
    if (!forceRun && kstTimeStr !== TARGET_DISPATCH_TIME) return 0;

    const runKey = `child_vax_run_${kstDateStr}`;
    if (!forceRun && sentHistoryCache && sentHistoryCache.has(runKey)) return 0;
    if (sentHistoryCache) sentHistoryCache.add(runKey);

    let dispatched = 0;
    try {
        const children = await loadAllChildrenGrowthAndSchedule(healthDb, kstDateStr);
        for (const child of children) {
            if (!child.birthDate || !Array.isArray(child.schedule)) continue;

            for (const item of child.schedule) {
                if (item.status !== 'pending') continue;
                if (!ALERT_DAYS.has(item.days_until)) continue;

                const isCheckup = item.type === 'checkup';
                const dBadge = item.days_until === 1 ? 'D-1' : 'D-7';
                const icon = isCheckup ? '🩺' : '💉';
                const title = `${icon} [${child.childLabel}] ${item.title} ${dBadge}`;
                const body = item.days_until === 1
                    ? `내일(${item.target_date})부터 권장 기간(${item.age_label})이 시작됩니다. 소아과 예약 여부를 확인해 주세요.`
                    : `7일 뒤(${item.target_date})부터 권장 기간(${item.age_label})이 시작됩니다. 미리 일정을 챙겨 보세요.`;

                const res = await publishNotificationEvent({
                    service_key: 'health',
                    event_type: 'health.child_vaccine_due',
                    recipient_id: 'role:all',
                    severity: item.days_until === 1 ? 'high' : 'normal',
                    title,
                    body,
                    action_url: 'https://j-jg.cc/go/blood?path=/dashboard.html%23growth',
                    dedup_key: `child_vax:${child.childLabel}:${item.code}:D${item.days_until}:${item.target_date}`
                });
                if (res && res.success && !res.skipped && !res.deduped) {
                    dispatched += 1;
                }
            }
        }

        // [규칙 11.3] 실제 발송 건이 있을 때만 선별 로깅
        if (dispatched > 0) {
            console.log(`💉 [아이 접종·검진 알림] ${kstDateStr} D-7/D-1 알림 ${dispatched}건 발송 완료`);
        }
    } catch (err) {
        console.error('⚠️ [아이 접종·검진 알림 오류]:', err && err.message ? err.message : err);
    }
    return dispatched;
}

module.exports = {
    checkAndDispatchChildVaccines
};
