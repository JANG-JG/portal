/**
 * 🔒 JG 포털 AI 비서 - 확장 데이터 수집기 (aiDataFetchersExtra.service.js)
 * - 복약/병원 일정(본인 + 가족 공유), 아이 체온·해열, 아이 학습 미션·포인트, 저장 클립, 어린이집 수집 현황
 * - [규칙 3] 500줄 이하 모듈화 & 권한별 엄격 격리
 */

const { db, portalDb } = require('../db');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { listUserClipRecords, searchSavedClipsOnly } = require('../search/userClipStore.service');
const { extractKeywords, buildFtsOrExpr } = require('../knowledge/unifiedKnowledgeRetriever.service');
const kindergartenService = require('../kindergarten.service');
const { loadAllChildrenGrowthAndSchedule, maskChildLabelForAi } = require('../childHealthSchedule.util');
const { ADMIN_USERS } = require('../../config/constants');

function isAdmin(user) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    return !!(user.username && ADMIN_USERS && (ADMIN_USERS.has ? ADMIN_USERS.has(user.username) : ADMIN_USERS.includes(user.username)));
}

function hasBloodPermission(user) {
    if (!user) return false;
    return isAdmin(user) || isServiceAllowed(user, 'blood');
}

function getTodayKst() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function dbAll(targetDb, sql, params = []) {
    return new Promise((resolve) => {
        if (!targetDb) return resolve([]);
        targetDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
    });
}

/**
 * 💊 건강(blood) 권한자: 오늘 약 복용 현황 · 남은 수량 & 병원 다음 진료·예약일 (본인 + 가족 공유)
 */
async function fetchMedicationAndHospital(user) {
    if (!hasBloodPermission(user)) return null;
    const userId = user?.username || 'admin';
    const adminFlag = isAdmin(user) ? 1 : 0;
    const today = getTodayKst();

    const [meds, logs, visits] = await Promise.all([
        dbAll(
            db,
            `SELECT id, user_id, target_label, med_name, dosage_note, med_type, weekday_times, weekend_times, remain_count, share_with_family
             FROM health_medications
             WHERE is_active = 1 AND (user_id = ? OR share_with_family = 1 OR ? = 1)
             ORDER BY id DESC LIMIT 12`,
            [userId, adminFlag]
        ),
        dbAll(
            db,
            `SELECT medication_id, slot_time, taken_at
             FROM health_medication_logs
             WHERE log_date = ? AND status = 'taken'`,
            [today]
        ),
        dbAll(
            db,
            `SELECT id, user_id, target_label, hospital_name, department, visit_date, next_visit_date, reservation_open_date, memo, share_with_family
             FROM hospital_visits
             WHERE (user_id = ? OR share_with_family = 1 OR ? = 1)
               AND (next_visit_date >= ? OR visit_date >= ?)
             ORDER BY COALESCE(NULLIF(next_visit_date, ''), visit_date) ASC LIMIT 6`,
            [userId, adminFlag, today, today]
        )
    ]);

    const takenByMed = new Map();
    logs.forEach((l) => {
        if (!takenByMed.has(l.medication_id)) takenByMed.set(l.medication_id, []);
        takenByMed.get(l.medication_id).push(l.slot_time);
    });

    return {
        available: meds.length > 0 || visits.length > 0,
        today,
        medications: meds.map((m) => ({
            id: m.id,
            targetLabel: m.target_label || '본인',
            medName: m.med_name,
            dosageNote: m.dosage_note || '',
            remainCount: m.remain_count,
            takenSlotsToday: takenByMed.get(m.id) || []
        })),
        hospitalVisits: visits.map((v) => ({
            targetLabel: v.target_label || '본인',
            hospitalName: v.hospital_name || '병원',
            department: v.department || '',
            visitDate: v.visit_date || '',
            nextVisitDate: v.next_visit_date || '',
            reservationOpenDate: v.reservation_open_date || '',
            memo: v.memo || ''
        }))
    };
}

/**
 * 🌡️ 건강(blood) 권한자: 아이 최근 체온 및 해열제 투약 현황
 */
async function fetchChildFeverStatus(user) {
    if (!hasBloodPermission(user)) return null;
    const [profiles, logs] = await Promise.all([
        dbAll(db, `SELECT child_label, weight_kg FROM health_child_profiles ORDER BY child_label ASC`),
        dbAll(
            db,
            `SELECT child_label, fever_temp, drug_subtype, drug_name, dosage_ml, taken_at, memo
             FROM health_fever_logs
             ORDER BY taken_at DESC LIMIT 8`
        )
    ]);

    return {
        available: profiles.length > 0 || logs.length > 0,
        profiles: profiles.map((p) => ({ label: p.child_label, weightKg: p.weight_kg })),
        recentLogs: logs.map((l) => ({
            childLabel: l.child_label,
            feverTemp: l.fever_temp,
            drugSubtype: l.drug_subtype,
            drugName: l.drug_name || '',
            dosageMl: l.dosage_ml,
            takenAt: l.taken_at,
            memo: l.memo || ''
        }))
    };
}

/**
 * 🎒 부모 계정(admin/family): 우리 아이 오늘 학습 미션 · 포인트 · 대기 쿠폰 조회
 */
