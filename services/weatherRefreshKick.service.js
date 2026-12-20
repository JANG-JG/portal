/**
 * 저장된 기상청 스냅샷(briefing.db daily_weather)이 10분 이상 경과 시
 * 뉴스룸(news-dashboard)에 백그라운드 갱신을 요청한다. (1분 쿨다운 → 외부 API 한도 보호)
 * 실제 외부 API 호출 여부는 뉴스룸 SWR 캐시(10분)가 최종 판단한다.
 */
const { INTERNAL_API_SECRET } = require('../config/constants');

const KMA_STALE_MS = 10 * 60 * 1000;
const KICK_COOLDOWN_MS = 60 * 1000;
let lastKick = 0;

function kickNewsWeatherRefreshIfStale(updatedAt) {
    const m = String(updatedAt || '').match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
    const ts = m ? Date.parse(`${m[1]}T${m[2]}+09:00`) : NaN;
    const now = Date.now();
    if (!Number.isNaN(ts) && now - ts < KMA_STALE_MS) return false;
    if (now - lastKick < KICK_COOLDOWN_MS) return false;
    lastKick = now;
    const base = process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050';
    fetch(`${base}/api/internal/weather/refresh`, {
        method: 'POST',
        headers: INTERNAL_API_SECRET ? { 'X-Internal-Secret': INTERNAL_API_SECRET } : {},
        signal: AbortSignal.timeout(4000)
    }).catch(() => {});
    return true;
}

async function fetchNewsKmaCityWeather(cityCode, lat, lon, displayName = '') {
    if (!INTERNAL_API_SECRET) return null;
    const base = process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050';
    const qs = new URLSearchParams({ city: String(cityCode || 'Seoul').slice(0, 40) });
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
        qs.set('lat', lat.toFixed(4));
        qs.set('lon', lon.toFixed(4));
    }
    try {
        const resp = await fetch(`${base}/api/internal/weather/city?${qs.toString()}`, {
            method: 'GET',
            headers: { 'X-Internal-Secret': INTERNAL_API_SECRET },
            signal: AbortSignal.timeout(8500)
        });
        if (!resp.ok) return null;
        const json = await resp.json();
        const kma = (json && json.success && json.data && json.data.data_source === 'kma') ? json.data : null;
        if (!kma || !kma.current) return null;
        const curr = kma.current;
        const air = kma.air_quality || {};
        const fmtTemp = (v) => (v !== undefined && v !== null && String(v).trim() !== ''
            ? `${String(v).replace('°C', '').trim()}°C` : '');
        const iconSlug = curr.icon_slug || 'clear-day';
        const pm10Grade = air.pm10_status && air.pm10_status !== '-' ? air.pm10_status : null;
        const pm25Grade = air.pm25_status && air.pm25_status !== '-' ? air.pm25_status : null;
        return {
            city: displayName || kma.city_display || cityCode,
            city_code: cityCode,
            temp: fmtTemp(curr.temp) || '-',
            feels_like: fmtTemp(curr.feels_like) || fmtTemp(curr.temp) || '-',
            min_temp: fmtTemp(curr.min_temp),
            max_temp: fmtTemp(curr.max_temp),
            condition: curr.condition || '맑음',
            icon: curr.icon || '🌤️',
            icon_slug: iconSlug,
            icon_url: `https://cdn.jsdelivr.net/gh/basmilius/weather-icons@dev/production/fill/svg/${iconSlug}.svg`,
            is_day: curr.is_day !== undefined ? Number(curr.is_day) : 1,
            humidity: curr.humidity ? `${String(curr.humidity).replace('%', '')}%` : '',
            wind_speed: curr.wind_speed ? `${String(curr.wind_speed).replace('km/h', '')}km/h` : '',
            wind_dir: curr.wind_dir || '',
            air_quality: {
                pm10: air.pm10 || '-',
                pm10_status: pm10Grade || '보통',
                pm25: air.pm2_5 || air.pm25 || '-',
                pm25_status: pm25Grade || '보통',
                station_name: air.station_name || ''
            },
            pm10_grade: pm10Grade,
            pm25_grade: pm25Grade,
            data_source: 'kma',
            source_label: '기상청·에어코리아',
            updated_at: kma.updated_at || '',
            forecast: Array.isArray(kma.daily) ? kma.daily.slice(0, 3).map((d, i) => ({
                date: d.date || '',
                label: d.day_label || (i === 0 ? '오늘' : (i === 1 ? '내일' : '모레')),
                condition: d.condition || '-',
                min: fmtTemp(d.min_temp) || '-',
                max: fmtTemp(d.max_temp) || '-',
                rain: d.rain_prob !== undefined ? `${d.rain_prob}%` : '-'
            })) : []
        };
    } catch (_) {
        return null;
    }
}

module.exports = { kickNewsWeatherRefreshIfStale, fetchNewsKmaCityWeather };
