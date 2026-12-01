/**
 * ==============================================================================
 * 🗓️ [관리자] 생활·가족 도구 통합 관제 라우터 (life.admin.routes.js)
 * ------------------------------------------------------------------------------
 * - 가족 캘린더(calendar_events) 통계 및 가족 공유·본인 예정 일정 (프라이버시 격리)
 * - 가족 메모(user_memos) 통계 및 본인 최근 메모 (타인 개인 메모 원천 비노출)
 * - 유치원 사진 수집기(kindergarten.service) 상태·설정 요약 연동
 * ==============================================================================
 */

const express = require('express');
const router = express.Router();
const { portalDb } = require('../../services/db');
const { decryptCalendarText, decryptMemoText } = require('../../services/crypto.service');
const kindergartenService = require('../../services/kindergarten.service');

const dbAll = (sql, params = []) => new Promise((resolve) => {
    portalDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
});
const dbGet = (sql, params = []) => new Promise((resolve) => {
    portalDb.get(sql, params, (err, row) => resolve(err ? null : row));
});

function getKstToday() {
    return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// GET /api/admin/life/summary — 캘린더 · 메모 · 유치원 수집기 통합 현황
router.get('/summary', async (req, res) => {
    try {
        const adminUser = req.user && req.user.username ? req.user.username : 'admin';
        const today = getKstToday();

        const [
            calStats,
            calByUser,
            calVisibleRows,
            memoStats,
            memoByCategory,
            memoByUser,
            myMemosRows,
            kgStatus
        ] = await Promise.all([
            dbGet(`SELECT
                    COUNT(*) as total,
                    COALESCE(SUM(CASE WHEN is_family = 1 OR category = '가족' THEN 1 ELSE 0 END), 0) as familyCount,
                    COALESCE(SUM(CASE WHEN event_date >= ? AND COALESCE(is_completed, 0) = 0 THEN 1 ELSE 0 END), 0) as upcomingCount,
                    COALESCE(SUM(CASE WHEN COALESCE(is_completed, 0) = 1 THEN 1 ELSE 0 END), 0) as completedCount,
                    COALESCE(SUM(CASE WHEN notify_timing IS NOT NULL AND TRIM(notify_timing) != '' AND notify_timing != 'none' THEN 1 ELSE 0 END), 0) as notifyCount
                   FROM calendar_events`, [today]),
            dbAll(`SELECT user_id as userId, COUNT(*) as cnt
                   FROM calendar_events
                   GROUP BY user_id ORDER BY cnt DESC`),
            // 🛡️ 엄격한 프라이버시 보호: 가족 공유 일정 + 관리자 본인 일정만 복호화하여 표시
            dbAll(`SELECT id, user_id, title, event_date, event_time, category, is_completed, is_all_day, is_family, notify_timing
                   FROM calendar_events
                   WHERE (is_family = 1 OR category = '가족' OR user_id = ?)
                     AND event_date >= ?
                   ORDER BY event_date ASC, event_time ASC
                   LIMIT 30`, [adminUser, today]),
            dbGet(`SELECT
                    COUNT(*) as total,
                    COALESCE(SUM(CASE WHEN COALESCE(is_pinned, 0) = 1 THEN 1 ELSE 0 END), 0) as pinnedCount
                   FROM user_memos`),
            dbAll(`SELECT COALESCE(NULLIF(TRIM(category), ''), '일반') as category, COUNT(*) as cnt
                   FROM user_memos
                   GROUP BY category ORDER BY cnt DESC LIMIT 12`),
            dbAll(`SELECT user_id as userId, COUNT(*) as cnt
                   FROM user_memos
                   GROUP BY user_id ORDER BY cnt DESC`),
            // 🛡️ 엄격한 프라이버시 보호: 관리자 본인 메모만 복호화 표시
            dbAll(`SELECT id, user_id, title, category, is_pinned, updated_at
                   FROM user_memos
                   WHERE user_id = ?
                   ORDER BY is_pinned DESC, updated_at DESC, id DESC
                   LIMIT 15`, [adminUser]),
            Promise.resolve().then(async () => {
                const config = kindergartenService.getPublicConfig();
                const status = await kindergartenService.getStatus();
                return { config, status };
            }).catch(() => ({ config: null, status: null }))
        ]);

        const upcomingEvents = calVisibleRows.map((r) => {
            const isFam = Boolean(r.is_family) || r.category === '가족';
            return {
                id: r.id,
                userId: r.user_id,
                title: decryptCalendarText(r.title, r.user_id, isFam) || '(제목 없음)',
                date: r.event_date,
                time: r.is_all_day ? '종일' : (r.event_time || ''),
                category: r.category || '일반',
                isFamily: isFam,
                isCompleted: Boolean(r.is_completed),
                notifyTiming: r.notify_timing || ''
            };
        });

        const myMemos = myMemosRows.map((m) => ({
            id: m.id,
            title: decryptMemoText(m.title, m.user_id) || '(제목 없음)',
            category: m.category || '일반',
            isPinned: Boolean(m.is_pinned),
            updatedAt: m.updated_at || ''
        }));

        return res.json({
            success: true,
            today,
            calendar: {
                stats: {
                    total: calStats?.total || 0,
                    familyCount: calStats?.familyCount || 0,
                    upcomingCount: calStats?.upcomingCount || 0,
                    completedCount: calStats?.completedCount || 0,
                    notifyCount: calStats?.notifyCount || 0
                },
                byUser: calByUser,
                upcomingEvents
            },
            memo: {
                stats: {
                    total: memoStats?.total || 0,
                    pinnedCount: memoStats?.pinnedCount || 0
                },
                byCategory: memoByCategory,
                byUser: memoByUser,
                myMemos
            },
            kindergarten: kgStatus
        });
    } catch (err) {
        console.error('[admin/life] 요약 조회 실패:', err.message);
        return res.status(500).json({ success: false, message: '생활·가족 도구 현황을 불러오지 못했습니다.' });
    }
});

module.exports = router;
