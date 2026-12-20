const { db } = require('../../db');
const { loadAllChildrenGrowthAndSchedule, getTodayKstStr } = require('../../childHealthSchedule.util');

const HOSPITAL_ACTION_URL = 'https://blood.j-jg.cc/dashboard.html#hospital';
const GROWTH_ACTION_URL = 'https://blood.j-jg.cc/dashboard.html#growth';
const HEALTH_ACTION_URL = 'https://blood.j-jg.cc/dashboard.html';

async function fetchChildVaccineCalendarEvents() {
    const todayStr = getTodayKstStr();
    const children = await loadAllChildrenGrowthAndSchedule(db, todayStr).catch(() => []);
    const events = [];

    for (const child of children) {
        if (!child.birthDate || !Array.isArray(child.schedule)) continue;
        for (const item of child.schedule) {
            const isCheckup = item.type === 'checkup';
            const icon = isCheckup ? '🩺' : '💉';
            if (item.status === 'done' && item.completed_date) {
                const daysSinceDone = Math.round((Date.parse(`${todayStr}T12:00:00+09:00`) - Date.parse(`${item.completed_date}T12:00:00+09:00`)) / 86400000);
                if (daysSinceDone >= -7 && daysSinceDone <= 90) {
                    events.push({
                        id: `child-vax-done-${child.childLabel}-${item.code}`,
                        title: `${icon} [${child.childLabel}] ${item.title} 완료`,
                        date: item.completed_date,
                        type: isCheckup ? 'child-checkup-done' : 'child-vax-done',
                        source: 'hospital',
                        color: '#64748b',
                        actionUrl: GROWTH_ACTION_URL,
                        actionLabel: '성장·접종 →',
                        memo: `${item.age_label} 완료${item.clinic_name ? ` (${item.clinic_name})` : ''}`
                    });
                }
            } else if (item.status === 'pending' && item.days_until !== null && item.days_until >= -30 && item.days_until <= 180) {
                events.push({
                    id: `child-vax-${child.childLabel}-${item.code}`,
                    title: `${icon} [${child.childLabel}] ${item.title}`,
                    date: item.target_date,
                    type: isCheckup ? 'child-checkup' : 'child-vax',
                    source: 'hospital',
                    color: isCheckup ? '#0284c7' : '#059669',
                    actionUrl: GROWTH_ACTION_URL,
                    actionLabel: '성장·접종 →',
                    memo: `권장 기간: ${item.age_label} (${item.due_start_date} ~ ${item.due_end_date})`
                });
            }
        }
    }
    return events;
}

/**
 * 병원 진료 예약일, 방문일, 다음 예정일, 처방약 소진일 + 아이 예방접종·영유아 검진 (health.db)
 * - 비관리자는 본인/가족 공유 진료 + 아이 예방접종·영유아 검진만 조회 (관리자 비공개 혈압 진료 원천 비노출)
 */
