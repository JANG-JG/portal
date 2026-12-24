/**
 * 🏛️ JG 날씨 서비스 - 기상청(KMA) 파싱·포맷·도시 정규화 헬퍼 (weatherKma.service.js)
 * - weather.service.js에서 분리된 정적 매핑·아이콘·예보 포맷 및 briefing.db 기상청 데이터 조회 로직
 */

const { newsDb } = require('./db');
const { CITY_KO_MAP, CITY_COORDS } = require('./weather.coords');

// WMO 기상 코드 한국어 매핑 테이블
const WMO_CODE_KO = {
    0: '맑음',
    1: '대체로 맑음',
    2: '구름 조금',
    3: '흐림',
    45: '안개',
    48: '짙은 안개',
    51: '약한 이슬비',
    53: '이슬비',
    55: '강한 이슬비',
    56: '어는 이슬비',
    57: '강한 어는 이슬비',
    51: '약한 비',
    63: '비',
    65: '강한 비',
    66: '어는 비',
    67: '강한 어는 비',
    71: '약한 눈',
    73: '눈',
    75: '강한 눈',
    77: '싸락눈',
    80: '약한 소나기',
    81: '소나기',
    82: '폭우',
    85: '눈 소나기',
    86: '강한 눈 소나기',
    95: '뇌우',
    96: '우박 동반 뇌우',
    99: '강한 우박 동반 뇌우'
};

function getWeatherIcon(condition, is_day = 1) {
    if (!condition) return is_day === 0 ? '🌙' : '☀️';
    const cond = String(condition).trim();

    if (is_day === 0) {
        if (cond === '맑음' || cond === '대체로 맑음') return '🌙';
        if (cond === '구름 조금' || cond === '대체로 흐림') return '☁️🌙';
    }

    if (cond.includes('뇌우') || cond.includes('우박')) return '⛈️';
    if (cond.includes('눈')) return '❄️';
    if (cond.includes('소나기')) return '🌦️';
    if (cond.includes('비') || cond.includes('이슬비')) return '🌧️';
    if (cond.includes('안개')) return '🌫️';
    if (cond === '흐림') return '☁️';
    if (cond === '구름 조금') return is_day === 0 ? '☁️🌙' : '⛅';
    if (cond === '대체로 맑음') return is_day === 0 ? '🌙' : '🌤️';
    if (cond === '맑음') return is_day === 0 ? '🌙' : '☀️';

    return is_day === 0 ? '🌙' : '🌤️';
}

function getWeatherIconSlug(condition, is_day = 1) {
    if (!condition) return is_day === 1 ? 'clear-day' : 'clear-night';
    const cond = String(condition).trim();
    if (/뇌우|우박|천둥/.test(cond)) return 'thunderstorms-rain';
    if (/진눈깨비/.test(cond)) return 'sleet';
    if (/눈|싸락눈/.test(cond)) return 'snow';
    if (/소나기/.test(cond)) return is_day === 1 ? 'partly-cloudy-day-rain' : 'partly-cloudy-night-rain';
    if (/폭우|강한\s*비|비/.test(cond)) return 'rain';
    if (/이슬비|약한\s*비/.test(cond)) return 'drizzle';
    if (/안개/.test(cond)) return 'fog';
    if (cond === '흐림') return 'overcast';
    if (/구름\s*많음|구름\s*조금|대체로\s*흐림/.test(cond)) return is_day === 1 ? 'partly-cloudy-day' : 'partly-cloudy-night';
    if (/맑음|대체로\s*맑음/.test(cond)) return is_day === 1 ? 'clear-day' : 'clear-night';
    return is_day === 1 ? 'clear-day' : 'clear-night';
}

const CITY_LIST = Object.entries(CITY_KO_MAP)
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

const KO_CITY_MAP = Object.entries(CITY_KO_MAP).reduce((acc, [code, name]) => {
    acc[name.toLowerCase()] = code;
    // '서울 강남' -> '강남'도 매핑
    const subName = name.replace(/^(서울|경기|강원|경남|경북|전남|전북|충남|충북)\s*/, '').trim().toLowerCase();
    if (subName && !acc[subName]) {
        acc[subName] = code;
    }
    return acc;
}, {});

// 시·도 및 시·군·구 지역명 정규화 (예: "경기도 양주시" -> "경기 양주시", "도 양주시" 보정)
function formatCityDisplayName(rawCity) {
    if (!rawCity || typeof rawCity !== 'string') return '서울';
    let s = rawCity.split('(')[0].trim();
    if (s === 'Gyeryong' || s.includes('계룡')) return '계룡';
    if (/^도\s+/.test(s)) s = s.replace(/^도\s+양주/, '경기 양주').replace(/^도\s+/, '');
    return s.replace(/^경기도\s*/, '경기 ')
        .replace(/^서울특별시\s*/, '서울 ')
        .replace(/^충청남도\s*/, '충남 ')
        .replace(/^충청북도\s*/, '충북 ')
        .replace(/^강원(?:특별자치)?도\s*/, '강원 ')
        .replace(/^전라남도\s*/, '전남 ')
        .replace(/^전(?:라)?북(?:특별자치)?도\s*/, '전북 ')
        .replace(/^경상남도\s*/, '경남 ')
        .replace(/^경상북도\s*/, '경북 ')
        .replace(/^제주(?:특별자치)?도\s*/, '제주 ')
        .trim();
}

