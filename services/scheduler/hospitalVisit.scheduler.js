const nodemailer = require('nodemailer');

// 이메일 발송기 (Gmail SMTP)
const mailTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

// 일자별 자동 보정 캐시 (매일 자정 이후 1회씩 연결된 최신 진료 일정 자동 보정)
const lastDailySyncByUser = new Map();

function addDaysToDateStr(dateStr, deltaDays) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim().slice(0, 10));
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    d.setUTCDate(d.getUTCDate() + (parseInt(deltaDays, 10) || 0));
    return d.toISOString().slice(0, 10);
}

// 병원 진료 예약 오픈일 계산 (prev_friday_11: 전주 금요일 11시 / days_before_9: 예상 진료일 오전 9시 / none: 없음)
function calculateReservationOpenDate(nextVisitDateStr, rule = 'prev_friday_11') {
    const cleanDate = String(nextVisitDateStr || '').trim().slice(0, 10);
    if (!cleanDate || rule === 'none') return null;

    if (rule === 'days_before_9') {
        return `${cleanDate} 09:00:00`;
    }

    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleanDate);
    if (!m) return null;
    const nextVisit = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const dayOfWeek = nextVisit.getUTCDay();
    const sunday = new Date(nextVisit);
    sunday.setUTCDate(nextVisit.getUTCDate() - dayOfWeek);

    const openFriday = new Date(sunday);
    openFriday.setUTCDate(sunday.getUTCDate() - 2);

    const year = openFriday.getUTCFullYear();
    const month = String(openFriday.getUTCMonth() + 1).padStart(2, '0');
    const day = String(openFriday.getUTCDate()).padStart(2, '0');

    return `${year}-${month}-${day} 11:00:00`;
}

function calcRemainingDaysFromMed(remainCount, weekdayTimesRaw) {
    if (remainCount === null || remainCount === undefined) return null;
    let dailyDoses = 1;
    try {
        const times = Array.isArray(weekdayTimesRaw) ? weekdayTimesRaw : JSON.parse(weekdayTimesRaw || '[]');
        if (Array.isArray(times) && times.length > 0) dailyDoses = times.length;
    } catch (_) {}
    return Math.floor(Math.max(0, Number(remainCount) || 0) / dailyDoses);
}

function dispatchSingleHospitalAlert(db, userId, row, remainingDays, predictedVisitStr, rule, sendBroadcastPush) {
    // 중복 발송 방지를 위해 먼저 알림 완료 처리
    db.run(`UPDATE hospital_visits SET notified = 1 WHERE id = ?`, [row.id]);

    const hospitalNameDisplay = row.hospital_name ? `[${row.hospital_name}] ` : '';
    const medInfoText = row.linked_med_name ? ` (${row.linked_med_name})` : '';
    const targetEmail = row.notification_email || process.env.EMAIL_USER;
    const timeLabel = rule === 'days_before_9' ? '오전 9시 진료 예약 안내' : '오전 11시 예약 오픈 시간';

    // 1. Gmail SMTP 이메일 발송
    if (process.env.EMAIL_USER && process.env.EMAIL_PASS && targetEmail) {
        const mailOptions = {
            from: process.env.EMAIL_USER,
            to: targetEmail,
            subject: `[알림] 🏥 ${hospitalNameDisplay}진료 예약 안내`,
            html: `
                <h3>🏥 병원 진료 예약 안내</h3>
                <p>현재 약 잔여량 기준, <strong>${timeLabel}</strong>이 되었습니다.</p>
                <ul>
                    <li><strong>진료 병원:</strong> ${row.hospital_name || '미지정'} ${row.department ? '(' + row.department + ')' : ''}</li>
                    ${row.linked_med_name ? `<li><strong>연결된 약:</strong> ${row.linked_med_name}</li>` : ''}
                    <li><strong>최근 진료일:</strong> ${row.visit_date}</li>
                    <li><strong>현재 남은 약:</strong> ${remainingDays}일분</li>
                    <li><strong>예측 방문일:</strong> ${predictedVisitStr}</li>
                    <li><strong>메모:</strong> ${row.memo || '없음'}</li>
                </ul>
                <p><a href="https://blood.j-jg.cc/dashboard.html#hospital" target="_blank" style="display:inline-block; padding:10px 18px; background:#4f46e5; color:#ffffff; text-decoration:none; border-radius:6px; font-weight:bold;">🏥 병원 진료 일정 관리 바로가기</a></p>
            `
        };
        mailTransporter.sendMail(mailOptions, (error) => {
            if (error) console.error('[HospitalScheduler] 예약 알림 메일 발송 실패:', error.message);
            else console.log(`[HospitalScheduler] ✉️ 예약 알림 메일 발송 완료: ${targetEmail}`);
        });
    }

    // 2. 통합 웹 푸시 발송
    sendBroadcastPush({
        title: `🏥 ${hospitalNameDisplay}진료 예약 알림`,
        body: `${timeLabel}입니다!${medInfoText} 남은 약 ${remainingDays}일분 (예상 진료일: ${predictedVisitStr})`,
        url: 'https://blood.j-jg.cc/dashboard.html#hospital',
        type: 'hospital',
        tag: `jg-hospital-${row.id}`,
        userId
    });
}

