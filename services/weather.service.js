const { newsDb, db } = require('./db');

// 전국 주요 시·군·구 한글명 및 위경도 좌표 데이터베이스 모듈 임포트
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

// 도시별 메모리 날씨 캐시 (TTL: 10분)
const weatherCacheMap = new Map();
const inFlightWeatherFetches = new Map();
const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
const { kickNewsWeatherRefreshIfStale, fetchNewsKmaCityWeather } = require('./weatherRefreshKick.service');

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

// 서울 초기 기본 날씨 데이터 (0ms 즉시 응답용 안전 폴백)
const DEFAULT_SEOUL_FALLBACK = {
    city: '서울',
    city_code: 'Seoul',
    temp: '15.0°C',
    condition: '맑음',
    icon: '☀️',
    icon_slug: 'clear-day',
    icon_url: 'https://cdn.jsdelivr.net/gh/basmilius/weather-icons@dev/production/fill/svg/clear-day.svg',
    is_day: 1,
    feels_like: '15.0°C',
    humidity: '50%',
    wind_speed: '5.0km/h'
};
weatherCacheMap.set('Seoul', { timestamp: 0, data: DEFAULT_SEOUL_FALLBACK });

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

/**
 * 🌐 시스템 기본 날씨 도시 조회 (단일 진실 공급원: briefing.db system_settings)
 */
function getDefaultWeatherCity() {
    return new Promise((resolve) => {
        if (!newsDb) return resolve('Seoul');
        newsDb.get("SELECT value FROM system_settings WHERE key = 'weather_city'", [], (err, row) => {
            if (!err && row && row.value && row.value.trim()) {
                return resolve(normalizeCityCode(row.value.trim()));
            }
            resolve('Seoul');
        });
    });
}

async function refreshWeatherInBackground(rawCity, korCityName) {
    const cityKey = normalizeCityCode(rawCity);
    if (inFlightWeatherFetches.has(cityKey)) {
        return inFlightWeatherFetches.get(cityKey);
    }

    const fetchPromise = (async () => {
        try {
            const coords = CITY_COORDS[cityKey] || CITY_COORDS['Seoul'];
            const displayName = formatCityDisplayName(korCityName || CITY_KO_MAP[cityKey] || cityKey);

            // 1순위: news-dashboard 기상청 + 에어코리아 내부 API 조회
            const kmaData = await fetchNewsKmaCityWeather(cityKey, coords.lat, coords.lon, displayName);
            if (kmaData) {
                weatherCacheMap.set(cityKey, { timestamp: Date.now(), data: kmaData });
                return kmaData;
            }

            const openMeteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,cloud_cover,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=3&timezone=Asia%2FTokyo`;

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            const resp = await fetch(openMeteoUrl, {
                headers: { 'User-Agent': 'JG-Portal/1.0' },
                signal: controller.signal
            });
            clearTimeout(timeout);

            if (resp.ok) {
                const data = await resp.json();
                const curr = data && data.current ? data.current : null;
                if (curr) {
                    // 기상청 공식 데이터가 이미 캐시에 있다면 실황은 보존하고 예보만 업데이트 (스마트 병합)
                    const currentCached = weatherCacheMap.get(cityKey);
                    if (currentCached && currentCached.data && currentCached.data.data_source === 'kma') {
                        currentCached.data.forecast = buildDailyForecast(data.daily);
                        currentCached.timestamp = Date.now();
                        return currentCached.data;
                    }

                    const tempVal = typeof curr.temperature_2m === 'number' ? curr.temperature_2m : parseFloat(curr.temperature_2m || 0);
                    const feelsVal = typeof curr.apparent_temperature === 'number' ? curr.apparent_temperature : parseFloat(curr.apparent_temperature || 0);
                    const isDay = typeof curr.is_day === 'number' ? curr.is_day : 1;
                    const weatherCode = typeof curr.weather_code === 'number' ? curr.weather_code : 0;

                    const conditionKo = WMO_CODE_KO[weatherCode] || '맑음';
                    const icon = getWeatherIcon(conditionKo, isDay);
                    const iconSlug = getWeatherIconSlug(conditionKo, isDay);
                    const displayName = formatCityDisplayName(korCityName || CITY_KO_MAP[cityKey] || cityKey);

                    const weatherData = {
                        city: displayName,
                        city_code: cityKey,
                        temp: `${tempVal.toFixed(1)}°C`,
                        condition: conditionKo,
                        icon: icon,
                        icon_slug: iconSlug,
                        icon_url: `https://cdn.jsdelivr.net/gh/basmilius/weather-icons@dev/production/fill/svg/${iconSlug}.svg`,
                        is_day: isDay,
                        feels_like: `${feelsVal.toFixed(1)}°C`,
                        humidity: `${curr.relative_humidity_2m || 0}%`,
                        wind_speed: `${curr.wind_speed_10m || 0}km/h`,
                        forecast: buildDailyForecast(data.daily)
                    };

                    weatherCacheMap.set(cityKey, {
                        timestamp: Date.now(),
                        data: weatherData
                    });

                    return weatherData;
                }
            }
        } catch (e) {
            // 실패 시 기존 캐시 또는 기본 폴백 유지
        } finally {
            inFlightWeatherFetches.delete(cityKey);
        }
        const existing = weatherCacheMap.get(cityKey);
        return existing ? existing.data : DEFAULT_SEOUL_FALLBACK;
    })();

    inFlightWeatherFetches.set(cityKey, fetchPromise);
    return fetchPromise;
}

