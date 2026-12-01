/**
 * ==============================================================================
 * 🌤️ [관리자] 뉴스·날씨 캐시 & 포털 랭킹 관제 라우터 (newsWeather.admin.routes.js)
 * ------------------------------------------------------------------------------
 * - briefing.db daily_weather 캐시 신선도 조회 및 수동 즉시 갱신
 * - portal_ranking 최신 스냅샷 및 상위 랭킹 기사 현황 조회
 * ==============================================================================
 */

const express = require('express');
const router = express.Router();
const { newsDb } = require('../../services/db');
const { JWT_SECRET } = require('../../config/constants');

const newsAll = (sql, params = []) => new Promise((resolve) => {
    newsDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
});
const newsGet = (sql, params = []) => new Promise((resolve) => {
    newsDb.get(sql, params, (err, row) => resolve(err ? null : row));
});

// GET /api/admin/news/weather-overview — 날씨 캐시 · 포털 랭킹 현황
router.get('/weather-overview', async (req, res) => {
    try {
        const [
            weatherRows,
            weatherCountRow,
            rankingMeta,
            rankingRows,
            breakingCountRow
        ] = await Promise.all([
            newsAll(`SELECT * FROM daily_weather ORDER BY id DESC LIMIT 12`),
            newsGet(`SELECT COUNT(*) as cnt FROM daily_weather`),
            newsGet(`SELECT COUNT(*) as total, MAX(created_at) as latestAt FROM portal_ranking`),
            newsAll(`SELECT id, portal_name, rank_order, title, media_name, created_at
                     FROM portal_ranking
                     ORDER BY id DESC LIMIT 20`),
            newsGet(`SELECT COUNT(*) as cnt FROM pushed_breaking_history`)
        ]);

        const weatherItems = weatherRows.map((w) => ({
            id: w.id,
            city: w.city || w.region || w.location || '기본 지역',
            date: w.date || w.target_date || '',
            temp: w.current_temp ?? w.temp ?? w.temperature ?? null,
            minTemp: w.min_temp ?? null,
            maxTemp: w.max_temp ?? null,
            condition: w.condition || w.sky_status || w.weather_desc || '-',
            pm10: w.pm10 ?? w.fine_dust ?? null,
            updatedAt: w.updated_at || w.created_at || ''
        }));

        return res.json({
            success: true,
            weather: {
                totalCount: weatherCountRow?.cnt || 0,
                latestUpdatedAt: weatherItems[0]?.updatedAt || '',
                items: weatherItems
            },
            ranking: {
                totalCount: rankingMeta?.total || 0,
                latestAt: rankingMeta?.latestAt || '',
                items: rankingRows
            },
            breakingTotal: breakingCountRow?.cnt || 0
        });
    } catch (err) {
        console.error('[admin/news/weather] 조회 실패:', err.message);
        return res.status(500).json({ success: false, message: '날씨 캐시 및 랭킹 현황 조회에 실패했습니다.' });
    }
});

// POST /api/admin/news/weather-refresh — 기상청 날씨 캐시 수동 즉시 갱신
router.post('/weather-refresh', async (req, res) => {
    try {
        const base = process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050';
        const resp = await fetch(`${base}/api/internal/weather/refresh`, {
            method: 'POST',
            headers: JWT_SECRET ? { 'X-Internal-Secret': JWT_SECRET } : {},
            signal: AbortSignal.timeout(6000)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            return res.status(502).json({
                success: false,
                message: data.message || `뉴스룸 날씨 갱신 응답 오류 (HTTP ${resp.status})`
            });
        }
        return res.json({
            success: true,
            message: data.message || '날씨 캐시 갱신 요청이 정상 완료되었습니다.',
            detail: data
        });
    } catch (err) {
        console.error('[admin/news/weather-refresh] 실패:', err.message);
        return res.status(502).json({
            success: false,
            message: '뉴스룸 서버(5050)와 통신할 수 없어 날씨를 갱신하지 못했습니다.'
        });
    }
});

module.exports = router;