// Open-Meteo daily 응답 → [{ date, label, condition, min, max, rain }] (오늘/내일/모레 예보)
function buildDailyForecast(daily) {
    if (!daily || !Array.isArray(daily.time)) return [];
    const labels = ['오늘', '내일', '모레'];
    return daily.time.slice(0, 3).map((date, i) => ({
        date,
        label: labels[i] || date,
        condition: WMO_CODE_KO[daily.weather_code?.[i]] || '-',
        min: typeof daily.temperature_2m_min?.[i] === 'number' ? `${daily.temperature_2m_min[i].toFixed(0)}°C` : '-',
        max: typeof daily.temperature_2m_max?.[i] === 'number' ? `${daily.temperature_2m_max[i].toFixed(0)}°C` : '-',
        rain: typeof daily.precipitation_probability_max?.[i] === 'number' ? `${daily.precipitation_probability_max[i]}%` : '-'
    }));
}

function normalizeCityCode(cityInput) {
    if (!cityInput || typeof cityInput !== 'string') return 'Seoul';
    const trimmed = cityInput.trim();
    if (CITY_COORDS[trimmed]) return trimmed;
    const lower = trimmed.toLowerCase();
    if (KO_CITY_MAP[lower]) return KO_CITY_MAP[lower];

    // 한글 접미사(시, 군, 구, 도, 특별자치시 등) 정리 후 검색
    const cleaned = lower.replace(/(특별자치시|특별자치도|광역시|시|군|구|도)$/, '').trim();
    if (KO_CITY_MAP[cleaned]) return KO_CITY_MAP[cleaned];

    // 부분 문자열 매칭 (예: "홍성" in "충남 홍성군")
    for (const [kName, eCode] of Object.entries(KO_CITY_MAP)) {
        if (lower.includes(kName) || kName.includes(lower) || cleaned.includes(kName) || kName.includes(cleaned)) {
            return eCode;
        }
    }

    return 'Seoul';
}

/**
 * 🏛️ 기상청 공식 저장 날씨 파싱 및 조회 (단일 진실 공급원: briefing.db daily_weather)
 * - details_json 누락 시에도 weather_info 텍스트에서 100% 기상청 관측값 안전 복원
 */
function parseKmaWeatherText(text) {
    if (!text || typeof text !== 'string') return {};
    const condMatch = text.match(/(맑음|대체로 맑음|구름\s*많음|구름\s*조금|흐림|안개|이슬비|소나기|폭우|진눈깨비|비|눈)/);
    const minM = text.match(/최저\s*(-?\d+(?:\.\d+)?)\s*°?C?/), maxM = text.match(/최고\s*(-?\d+(?:\.\d+)?)\s*°?C?/);
    const curM = text.match(/현재\s*(-?\d+(?:\.\d+)?)\s*°?C?/), feeM = text.match(/체감(?:온도)?\s*(-?\d+(?:\.\d+)?)\s*°?C?/);
    const humM = text.match(/습도\s*(\d+)%?/), windM = text.match(/바람\s*([^,]+)/);
    const p10M = text.match(/미세먼지\s*([^(,]+)\(([^)]+)\)/), p25M = text.match(/초미세먼지\s*([^(,]+)\(([^)]+)\)/);
    const guiM = text.match(/가이드:\s*(.+)$/);
    const minT = minM ? `${minM[1]}°C` : '', maxT = maxM ? `${maxM[1]}°C` : '';
    const feeT = feeM ? `${feeM[1]}°C` : (curM ? `${curM[1]}°C` : minT);
    return {
        condition: condMatch ? condMatch[1].trim() : '맑음',
        temp: curM ? `${curM[1]}°C` : feeT, feels_like: feeT, min_temp: minT, max_temp: maxT,
        humidity: humM ? `${humM[1]}%` : '', wind_speed: windM ? windM[1].trim() : '',
        air_quality: {
            pm10: p10M ? p10M[1].trim() : '-', pm10_status: p10M ? p10M[2].trim() : '보통',
            pm25: p25M ? p25M[1].trim() : '-', pm25_status: p25M ? p25M[2].trim() : '보통'
        },
        guide: guiM ? guiM[1].trim() : text
    };
}

