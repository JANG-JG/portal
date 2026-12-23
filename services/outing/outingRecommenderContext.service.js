/**
 * 🌤️ 이번 주말 나들이·맛집 추천 - 날짜·날씨·가족 일정 수집 및 후보 선별 유틸 (outingRecommenderContext.service.js)
 * - 기상청 단기/중기 통합 API → Open-Meteo → 포털 캐시 3단 폴백
 * - 가족 공유 캘린더 복호화 조회 및 실내/야외 가중치 기반 후보 선별
 */
const { portalDb } = require('../db');
const { decryptCalendarText } = require('../crypto.service');
const {
    CITY_COORDS,
    CITY_KO_MAP,
    getDefaultWeatherCity,
    getLiveWeatherData
} = require('../weather.service');

const WMO_KO = {
    0: '맑음', 1: '대체로 맑음', 2: '구름 조금', 3: '흐림',
    45: '안개', 48: '짙은 안개',
    51: '약한 이슬비', 53: '이슬비', 55: '강한 이슬비',
    61: '약한 비', 63: '비', 65: '강한 비',
    71: '약한 눈', 73: '눈', 75: '강한 눈',
    80: '소나기', 81: '소나기', 82: '폭우',
    95: '뇌우', 96: '뇌우', 99: '뇌우'
};