async function fetchHospitalEvents({ userId, isAdmin }) {
    const childVaxEvents = await fetchChildVaccineCalendarEvents().catch(() => []);
    return new Promise((resolve) => {
        const hospQuery = isAdmin
            ? `SELECT hv.id, hv.visit_date, hv.prescription_days, hv.next_visit_date, hv.reservation_open_date, hv.hospital_name, hv.department, hv.memo,
                      hv.linked_medication_id, m.med_name AS linked_med_name, m.remain_count AS linked_med_remain_count, m.weekday_times AS linked_med_weekday_times
               FROM hospital_visits hv
               LEFT JOIN health_medications m ON m.id = hv.linked_medication_id
               ORDER BY hv.visit_date DESC, hv.id DESC`
            : `SELECT hv.id, hv.visit_date, hv.prescription_days, hv.next_visit_date, hv.reservation_open_date, hv.hospital_name, hv.department, hv.memo,
                      hv.linked_medication_id, m.med_name AS linked_med_name, m.remain_count AS linked_med_remain_count, m.weekday_times AS linked_med_weekday_times
               FROM hospital_visits hv
               LEFT JOIN health_medications m ON m.id = hv.linked_medication_id
               WHERE hv.user_id = ? OR hv.share_with_family = 1
               ORDER BY hv.visit_date DESC, hv.id DESC`;
        const hospParams = isAdmin ? [] : [userId];

        db.all(hospQuery, hospParams, (err, rows) => {
            const events = [];
            if (!err && rows) {
                const latestVisitIdByMed = new Map();
                rows.forEach(h => {
                    if (h.linked_medication_id && !latestVisitIdByMed.has(h.linked_medication_id)) {
                        latestVisitIdByMed.set(h.linked_medication_id, h.id);
                    }
                });
                const todayKst = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 10);

                rows.forEach(h => {
                    const hospName = h.hospital_name || '병원';
                    const isLatestLinked = Boolean(h.linked_medication_id && latestVisitIdByMed.get(h.linked_medication_id) === h.id && h.linked_med_remain_count !== null && h.linked_med_remain_count !== undefined);
                    let linkedRemDays = null;
                    if (isLatestLinked) {
                        let daily = 1;
                        try {
                            const t = JSON.parse(h.linked_med_weekday_times || '[]');
                            if (Array.isArray(t) && t.length > 0) daily = t.length;
                        } catch (_) {}
                        linkedRemDays = Math.floor(Math.max(0, Number(h.linked_med_remain_count) || 0) / daily);
                    }

                    if (h.next_visit_date) {
                        const nextDate = String(h.next_visit_date).trim().slice(0, 10);
                        events.push({
                            id: `hosp-next-${h.id}`,
                            title: `🏥 ${hospName} 진료 예정`,
                            date: nextDate,
                            type: 'hospital-next',
                            source: 'hospital',
                            color: '#059669',
                            actionUrl: HOSPITAL_ACTION_URL,
                            actionLabel: '병원·진료 →',
                            memo: isLatestLinked
                                ? `${h.department || '외래'} · ${h.linked_med_name || '연결 약'} 남은 ${linkedRemDays}일분 기준 자동 반영`
                                : `${h.department || '외래'} 진료 예정일`
                        });
                    }
                    if (h.reservation_open_date) {
                        const resDate = String(h.reservation_open_date).trim().slice(0, 10);
                        const resTime = String(h.reservation_open_date).trim().slice(11, 16);
                        events.push({
                            id: `hosp-res-${h.id}`,
                            title: `🔔 ${hospName} 예약 알림${resTime ? ` (${resTime})` : ''}`,
                            date: resDate,
                            type: 'hospital-res',
                            source: 'hospital',
                            color: '#d97706',
                            actionUrl: HOSPITAL_ACTION_URL,
                            actionLabel: '병원·진료 →',
                            memo: isLatestLinked
                                ? `${h.linked_med_name || '연결 약'} 잔여량 기준 예약 알림일`
                                : '진료 예약 오픈 당일 빠른 신청 필요'
                        });
                    }
                    if (isLatestLinked) {
                        try {
                            const [yy, mm, dd] = todayKst.split('-').map(Number);
                            const dep = new Date(Date.UTC(yy, mm - 1, dd));
                            dep.setUTCDate(dep.getUTCDate() + linkedRemDays);
                            const expiryDateStr = dep.toISOString().slice(0, 10);
                            events.push({
                                id: `hosp-rx-${h.id}`,
                                title: `💊 ${h.linked_med_name || '처방약'} 소진 예정`,
                                date: expiryDateStr,
                                type: 'hospital-rx',
                                source: 'hospital',
                                color: '#0284c7',
                                actionUrl: HOSPITAL_ACTION_URL,
                                actionLabel: '병원·진료 →',
                                memo: `${hospName} 연결 약 현재 잔여량 기준 (${linkedRemDays}일분 남음)`
                            });
                        } catch (e) {}
                    } else if (h.visit_date && h.prescription_days > 0) {
                        try {
                            const vDate = new Date(h.visit_date);
                            vDate.setDate(vDate.getDate() + parseInt(h.prescription_days, 10));
                            const expiryDateStr = vDate.toISOString().slice(0, 10);
                            events.push({
                                id: `hosp-rx-${h.id}`,
                                title: `💊 ${h.prescription_days}일분 처방약 소진 예정`,
                                date: expiryDateStr,
                                type: 'hospital-rx',
                                source: 'hospital',
                                color: '#0284c7',
                                actionUrl: HOSPITAL_ACTION_URL,
                                actionLabel: '병원·진료 →',
                                memo: `${hospName} 처방약 복용 완료일 (${h.prescription_days}일분)`
                            });
                        } catch (e) {}
                    }
                    if (h.visit_date) {
                        const vDateStr = String(h.visit_date).trim().slice(0, 10);
                        events.push({
                            id: `hosp-visit-${h.id}`,
                            title: `🏥 ${hospName} 진료 완료`,
                            date: vDateStr,
                            type: 'hospital',
                            source: 'hospital',
                            color: '#64748b',
                            actionUrl: HOSPITAL_ACTION_URL,
                            actionLabel: '병원·진료 →',
                            memo: `${h.department || '외래'} 진료 완료 (${h.prescription_days || 0}일분 처방)`
                        });
                    }
                });
            }
            resolve([...events, ...childVaxEvents]);
        });
    });
}