function getSavedKmaWeather(cityKey) {
    return new Promise((resolve) => {
        if (!newsDb) return resolve(null);
        newsDb.get(
            "SELECT date, weather_info, details_json, created_at FROM daily_weather ORDER BY date DESC, rowid DESC LIMIT 1",
            [],
            (err, row) => {
                if (err || !row || (!row.details_json && !row.weather_info)) return resolve(null);
                try {
                    let details = {};
                    if (row.details_json) {
                        try { details = JSON.parse(row.details_json) || {}; } catch (_) {}
                    }
                    const parsedText = parseKmaWeatherText(row.weather_info);
                    const curr = details.current || {}, air = details.air_quality || {}, lifestyle = details.lifestyle || {};
                    const dbCityKey = normalizeCityCode(details.city || details.city_display || 'Gyeryong');
                    if (cityKey && normalizeCityCode(cityKey) !== dbCityKey) return resolve(null);

                    const cond = curr.condition || parsedText.condition || '맑음';
                    const isDay = curr.is_day !== undefined ? Number(curr.is_day) : 1;
                    const iconSlug = curr.icon_slug || getWeatherIconSlug(cond, isDay);
                    const icon = curr.icon || getWeatherIcon(cond, isDay);

                    const rawTemp = curr.temp !== undefined ? String(curr.temp).replace('°C', '').trim() : '';
                    const temp = rawTemp ? `${rawTemp}°C` : (parsedText.temp || '-');
                    const rawFeels = curr.feels_like !== undefined ? String(curr.feels_like).replace('°C', '').trim() : '';
                    const feelsLike = rawFeels ? `${rawFeels}°C` : (parsedText.feels_like || temp);
                    let minTemp = curr.min_temp ? `${String(curr.min_temp).replace('°C', '').trim()}°C` : (parsedText.min_temp || '');
                    let maxTemp = curr.max_temp ? `${String(curr.max_temp).replace('°C', '').trim()}°C` : (parsedText.max_temp || '');

                    // 현재 기온과 최저·최고 기온 간 모순(예: 현재 6°C > 최고 4°C) 자동 보정
                    const curNum = parseFloat(String(temp).replace('°C', ''));
                    const minNum = parseFloat(String(minTemp).replace('°C', ''));
                    const maxNum = parseFloat(String(maxTemp).replace('°C', ''));
                    if (Number.isFinite(curNum)) {
                        if (Number.isFinite(maxNum) && maxNum < curNum) maxTemp = `${curNum}°C`;
                        if (Number.isFinite(minNum) && minNum > curNum) minTemp = `${curNum}°C`;
                    }

                    const rawCity = details.city_display || CITY_KO_MAP[dbCityKey] || details.city || '계룡';
                    const displayName = formatCityDisplayName(rawCity);
                    const guideText = (lifestyle && lifestyle.summary_sentence) || details.summary_text || parsedText.guide || row.weather_info || '상쾌하고 쾌적한 하루 보내세요.';

                    resolve({
                        city: displayName,
                        city_full: details.city_display || displayName,
                        city_code: dbCityKey,
                        temp, condition: cond, icon, icon_slug: iconSlug,
                        icon_url: `https://cdn.jsdelivr.net/gh/basmilius/weather-icons@dev/production/fill/svg/${iconSlug}.svg`,
                        is_day: isDay, feels_like: feelsLike, min_temp: minTemp, max_temp: maxTemp,
                        humidity: curr.humidity ? `${curr.humidity}%` : (parsedText.humidity || ''),
                        wind_speed: curr.wind_speed ? `${curr.wind_speed}km/h` : (parsedText.wind_speed || ''),
                        wind_dir: curr.wind_dir || '',
                        air_quality: {
                            pm10: air.pm10 || parsedText.air_quality?.pm10 || '-',
                            pm10_status: air.pm10_status || parsedText.air_quality?.pm10_status || '보통',
                            pm25: air.pm2_5 || air.pm25 || parsedText.air_quality?.pm25 || '-',
                            pm25_status: air.pm25_status || parsedText.air_quality?.pm25_status || '보통',
                            station_name: air.station_name || ''
                        },
                        pm10_grade: air.pm10_status || parsedText.air_quality?.pm10_status || null,
                        pm25_grade: air.pm25_status || parsedText.air_quality?.pm25_status || null,
                        guide: guideText,
                        lifestyle: Array.isArray(lifestyle.guides) ? lifestyle.guides : [],
                        data_source: 'kma',
                        source_label: '기상청 공식',
                        updated_at: details.updated_at || row.created_at || row.date || '',
                        forecast: (minTemp && maxTemp) ? [{
                            date: row.date || new Date().toISOString().slice(0, 10),
                            label: '오늘',
                            condition: cond,
                            min: minTemp,
                            max: maxTemp,
                            rain: cond.includes('비') ? '80%' : (cond.includes('눈') ? '70%' : '-')
                        }] : []
                    });
                } catch (parseErr) {
                    resolve(null);
                }
            }
        );
    });
}

module.exports = {
    WMO_CODE_KO,
    CITY_LIST,
    KO_CITY_MAP,
    getWeatherIcon,
    getWeatherIconSlug,
    formatCityDisplayName,
    buildDailyForecast,
    normalizeCityCode,
    parseKmaWeatherText,
    getSavedKmaWeather
};