async function fetchKidsStudySummary(user) {
    if (!user || user.role === 'kid') return null;
    if (!isAdmin(user) && !isServiceAllowed(user, 'study')) return null;

    const today = getTodayKst();
    const [profiles, missions, balances, pendingCoupons] = await Promise.all([
        dbAll(portalDb, `SELECT id, display_name, avatar_emoji FROM study_profiles ORDER BY birth_year ASC, id ASC`),
        dbAll(
            portalDb,
            `SELECT child_id, subject, status FROM study_daily_missions WHERE mission_date = ?`,
            [today]
        ),
        dbAll(portalDb, `SELECT owner_id, points FROM study_point_balances`),
        dbAll(
            portalDb,
            `SELECT child_id, coupon_title, cost_points, requested_at
             FROM study_coupon_purchases WHERE status = 'requested' ORDER BY id DESC LIMIT 5`
        )
    ]);

    const pointMap = new Map(balances.map((b) => [b.owner_id, Number(b.points || 0)]));
    const children = profiles.map((p) => {
        const myMissions = missions.filter((m) => m.child_id === p.id);
        const completedCount = myMissions.filter((m) => m.status === 'completed').length;
        return {
            name: p.display_name,
            emoji: p.avatar_emoji || '🧒',
            todayTotalMissions: myMissions.length,
            todayCompletedMissions: completedCount,
            points: pointMap.get(p.id) || 0
        };
    });

    return {
        available: children.length > 0,
        today,
        children,
        pendingCoupons: pendingCoupons.map((c) => ({
            childId: c.child_id,
            title: c.coupon_title,
            costPoints: c.cost_points
        }))
    };
}

/**
 * 📌 개인 전용: 내가 저장한 웹 클립 조회
 */
async function fetchSavedClips(user, query = '') {
    const userId = user?.username;
    if (!userId) return { available: false, message: '로그인이 필요합니다.' };

    const q = String(query || '').trim();
    let rows = [];
    if (q) {
        const keywords = extractKeywords(q);
        const matchExpr = buildFtsOrExpr(keywords);
        rows = await searchSavedClipsOnly(keywords[0] || q, userId, matchExpr, 8).catch(() => []);
        if (rows.length === 0) {
            rows = await listUserClipRecords(userId, 8, 0, { q }).catch(() => []);
        }
    } else {
        rows = await listUserClipRecords(userId, 8, 0).catch(() => []);
    }

    return {
        available: rows.length > 0,
        query: q || null,
        clips: rows.slice(0, 6).map((r) => ({
            title: r.title || '저장 클립',
            siteName: r.site_name || (r.source_type === 'note' ? '빠른 노트' : ''),
            snippet: r.ai_summary || r.snippet || '',
            aiTags: Array.isArray(r.ai_tags) ? r.ai_tags : [],
            aiCategory: r.ai_category || '기타',
            url: r.source_type === 'note' ? '/search?tab=clips' : r.url,
            createdAt: r.created_at
        }))
    };
}

/**
 * 🎒 관리자 전용: 어린이집 사진 자동 수집 현황
 */
async function fetchKindergartenStatus(user) {
    if (!isAdmin(user)) return null;
    try {
        const cfg = kindergartenService.getPublicConfig();
        return {
            available: true,
            isConfigured: Boolean(cfg.isConfigured),
            lastRunAt: cfg.lastRunAt || '실행 기록 없음',
            targetBoards: Object.keys(cfg.TARGET_BOARDS || {})
        };
    } catch (_) {
        return { available: false, message: '어린이집 수집기 상태를 불러올 수 없습니다.' };
    }
}

/**
 * 📈 건강(blood) 권한자: 아이 성장(키·몸무게 백분위) 및 다가오는 예방접종·영유아 검진
 * - [규칙 3.4] 외부 AI 전송 대비 원시 생년월일 제외, 일반 호칭 외 실명 마스킹
 */
async function fetchChildGrowthStatus(user) {
    if (!hasBloodPermission(user)) return null;
    const list = await loadAllChildrenGrowthAndSchedule(db);
    if (!list.length) return { available: false, children: [] };

    const children = list.map((c, idx) => {
        const upcoming = (c.schedule || [])
            .filter((item) => item.status === 'pending' && item.days_until !== null && item.days_until >= -30 && item.days_until <= 90)
            .slice(0, 3)
            .map((item) => ({
                title: item.title,
                type: item.type,
                ageLabel: item.age_label,
                targetDate: item.target_date,
                daysUntil: item.days_until
            }));
        return {
            alias: maskChildLabelForAi(c.childLabel, idx),
            ageMonths: c.ageMonths,
            ageLabel: c.ageLabel || '',
            heightCm: c.heightCm,
            heightPercentile: c.heightPercentile,
            heightDelta: c.heightDelta,
            weightKg: c.weightKg,
            weightPercentile: c.weightPercentile,
            weightDelta: c.weightDelta,
            latestMeasuredDate: c.latestMeasuredDate,
            upcomingVaccines: upcoming
        };
    });

    return { available: children.length > 0, children };
}

module.exports = {
    hasBloodPermission,
    fetchMedicationAndHospital,
    fetchChildFeverStatus,
    fetchChildGrowthStatus,
    fetchKidsStudySummary,
    fetchSavedClips,
    fetchKindergartenStatus
};