function formatDateKst(dateObj) {
    return dateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function addDays(dateStr, days) {
    const d = new Date(`${dateStr}T12:00:00+09:00`);
    d.setDate(d.getDate() + days);
    return formatDateKst(d);
}

/**
 * KST 기준 다가오는(또는 현재 진행 중인) 주말 토/일 날짜와 ISO 주차 키(YYYY-Www) 계산
 */
function getKstWeekendWindow(baseDateStr = null) {
    const todayStr = baseDateStr || formatDateKst(new Date());
    const today = new Date(`${todayStr}T12:00:00+09:00`);
    const dow = today.getDay(); // 0=일, 1=월, ..., 5=금, 6=토

    let satOffset = 6 - dow;
    if (dow === 0) satOffset = -1; // 일요일이면 어제(토)~오늘(일)

    const satDate = addDays(todayStr, satOffset);
    const sunDate = addDays(satDate, 1);

    // 토요일 기준 주차 키 계산 (YYYY-Www)
    const satObj = new Date(`${satDate}T12:00:00+09:00`);
    const yearStart = new Date(`${satObj.getFullYear()}-01-01T12:00:00+09:00`);
    const diffDays = Math.floor((satObj - yearStart) / 86400000);
    const weekNum = Math.ceil((diffDays + yearStart.getDay() + 1) / 7);
    const weekKey = `${satObj.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;

    return { todayStr, satDate, sunDate, weekKey };
}

function getWeatherEmoji(cond) {
    const c = String(cond || '');
    if (c.includes('뇌우')) return '⛈️';
    if (c.includes('눈')) return '❄️';
    if (c.includes('비') || c.includes('소나기')) return '🌧️';
    if (c.includes('흐림') || c.includes('안개')) return '☁️';
    if (c.includes('구름')) return '⛅';
    return '☀️';
}

function isRainyCondition(cond, rainProb) {
    const c = String(cond || '');
    if (Number(rainProb) >= 50) return true;
    return /비|소나기|폭우|눈|뇌우/.test(c);
}

async function fetchWeekendWeather(satDate, sunDate) {
    const { INTERNAL_API_SECRET } = require('../../config/constants');
    let cityCode = 'Seoul';
    try {
        cityCode = (await getDefaultWeatherCity()) || 'Seoul';
    } catch (_) {}
    const coords = CITY_COORDS[cityCode] || CITY_COORDS.Seoul;
    const cityName = CITY_KO_MAP[cityCode] || cityCode;

    const formatKmaDay = (item, targetDate, label) => {
        if (!item) return null;
        const cond = String(item.condition || '맑음').trim();
        const rainProb = Number(item.rain_prob ?? 0) || 0;
        const fmtT = (v) => (v !== null && v !== undefined && String(v).trim() !== '' && String(v).trim() !== '-'
            ? `${Math.round(Number(String(v).replace('°C', '').replace('°', '').trim()))}°`
            : '-');
        return {
            date: targetDate,
            label,
            condition: cond,
            icon: getWeatherEmoji(cond),
            min: fmtT(item.min_temp),
            max: fmtT(item.max_temp),
            rainProb,
            rainy: isRainyCondition(cond, rainProb)
        };
    };

    // 1순위: 기상청 공식 단기(0~2일) + 중기(3~7일) 통합 예보 (news-dashboard 내부 API)
    let kmaSat = null;
    let kmaSun = null;
    if (INTERNAL_API_SECRET) {
        try {
            const base = process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050';
            const qs = new URLSearchParams({
                city: cityCode,
                lat: coords.lat.toFixed(4),
                lon: coords.lon.toFixed(4)
            });
            const resp = await fetch(`${base}/api/internal/weather/mid?${qs.toString()}`, {
                method: 'GET',
                headers: { 'X-Internal-Secret': INTERNAL_API_SECRET },
                signal: AbortSignal.timeout(7000)
            });
            if (resp.ok) {
                const json = await resp.json();
                const daily = Array.isArray(json?.daily) ? json.daily : [];
                const byDate = new Map(daily.map((d) => [d.date, d]));
                kmaSat = formatKmaDay(byDate.get(satDate), satDate, '토요일');
                kmaSun = formatKmaDay(byDate.get(sunDate), sunDate, '일요일');
                if (kmaSat && kmaSun) {
                    return {
                        city: cityName,
                        sat: kmaSat,
                        sun: kmaSun,
                        preferIndoor: Boolean(kmaSat.rainy || kmaSun.rainy),
                        source: 'kma'
                    };
                }
            }
        } catch (_) {}
    }

    // 2순위: 기상청 미응답 또는 일부 날짜 누락 시 Open-Meteo로 보완 폴백
    try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=8&timezone=Asia%2FTokyo`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const resp = await fetch(url, { headers: { 'User-Agent': 'JG-Portal-Outing/1.0' }, signal: controller.signal });
        clearTimeout(timer);

        if (resp.ok) {
            const data = await resp.json();
            const d = data && data.daily;
            if (d && Array.isArray(d.time)) {
                const buildDay = (targetDate, label) => {
                    const idx = d.time.indexOf(targetDate);
                    if (idx === -1) return null;
                    const code = Number(d.weather_code?.[idx] ?? 0);
                    const cond = WMO_KO[code] || '맑음';
                    const rainProb = Number(d.precipitation_probability_max?.[idx] ?? 0);
                    return {
                        date: targetDate,
                        label,
                        condition: cond,
                        icon: getWeatherEmoji(cond),
                        min: d.temperature_2m_min?.[idx] != null ? `${Math.round(d.temperature_2m_min[idx])}°` : '-',
                        max: d.temperature_2m_max?.[idx] != null ? `${Math.round(d.temperature_2m_max[idx])}°` : '-',
                        rainProb,
                        rainy: isRainyCondition(cond, rainProb)
                    };
                };
                const sat = kmaSat || buildDay(satDate, '토요일');
                const sun = kmaSun || buildDay(sunDate, '일요일');
                if (sat || sun) {
                    const preferIndoor = Boolean((sat && sat.rainy) || (sun && sun.rainy));
                    return { city: cityName, sat, sun, preferIndoor, source: (kmaSat || kmaSun) ? 'kma+open-meteo' : 'open-meteo' };
                }
            }
        }
    } catch (_) {}

    // 3순위: 기존 포털 날씨 캐시 폴백
    try {
        const live = await getLiveWeatherData(cityCode);
        const cond = (live && live.condition) || '맑음';
        const rainy = isRainyCondition(cond, 0);
        return {
            city: (live && live.city) || cityName,
            sat: kmaSat || { date: satDate, label: '토요일', condition: cond, icon: getWeatherEmoji(cond), min: live?.min_temp || '-', max: live?.max_temp || '-', rainProb: rainy ? 60 : 10, rainy },
            sun: kmaSun || { date: sunDate, label: '일요일', condition: cond, icon: getWeatherEmoji(cond), min: live?.min_temp || '-', max: live?.max_temp || '-', rainProb: rainy ? 60 : 10, rainy },
            preferIndoor: rainy,
            source: 'portal-cache'
        };
    } catch (_) {
        return { city: cityName, sat: kmaSat, sun: kmaSun, preferIndoor: false, source: 'none' };
    }
}

