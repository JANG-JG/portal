/**
 * 📊 JG 포털 요약 - DB·시세·뉴스 병렬 데이터 수집기 (portalSummaryFetchers.service.js)
 * - 혈압·복약·병원·메모·자산·추천뉴스·속보 쿼리를 독립 Promise 함수로 분리
 */

const { db, assetDb, newsDb, portalDb } = require('./db');
const { enrichAssetsWithQuotes } = require('./market.service');
const { decryptMemoText } = require('./crypto.service');
const { calculateReservationOpenDate, classifyBloodPressure } = require('./bloodClassifier.util');

// 1) 혈압 최근 측정치
function fetchBloodSummary(todayKst) {
    return new Promise((resolve) => {
        db.get('SELECT systolic, diastolic, pulse, measured_at FROM records WHERE systolic IS NOT NULL ORDER BY measured_at DESC LIMIT 1', (err, row) => {
            if (err || !row) return resolve(null);
            const sys = Number(row.systolic);
            const dia = Number(row.diastolic);
            const grade = classifyBloodPressure(sys, dia) || {
                key: 'normal', label: '정상 혈압 🟢', name: '정상 혈압',
                desc: '수축기 120 미만 그리고 이완기 80 미만', color: '#059669', badgeClass: 'bp-badge-normal'
            };
            const isToday = row.measured_at ? row.measured_at.startsWith(todayKst) : false;
            resolve({ systolic: sys, diastolic: dia, pulse: row.pulse, measured_at: row.measured_at, is_today_measured: isToday, grade });
        });
    });
}

// 2) 최근 투약 일시 및 오늘 복약 완료 여부 (records + health_medication_logs 통합)
function fetchMedicationSummary(todayKst) {
    return new Promise((resolve) => {
        const latestMedSql = `
            SELECT medication_time FROM (
                SELECT medication_time FROM records
                WHERE medication_time IS NOT NULL AND medication_time != ''
                UNION ALL
                SELECT strftime('%Y-%m-%dT%H:%M', l.taken_at) AS medication_time
                FROM health_medication_logs l
                LEFT JOIN health_medications m ON m.id = l.medication_id
                WHERE l.status = 'taken'
                  AND l.taken_at IS NOT NULL
                  AND m.is_bp_related = 1
                  AND (m.target_label IS NULL OR m.target_label = '' OR m.target_label = '본인')
            ) ORDER BY medication_time DESC LIMIT 1
        `;
        const todayMedSql = `
            SELECT 1 FROM (
                SELECT 1 FROM records WHERE substr(medication_time, 1, 10) = ?
                UNION ALL
                SELECT 1 FROM health_medication_logs l
                LEFT JOIN health_medications m ON m.id = l.medication_id
                WHERE l.log_date = ? AND l.status = 'taken'
                  AND m.is_bp_related = 1
                  AND (m.target_label IS NULL OR m.target_label = '' OR m.target_label = '본인')
            ) LIMIT 1
        `;
        db.get(latestMedSql, (err, row) => {
            db.get(todayMedSql, [todayKst, todayKst], (tErr, todayRow) => {
                const isTodayTaken = !!todayRow;
                resolve({
                    medication_time: row ? row.medication_time : null,
                    is_today_taken: isTodayTaken
                });
            });
        });
    });
}

// 3) 병원 진료 및 남은 약 수량
function fetchHospitalSummary(calcDDay) {
    return new Promise((resolve) => {
        const hospitalQuery = `
            SELECT 
                MIN(visit_date) as first_visit,
                MAX(visit_date) as last_visit,
                SUM(prescription_days) as total_prescribed
            FROM hospital_visits
        `;
        db.get(hospitalQuery, [], (hErr, visitSummary) => {
            if (hErr || !visitSummary || !visitSummary.first_visit) {
                return resolve(null);
            }

            db.get('SELECT * FROM hospital_visits ORDER BY visit_date DESC LIMIT 1', [], (lvErr, lastVisit) => {
                if (lvErr || !lastVisit) return resolve(null);

                const medQuery = `
                    SELECT COUNT(DISTINCT substr(measured_at, 1, 10)) as total_taken 
                    FROM records 
                    WHERE substr(measured_at, 1, 10) >= ? 
                      AND medication_time IS NOT NULL 
                      AND length(medication_time) > 5
                `;
                db.get(medQuery, [visitSummary.first_visit], (mErr, medResult) => {
                    const totalTaken = medResult ? medResult.total_taken : 0;
                    const totalPrescribed = visitSummary.total_prescribed || 0;
                    const remainingPills = Math.max(0, totalPrescribed - totalTaken);

                    const today = new Date();
                    const predictedVisit = new Date(today);
                    predictedVisit.setDate(today.getDate() + remainingPills - 3);

                    const predictedVisitStr = predictedVisit.toISOString().split('T')[0];
                    const nextVisitDate = lastVisit.next_visit_date || predictedVisitStr;
                    const reservationOpenDate = calculateReservationOpenDate(nextVisitDate);

                    resolve({
                        hospitalName: lastVisit.hospital_name || '',
                        lastVisitDate: lastVisit.visit_date,
                        nextVisitDate: lastVisit.next_visit_date || null,
                        predictedVisitDate: predictedVisitStr,
                        displayNextVisit: lastVisit.next_visit_date ? lastVisit.next_visit_date : `${predictedVisitStr} (예상)`,
                        remainingPills: remainingPills,
                        reservationOpenDate: reservationOpenDate,
                        prescriptionDays: lastVisit.prescription_days || 0,
                        nextVisitDDay: calcDDay(nextVisitDate),
                        reservationOpenDDay: calcDDay(reservationOpenDate)
                    });
                });
            });
        });
    });
}

