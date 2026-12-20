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
const { INTERNAL_API_SECRET } = require('../../config/constants');

const newsAll = (sql, params = []) => new Promise((resolve) => {
    newsDb.all(sql, params, (err, rows) => resolve(err ? [] : (rows || [])));
});
const newsGet = (sql, params = []) => new Promise((resolve) => {
    newsDb.get(sql, params, (err, row) => resolve(err ? null : row));
});

const RANKING_CATEGORY_LABELS = {
    all: '종합',
    pol: '정치',
    eco: '경제',
    soc: '사회',
    lif: '생활',
    wor: '세계',
    it: 'IT/과학',
    spo: '스포츠',
    ent: '연예'
};

function parseWeatherRow(w) {
    let details = null;
    if (w.details_json) {
        try {
            details = JSON.parse(w.details_json);
        } catch (_) {}
    }
    const cur = (details && details.current) || {};
    const info = String(w.weather_info || '');
    const tempMatch = info.match(/현재\s*(-?\d+(?:\.\d+)?)\s*°?C/i);
    const city = (details && (details.city_display || details.city)) || '충남 계룡시';
    const temp = cur.temp !== undefined && cur.temp !== null && cur.temp !== ''
        ? cur.temp
        : (tempMatch ? tempMatch[1] : null);
    const conditionText = cur.condition
        ? `${cur.icon ? cur.icon + ' ' : ''}${cur.condition}`
        : (info ? info.slice(0, 36) : '-');
    const updatedAt = (details && details.updated_at) || w.created_at || w.date || '';

    return {
        id: w.date,
        city,
        date: w.date || '',
        temp,
        minTemp: cur.min_temp ?? null,
        maxTemp: cur.max_temp ?? null,
        condition: conditionText,
        pm10: cur.pm10 ?? null,
        updatedAt
    };
}

// GET /api/admin/news/weather-overview — 날씨 캐시 · 포털 랭킹 현황
router.get('/weather-overview', async (req, res) => {
    try {
        const fetchLatestCategoryTop = (cat, limit = 5) => newsAll(
            `SELECT MAX(id) AS id, category, rank, title, media_name, MAX(collected_at) AS collected_at
             FROM portal_ranking
             WHERE category = ?
               AND collected_at = (SELECT MAX(collected_at) FROM portal_ranking WHERE category = ?)
             GROUP BY rank
             ORDER BY rank ASC
             LIMIT ?`,
            [cat, cat, limit]
        );

        const [
            weatherRows,
            weatherCountRow,
            rankingMeta,
            allTop,
            entTop,
            spoTop,
            breakingCountRow
        ] = await Promise.all([
            newsAll(`SELECT date, weather_info, created_at, details_json FROM daily_weather ORDER BY date DESC LIMIT 12`),
            newsGet(`SELECT COUNT(*) as cnt FROM daily_weather`),
            newsGet(`SELECT COUNT(*) as total, MAX(collected_at) as latestAt FROM portal_ranking`),
            fetchLatestCategoryTop('all', 5),
            fetchLatestCategoryTop('ent', 5),
            fetchLatestCategoryTop('spo', 5),
            newsGet(`SELECT COUNT(*) as cnt FROM pushed_breaking_history`)
        ]);

        const rankingRows = [...allTop, ...entTop, ...spoTop];
        const weatherItems = weatherRows.map(parseWeatherRow);
        const mappedRankings = rankingRows.map((r) => ({
            id: r.id,
            portal_name: RANKING_CATEGORY_LABELS[r.category] || r.category || '포털',
            rank_order: r.rank,
            title: r.title,
            media_name: r.media_name || '-',
            created_at: r.collected_at || ''
        }));

        return res.json({
            success: true,
            weather: {
                totalCount: weatherCountRow?.cnt || 0,
                latestUpdatedAt: weatherItems[0]?.updatedAt || weatherRows[0]?.created_at || '',
                items: weatherItems
            },
            ranking: {
                totalCount: rankingMeta?.total || 0,
                latestAt: rankingMeta?.latestAt || '',
                items: mappedRankings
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
        const resp = await fetch(`${base}/api/weather/ai-context`, {
            method: 'GET',
            headers: INTERNAL_API_SECRET ? { 'X-Internal-Secret': INTERNAL_API_SECRET } : {},
            signal: AbortSignal.timeout(12000)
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
            message: '기상청·에어코리아 날씨 캐시를 최신 데이터로 갱신했습니다.',
            detail: { city: data.city || '', updatedAt: data.updated_at || '' }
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