function fetchWeekendFamilyEvents(satDate, sunDate) {
    return new Promise((resolve) => {
        if (!portalDb) return resolve({ satEvents: [], sunEvents: [], freeDays: ['토요일', '일요일'] });
        const sql = `
            SELECT id, user_id, title, start_date, end_date, start_time, scope
            FROM calendar_events
            WHERE start_date <= ?
              AND COALESCE(NULLIF(end_date, ''), start_date) >= ?
              AND (scope = 'family' OR scope IS NULL OR scope = '')
            ORDER BY start_date ASC, start_time ASC
        `;
        portalDb.all(sql, [sunDate, satDate], (err, rows) => {
            if (err || !Array.isArray(rows)) {
                return resolve({ satEvents: [], sunEvents: [], freeDays: ['토요일', '일요일'] });
            }
            const satEvents = [];
            const sunEvents = [];
            for (const row of rows) {
                let title = '가족 일정';
                try {
                    const dec = decryptCalendarText(row.title, row.user_id);
                    if (dec) title = String(dec).slice(0, 40);
                } catch (_) {}
                const endD = row.end_date || row.start_date;
                const item = { title, time: row.start_time || '종일' };
                if (row.start_date <= satDate && endD >= satDate) satEvents.push(item);
                if (row.start_date <= sunDate && endD >= sunDate) sunEvents.push(item);
            }
            const freeDays = [];
            if (satEvents.length === 0) freeDays.push('토요일');
            if (sunEvents.length === 0) freeDays.push('일요일');
            resolve({ satEvents, sunEvents, freeDays });
        });
    });
}

function parseJsonSafe(str, fallback) {
    try {
        const v = JSON.parse(str);
        return v !== null && v !== undefined ? v : fallback;
    } catch (_) {
        return fallback;
    }
}

function selectWeekendCandidates(places, weather) {
    if (!Array.isArray(places) || places.length === 0) return [];
    const preferIndoor = Boolean(weather && weather.preferIndoor);

    const scored = places.map((p) => {
        let score = 0;
        if (p.status === 'wishlist') score += 30;
        else if (p.status === 'favorite') score += 22;
        else score += 5;

        score += Math.min(25, (Number(p.vote_count) || 0) * 6);

        if (preferIndoor) {
            if (p.indoor_outdoor === 'indoor') score += 20;
            else if (p.indoor_outdoor === 'both') score += 10;
            else score -= 8;
        } else {
            if (p.indoor_outdoor === 'outdoor') score += 14;
            else if (p.indoor_outdoor === 'both') score += 10;
            else score += 6;
        }

        // 약간의 최신 등록 가산
        if (p.ai_summary) score += 3;
        return { place: p, score };
    });

    scored.sort((a, b) => b.score - a.score || b.place.id - a.place.id);

    // 카테고리 다양성을 살짝 반영하여 상위 3곳 선별
    const picked = [];
    const usedCats = new Set();
    for (const item of scored) {
        if (picked.length >= 3) break;
        if (usedCats.has(item.place.category) && scored.length > 4 && picked.length < 2) continue;
        picked.push(item.place);
        usedCats.add(item.place.category);
    }
    for (const item of scored) {
        if (picked.length >= 3) break;
        if (!picked.some((x) => x.id === item.place.id)) picked.push(item.place);
    }
    return picked;
}

module.exports = {
    WMO_KO,
    formatDateKst,
    addDays,
    getKstWeekendWindow,
    getWeatherEmoji,
    isRainyCondition,
    fetchWeekendWeather,
    fetchWeekendFamilyEvents,
    parseJsonSafe,
    selectWeekendCandidates
};