async function getLiveWeatherData(requestedCity) {
    let targetCity = requestedCity;
    if (!targetCity) {
        targetCity = await getDefaultWeatherCity();
    }
    const cityKey = normalizeCityCode(targetCity);
    const korCityName = CITY_KO_MAP[cityKey] || '서울';
    const now = Date.now();
    const cached = weatherCacheMap.get(cityKey);

    // 0. 기상청 공식 저장 데이터(briefing.db daily_weather) 1순위 조회
    const defaultCity = await getDefaultWeatherCity();
    const isDefaultOrTargetCity = !requestedCity || (cityKey === normalizeCityCode(defaultCity));

    if (isDefaultOrTargetCity) {
        // 최근 5분 이내의 유효한 기상청 캐시가 있다면 즉시 반환 (0ms)
        if (cached && cached.data && cached.data.data_source === 'kma' && (now - cached.timestamp < 5 * 60 * 1000)) {
            return cached.data;
        }

        const savedKma = await getSavedKmaWeather(cityKey);
        if (savedKma) {
            kickNewsWeatherRefreshIfStale(savedKma.updated_at);
            // 기존 캐시의 주간 예보(forecast)가 있다면 보존 및 백그라운드 갱신
            if (cached && cached.data && Array.isArray(cached.data.forecast) && cached.data.forecast.length > 0) {
                savedKma.forecast = cached.data.forecast;
            } else {
                refreshWeatherInBackground(cityKey, korCityName).catch(() => {});
            }
            weatherCacheMap.set(cityKey, {
                timestamp: now,
                data: savedKma
            });
            return savedKma;
        }
    }

    // 1. 유효한 신선 캐시 (10분 이내) -> 0ms 즉시 반환
    if (cached && cached.data && (now - cached.timestamp < WEATHER_CACHE_TTL_MS) && cached.timestamp > 0) {
        return cached.data;
    }

    // 2. 만료되었지만 기존 캐시가 있음 -> 0ms 즉시 반환하고 백그라운드 비동기 갱신 (SWR)
    if (cached && cached.data) {
        refreshWeatherInBackground(cityKey, korCityName);
        return cached.data;
    }

    // 3. 최초 요청 시 -> 비동기 조회 후 반환
    const freshData = await refreshWeatherInBackground(cityKey, korCityName);
    return freshData || DEFAULT_SEOUL_FALLBACK;
}

/**
 * 📍 주기적 갱신 대상 도시 목록 추출
 * 1) 기본 시스템 도시 (system_settings의 weather_city)
 * 2) 사용자 DB(users)에 등록된 개별 날씨 설정 도시
 * 3) 서울(Seoul) 및 계룡(Gyeryong) 기본 포함
 */
async function getActiveWeatherCities() {
    const citySet = new Set(['Seoul', 'Gyeryong']);
    try {
        const defaultCity = await getDefaultWeatherCity();
        if (defaultCity) citySet.add(normalizeCityCode(defaultCity));
    } catch (e) {}

    try {
        if (db) {
            const userCities = await new Promise((resolve) => {
                db.all("SELECT DISTINCT weather_city FROM users WHERE weather_city IS NOT NULL AND weather_city != ''", [], (err, rows) => {
                    if (err || !Array.isArray(rows)) return resolve([]);
                    resolve(rows.map(r => r.weather_city && r.weather_city.trim()).filter(Boolean));
                });
            });
            for (const c of userCities) {
                citySet.add(normalizeCityCode(c));
            }
        }
    } catch (e) {}

    return Array.from(citySet);
}

/**
 * 🔄 활성 도시 날씨 일괄 백그라운드 갱신
 */
async function refreshAllActiveWeather() {
    try {
        const cities = await getActiveWeatherCities();
        const results = [];
        for (const city of cities) {
            try {
                const korName = CITY_KO_MAP[city] || city;
                const data = await refreshWeatherInBackground(city, korName);
                if (data && data.temp) {
                    results.push(`${data.city || korName}(${data.temp})`);
                }
            } catch (err) {
                // 개별 도시 실패 시에도 다음 도시 계속 진행
            }
        }
        if (results.length > 0) {
            console.log(`[WeatherService] 🌤️ 날씨 주기적 자동 갱신 완료 (${results.length}개 지역: ${results.join(', ')})`);
        }
    } catch (err) {
        console.error('[WeatherService] 날씨 주기적 자동 갱신 중 오류:', err.message);
    }
}

let autoRefreshTimer = null;

/**
 * ⏰ 날씨 주기적 자동 갱신 스케줄러 (기본 10분 주기)
 */
function initWeatherAutoRefresh(intervalMs = 10 * 60 * 1000) {
    if (autoRefreshTimer) return;
    // 서버 기동 1.5초 후 초기 1회 즉시 갱신
    setTimeout(() => {
        refreshAllActiveWeather().catch(() => {});
    }, 1500);

    // 10분 주기 자동 갱신 등록
    autoRefreshTimer = setInterval(() => {
        refreshAllActiveWeather().catch(() => {});
    }, intervalMs);

    if (autoRefreshTimer.unref) {
        autoRefreshTimer.unref();
    }
    console.log(`[WeatherService] ⏰ 주기적 날씨 자동 갱신 스케줄러 등록 완료 (주기: ${Math.round(intervalMs / 60000)}분)`);
}

module.exports = {
    CITY_KO_MAP,
    CITY_COORDS,
    CITY_LIST,
    normalizeCityCode,
    getDefaultWeatherCity,
    getLiveWeatherData,
    getSavedKmaWeather,
    refreshWeatherInBackground,
    getActiveWeatherCities,
    refreshAllActiveWeather,
    initWeatherAutoRefresh
};