// 연결된 약 기준 최신 진료 일정 일일 자동 보정 + 알림 발송
function checkLinkedHospitalVisits(db, userId, currentTargetDateTime, sendBroadcastPush, onComplete) {
    const todayKst = String(currentTargetDateTime || '').slice(0, 10);
    const needDailySync = lastDailySyncByUser.get(userId) !== todayKst;

    const query = `
        SELECT hv.*,
               m.med_name AS linked_med_name,
               m.remain_count AS linked_med_remain_count,
               m.weekday_times AS linked_med_weekday_times
        FROM hospital_visits hv
        INNER JOIN health_medications m ON m.id = hv.linked_medication_id
        WHERE hv.user_id = ?
          AND hv.linked_medication_id IS NOT NULL
        ORDER BY hv.visit_date DESC, hv.id DESC
    `;

    db.all(query, [userId], (err, rows) => {
        if (err || !rows || rows.length === 0) {
            if (onComplete) onComplete(false);
            return;
        }

        // 약(linked_medication_id)별 가장 최근 진료 1건만 대상
        const seenMeds = new Set();
        const latestRows = [];
        for (const r of rows) {
            if (!seenMeds.has(r.linked_medication_id)) {
                seenMeds.add(r.linked_medication_id);
                latestRows.push(r);
            }
        }

        let hasLinkedRegularBp = false;
        if (needDailySync) lastDailySyncByUser.set(userId, todayKst);

        latestRows.forEach((row) => {
            if (!row.visit_type || row.visit_type === 'regular_bp') hasLinkedRegularBp = true;
            const remDays = calcRemainingDaysFromMed(row.linked_med_remain_count, row.linked_med_weekday_times);
            if (remDays === null) return;

            const alertDays = Number.isFinite(Number(row.alert_days_before)) ? Math.max(0, parseInt(row.alert_days_before, 10)) : 3;
            const rule = ['prev_friday_11', 'days_before_9', 'none'].includes(row.reservation_rule)
                ? row.reservation_rule
                : (row.visit_type === 'general' ? 'days_before_9' : 'prev_friday_11');

            const predictedVisitStr = addDaysToDateStr(todayKst, Math.max(0, remDays - alertDays));
            const dynamicOpenDate = calculateReservationOpenDate(predictedVisitStr, rule);

            // 날짜가 바뀌었거나 DB 값과 다르면 자동 보정 (약 미복용 시 일정 자동 순연)
            let effectiveNotified = row.notified;
            if (needDailySync || row.next_visit_date !== predictedVisitStr || row.reservation_open_date !== dynamicOpenDate) {
                if (row.send_notification !== 0 && dynamicOpenDate && dynamicOpenDate > currentTargetDateTime) {
                    effectiveNotified = 0;
                }
                db.run(
                    `UPDATE hospital_visits SET next_visit_date = ?, reservation_open_date = ?, notified = ? WHERE id = ?`,
                    [predictedVisitStr, dynamicOpenDate, effectiveNotified, row.id]
                );
            }

            if (row.send_notification !== 0 && effectiveNotified === 0 && dynamicOpenDate && dynamicOpenDate <= currentTargetDateTime) {
                dispatchSingleHospitalAlert(db, userId, row, remDays, predictedVisitStr, rule, sendBroadcastPush);
            }
        });

        if (onComplete) onComplete(hasLinkedRegularBp);
    });
}

// 병원 진료 예약 오픈 알림 조건 검사 및 발송
function checkAndDispatchHospitalVisit(db, userId, currentTargetDateTime, sendBroadcastPush) {
    // 1) 약과 1:1 연결된 모든 최신 진료 일정 우선 검사 및 일일 자동 보정
    checkLinkedHospitalVisits(db, userId, currentTargetDateTime, sendBroadcastPush, (hasLinkedRegularBp) => {
        if (hasLinkedRegularBp) return;

        // 2) 미연결 정기 혈압 진료 기존 폴백 로직 유지
        const summaryQuery = `
            SELECT MIN(visit_date) as first_visit, SUM(prescription_days) as total_prescribed
            FROM hospital_visits
            WHERE user_id = ? AND (visit_type IS NULL OR visit_type = 'regular_bp')
        `;

        db.get(summaryQuery, [userId], (sumErr, visitSummary) => {
            if (sumErr || !visitSummary || !visitSummary.first_visit) return;

            const medQuery = `
                SELECT COUNT(*) as total_taken FROM (
                    SELECT substr(measured_at, 1, 10) as d
                    FROM records
                    WHERE substr(measured_at, 1, 10) >= ?
                      AND medication_time IS NOT NULL
                      AND length(medication_time) > 5
                    UNION
                    SELECT log_date as d
                    FROM health_medication_logs
                    WHERE log_date >= ?
                      AND status = 'taken'
                      AND (user_id = 'admin' OR user_id = ?)
                )
            `;

            db.get(medQuery, [visitSummary.first_visit, visitSummary.first_visit, userId], (medErr, medResult) => {
                const totalTaken = medResult ? medResult.total_taken : 0;
                const totalPrescribed = visitSummary.total_prescribed || 0;
                const remainingPills = Math.max(0, totalPrescribed - totalTaken);

                const todayKst = String(currentTargetDateTime || '').slice(0, 10);
                const predictedVisitStr = addDaysToDateStr(todayKst, Math.max(0, remainingPills - 3));
                const dynamicOpenDate = calculateReservationOpenDate(predictedVisitStr, 'prev_friday_11');

                if (dynamicOpenDate && dynamicOpenDate <= currentTargetDateTime) {
                    db.get(
                        `SELECT * FROM hospital_visits WHERE user_id = ? AND (visit_type IS NULL OR visit_type = 'regular_bp') AND linked_medication_id IS NULL AND send_notification = 1 AND notified = 0 ORDER BY visit_date DESC LIMIT 1`,
                        [userId],
                        (rowErr, row) => {
                            if (!row) return;
                            dispatchSingleHospitalAlert(db, userId, row, remainingPills, predictedVisitStr, 'prev_friday_11', sendBroadcastPush);
                        }
                    );
                }
            });
        });
    });
}

module.exports = {
    calculateReservationOpenDate,
    checkAndDispatchHospitalVisit
};