/**
 * 최근 혈압 측정 & 복약 기록 (health.db records)
 * - 관리자 전용 (비관리자 원천 비노출)
 */
function fetchHealthRecordEvents({ userId, isAdmin }) {
    return new Promise((resolve) => {
        if (!isAdmin) return resolve([]);
        const bloodQuery = isAdmin
            ? "SELECT id, measured_at, systolic, diastolic, pulse, medication_time FROM records ORDER BY measured_at DESC LIMIT 150"
            : "SELECT id, measured_at, systolic, diastolic, pulse, medication_time FROM records WHERE user_id = ? ORDER BY measured_at DESC LIMIT 150";
        const bloodParams = isAdmin ? [] : [userId];

        db.all(bloodQuery, bloodParams, (err, rows) => {
            if (err) {
                console.error('[Calendar Blood Fetch Error]:', err.message);
                return resolve([]);
            }
            const events = [];
            if (rows) {
                const bpByDate = new Map();
                const medByDate = new Map();

                rows.forEach(r => {
                    const dateStr = (r.measured_at || r.medication_time || '').slice(0, 10);
                    if (!dateStr || dateStr.length < 10) return;

                    if (r.systolic && r.diastolic && !bpByDate.has(dateStr)) {
                        bpByDate.set(dateStr, r);
                    }
                    if (r.medication_time && !medByDate.has(dateStr)) {
                        medByDate.set(dateStr, r);
                    }
                });

                bpByDate.forEach((r, dateStr) => {
                    const timeStr = r.measured_at && r.measured_at.length >= 16 ? r.measured_at.slice(11, 16) : '';
                    events.push({
                        id: `blood-bp-${r.id}`,
                        title: `❤️ ${r.systolic}/${r.diastolic}`,
                        date: dateStr,
                        time: timeStr,
                        type: 'health-bp',
                        source: 'health',
                        color: '#e11d48',
                        actionUrl: HEALTH_ACTION_URL,
                        actionLabel: '건강관리 →',
                        memo: `혈압: ${r.systolic}/${r.diastolic} mmHg (맥박 ${r.pulse || '-'} bpm)`
                    });
                });

                medByDate.forEach((r, dateStr) => {
                    const timeStr = r.medication_time && r.medication_time.length >= 16 ? r.medication_time.slice(11, 16) : '';
                    events.push({
                        id: `blood-med-${r.id}`,
                        title: timeStr ? `💊 복약 (${timeStr})` : '💊 혈압약 복용',
                        date: dateStr,
                        time: timeStr,
                        type: 'health-med',
                        source: 'health',
                        color: '#0284c7',
                        actionUrl: HEALTH_ACTION_URL,
                        actionLabel: '건강관리 →',
                        memo: `혈압약 복용 완료 (${timeStr || '시간 미기록'})`
                    });
                });
            }
            resolve([...events, ...childVaxEvents]);
        });
    });
}

module.exports = {
    fetchHospitalEvents,
    fetchHealthRecordEvents
};