// 3-1) 최근 메모 3건 및 메모 총 개수 (AES-256-GCM 복호화 적용)
function fetchMemoSummary() {
    return new Promise((resolve) => {
        portalDb.all("SELECT id, user_id, title, category, updated_at, is_pinned FROM user_memos ORDER BY is_pinned DESC, updated_at DESC LIMIT 3", [], (err, rows) => {
            const decRows = (rows || []).map(r => ({
                id: r.id,
                title: decryptMemoText(r.title, r.user_id),
                category: r.category,
                updated_at: r.updated_at,
                is_pinned: r.is_pinned
            }));
            portalDb.get("SELECT COUNT(*) as cnt FROM user_memos", [], (cErr, cRow) => {
                resolve({
                    recent: decRows,
                    totalCount: cRow ? cRow.cnt : decRows.length
                });
            });
        });
    });
}

// 4) 자산 보유 종목 (실시간 시세 및 환율 반영)
function fetchAssetQuotesSummary() {
    return new Promise((resolve) => {
        assetDb.all('SELECT id, account_id, symbol, full_name, quantity, avg_price, currency FROM assets WHERE quantity > 0 ORDER BY id DESC', async (err, rows) => {
            try {
                const result = await enrichAssetsWithQuotes(rows || []);
                resolve(result);
            } catch (e) {
                resolve({ enrichedAssets: rows || [], exchangeRate: 1350.0 });
            }
        });
    });
}

// 6) 뉴스 추천 기사
function fetchNewsSummary() {
    return new Promise((resolve) => {
        newsDb.all("SELECT id, name FROM categories WHERE is_active = 1 AND name != '속보' ORDER BY id ASC", [], async (cErr, categories) => {
            if (cErr || !categories || categories.length === 0) {
                newsDb.all("SELECT id, title, link, media_name, category_name, published_at, image_url, summary FROM news_articles WHERE category_name != '속보' AND title NOT LIKE '%[속보]%' ORDER BY id DESC LIMIT 5", [], (aErr, fallbackRows) => {
                    resolve(fallbackRows || []);
                });
                return;
            }

            try {
                const articlePromises = categories.map(cat => {
                    return new Promise(innerResolve => {
                        newsDb.get(
                            'SELECT id, title, link, media_name, category_name, published_at, image_url, summary FROM news_articles WHERE category_name = ? AND title NOT LIKE "%[속보]%" AND title NOT LIKE "%(속보)%" ORDER BY id DESC LIMIT 1',
                            [cat.name],
                            (err, row) => innerResolve(row || null)
                        );
                    });
                });

                const results = (await Promise.all(articlePromises)).filter(Boolean);
                resolve(results);
            } catch (e) {
                resolve([]);
            }
        });
    });
}

// 6-1) 실시간 속보 기사
function fetchBreakingNewsSummary(breakingThreshold) {
    return new Promise((resolve) => {
        newsDb.all(
            `SELECT id, title, link, media_name, published_at, image_url, summary 
             FROM news_articles 
             WHERE (category_name = '속보' OR title LIKE '%[속보]%' OR title LIKE '%(속보)%') 
               AND (
                 CASE 
                   WHEN published_at IS NOT NULL AND published_at != '' AND length(published_at) >= 16 
                   THEN substr(published_at, 1, 16) 
                   ELSE substr(created_at, 1, 16) 
                 END
               ) >= ? 
             ORDER BY id DESC LIMIT 8`,
            [breakingThreshold],
            (bErr, rows) => resolve(rows || [])
        );
    });
}

module.exports = {
    fetchBloodSummary,
    fetchMedicationSummary,
    fetchHospitalSummary,
    fetchMemoSummary,
    fetchAssetQuotesSummary,
    fetchNewsSummary,
    fetchBreakingNewsSummary
};
