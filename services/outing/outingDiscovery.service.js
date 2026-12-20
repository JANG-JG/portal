/**
 * 🔍 우리 가족 나들이·맛집 근교 자동 탐색·추천 엔진 (outingDiscovery.service.js)
 * - 기본 도시(포털 날씨 설정) + 차로 30~60분 근교 도시 자동 묶음
 * - 원터치 테마 5종(food/kids/indoor/drive/cafe), 자유 검색, 2차 코스(주변 맛집/카페), 주말 추천 자동 보강
 * - 10분 TTL LRU 캐시 + 장애 시에만 선별적 로깅
 */
const axios = require('axios');
const { CITY_COORDS, CITY_KO_MAP, getDefaultWeatherCity } = require('../weather.service');
const { enrichPlacesWithThumbnails } = require('../search/regionComposite.service');
const { dbAll, writeOutingLog } = require('./outingDb.service');
const {
    normalizeName,
    haversineKm,
    findSavedMatch,
    scoreAndFormatDocs
} = require('./outingDiscoveryFilters.util');

const KAKAO_KEYWORD_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';
const KAKAO_CATEGORY_URL = 'https://dapi.kakao.com/v2/local/search/category.json';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const discoveryCache = new Map();

const VALID_THEMES = ['food', 'kids', 'indoor', 'drive', 'cafe'];

function getKakaoKey() {
    return (process.env.KAKAO_REST_API_KEY || '').trim();
}

function getCache(key) {
    const hit = discoveryCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.ts > CACHE_TTL_MS) {
        discoveryCache.delete(key);
        return null;
    }
    return hit.value;
}

function setCache(key, value) {
    if (discoveryCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = discoveryCache.keys().next().value;
        if (oldest) discoveryCache.delete(oldest);
    }
    discoveryCache.set(key, { ts: Date.now(), value });
}

/**
 * 포털 기본 도시 + 30~60분 근교 도시 자동 계산 (6km ~ 48km)
 */
async function getHomeAndNearbyHubs(overrideLat = null, overrideLng = null) {
    let homeCode = 'Gyeryong';
    try {
        homeCode = (await getDefaultWeatherCity()) || 'Gyeryong';
    } catch (_) {}

    const baseCoord = CITY_COORDS[homeCode] || CITY_COORDS.Gyeryong || CITY_COORDS.Seoul;
    const homeLat = Number.isFinite(overrideLat) ? overrideLat : Number(baseCoord.lat);
    const homeLng = Number.isFinite(overrideLng) ? overrideLng : Number(baseCoord.lon);
    const homeName = Number.isFinite(overrideLat) && Number.isFinite(overrideLng)
        ? '내 위치'
        : (CITY_KO_MAP[homeCode] || homeCode);

    const isSeoulHome = homeCode.startsWith('Seoul');
    const candidates = [];
    for (const [code, coord] of Object.entries(CITY_COORDS)) {
        if (code === homeCode) continue;
        if (!isSeoulHome && code.startsWith('Seoul-')) continue;
        if (code.includes('-') && !homeCode.startsWith(code.split('-')[0])) continue;
        const cLat = Number(coord.lat);
        const cLng = Number(coord.lon);
        if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) continue;
        const km = haversineKm(homeLat, homeLng, cLat, cLng);
        if (km >= 6 && km <= 48) {
            candidates.push({
                code,
                name: CITY_KO_MAP[code] || code,
                lat: cLat,
                lng: cLng,
                km: Number(km.toFixed(1))
            });
        }
    }
    candidates.sort((a, b) => a.km - b.km);
    const nearbyCities = candidates.slice(0, 5);
    const nearNames = nearbyCities.map((c) => c.name).join('·');
    const radiusLabel = nearNames
        ? `${homeName} + 근교 30~60분 (${nearNames})`
        : `${homeName} 주변`;

    return {
        home: { code: homeCode, name: homeName, lat: homeLat, lng: homeLng },
        nearbyCities,
        radiusLabel
    };
}

async function fetchKakaoKeyword(query, { lat, lng, radius, categoryGroup, size = 10, sort = 'accuracy' } = {}) {
    const key = getKakaoKey();
    if (!key || !query) return [];
    const params = { query, size: Math.min(15, Math.max(1, size)) };
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
        params.y = lat;
        params.x = lng;
        if (radius) params.radius = Math.min(20000, Math.max(500, radius));
    }
    if (categoryGroup) params.category_group_code = categoryGroup;
    if (sort) params.sort = sort;

    const res = await axios.get(KAKAO_KEYWORD_URL, {
        params,
        headers: { Authorization: `KakaoAK ${key}` },
        timeout: 4500
    });
    return Array.isArray(res.data?.documents) ? res.data.documents : [];
}

async function fetchKakaoCategory(categoryGroup, { lat, lng, radius = 3000, size = 15, sort = 'distance' } = {}) {
    const key = getKakaoKey();
    if (!key || !categoryGroup || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    const res = await axios.get(KAKAO_CATEGORY_URL, {
        params: {
            category_group_code: categoryGroup,
            x: lng,
            y: lat,
            radius: Math.min(20000, Math.max(500, radius)),
            size: Math.min(15, Math.max(1, size)),
            sort
        },
        headers: { Authorization: `KakaoAK ${key}` },
        timeout: 4500
    });
    return Array.isArray(res.data?.documents) ? res.data.documents : [];
}

async function loadSavedPlacesMap() {
    try {
        const rows = await dbAll('SELECT id, name, region, address, status FROM outing_places ORDER BY id DESC LIMIT 400');
        const byName = new Map();
        for (const r of rows) {
            const key = normalizeName(r.name);
            if (!key) continue;
            if (!byName.has(key)) byName.set(key, []);
            byName.get(key).push(r);
        }
        return byName;
    } catch (_) {
        return new Map();
    }
}

function buildThemeQueries(theme, scope) {
    const h = scope.home.name;
    const near1 = scope.nearbyCities[0];
    const near2 = scope.nearbyCities[1];
    const near3 = scope.nearbyCities[2];

    switch (theme) {
        case 'food':
            return [
                { q: `${h} 가족 외식 맛집`, cat: 'FD6', lat: scope.home.lat, lng: scope.home.lng, radius: 12000, size: 10 },
                near1 ? { q: `${near1.name} 주차 편한 맛집`, cat: 'FD6', lat: near1.lat, lng: near1.lng, radius: 12000, size: 8 } : null,
                near2 ? { q: `${near2.name} 맛집`, cat: 'FD6', lat: near2.lat, lng: near2.lng, radius: 12000, size: 8 } : null
            ].filter(Boolean);
        case 'kids':
            return [
                { q: `${h} 어린이 체험 공원`, lat: scope.home.lat, lng: scope.home.lng, radius: 15000, size: 8 },
                near1 ? { q: `${near1.name} 아이와 가볼만한곳`, lat: near1.lat, lng: near1.lng, radius: 15000, size: 8 } : null,
                near2 ? { q: `${near2.name} 수목원 동물원 박물관`, lat: near2.lat, lng: near2.lng, radius: 15000, size: 8 } : null
            ].filter(Boolean);
        case 'indoor':
            return [
                { q: `${h} 어린이박물관 과학관`, lat: scope.home.lat, lng: scope.home.lng, radius: 20000, size: 8 },
                near1 ? { q: `${near1.name} 실내 아이와 가볼만한곳`, lat: near1.lat, lng: near1.lng, radius: 20000, size: 8 } : null,
                near2 ? { q: `${near2.name} 미술관 박물관 키즈카페`, lat: near2.lat, lng: near2.lng, radius: 20000, size: 8 } : null
            ].filter(Boolean);
        case 'drive':
            return [
                near1 ? { q: `${near1.name} 가볼만한곳`, lat: near1.lat, lng: near1.lng, radius: 18000, size: 8 } : null,
                near2 ? { q: `${near2.name} 관광명소 수목원`, lat: near2.lat, lng: near2.lng, radius: 18000, size: 8 } : null,
                near3 ? { q: `${near3.name} 가볼만한곳`, lat: near3.lat, lng: near3.lng, radius: 18000, size: 8 } : null
            ].filter(Boolean);
        case 'cafe':
            return [
                { q: `${h} 대형 베이커리 카페`, cat: 'CE7', lat: scope.home.lat, lng: scope.home.lng, radius: 12000, size: 8 },
                near1 ? { q: `${near1.name} 대형 카페 정원`, cat: 'CE7', lat: near1.lat, lng: near1.lng, radius: 15000, size: 8 } : null,
                near2 ? { q: `${near2.name} 베이커리 카페`, cat: 'CE7', lat: near2.lat, lng: near2.lng, radius: 15000, size: 8 } : null
            ].filter(Boolean);
        default:
            return [{ q: `${h} 가족 나들이`, lat: scope.home.lat, lng: scope.home.lng, radius: 15000, size: 10 }];
    }
}

async function discoverPlaces({ theme = 'food', query = '', lat = null, lng = null } = {}) {
    const safeTheme = VALID_THEMES.includes(theme) ? theme : 'food';
    const cleanQuery = String(query || '').trim().slice(0, 60);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && lat >= 32 && lat <= 39 && lng >= 124 && lng <= 132;
    const scope = await getHomeAndNearbyHubs(hasCoords ? lat : null, hasCoords ? lng : null);

    if (!getKakaoKey()) {
        return { scope, theme: safeTheme, query: cleanQuery, items: [], apiConfigured: false };
    }

    const cacheKey = `${scope.home.code}:${hasCoords ? `${lat.toFixed(2)},${lng.toFixed(2)}` : 'auto'}:${safeTheme}:${cleanQuery.toLowerCase()}`;
    const savedMap = await loadSavedPlacesMap();
    const cached = getCache(cacheKey);
    if (cached) {
        const refreshed = cached.items.map((it) => {
            const saved = findSavedMatch(it.name, it.address, savedMap);
            return { ...it, saved_place_id: saved ? saved.id : null, saved_status: saved ? saved.status : null };
        });
        return { scope, theme: safeTheme, query: cleanQuery, items: refreshed, cached: true, apiConfigured: true };
    }

    let rawDocs = [];
    try {
        if (cleanQuery) {
            rawDocs = await fetchKakaoKeyword(cleanQuery, { size: 15 });
        } else {
            const specs = buildThemeQueries(safeTheme, scope);
            const settled = await Promise.allSettled(
                specs.map((s) => fetchKakaoKeyword(s.q, { lat: s.lat, lng: s.lng, radius: s.radius, categoryGroup: s.cat, size: s.size }))
            );
            for (const r of settled) {
                if (r.status === 'fulfilled') rawDocs.push(...r.value);
            }
        }
    } catch (err) {
        writeOutingLog('discover_error', 'error', 'system', `카카오 탐색 오류: ${err.message}`);
        throw err;
    }

    const items = scoreAndFormatDocs(rawDocs, {
        theme: safeTheme,
        home: scope.home,
        savedMap,
        strictFilter: !cleanQuery,
        maxItems: 12
    });

    try {
        await enrichPlacesWithThumbnails(items, scope.home.name, Math.min(12, items.length));
    } catch (_) {}

    setCache(cacheKey, { items });
    return { scope, theme: safeTheme, query: cleanQuery, items, cached: false, apiConfigured: true };
}

/**
 * 특정 장소 주변 2차 코스 이어 찾기 (주변 맛집 / 근처 카페)
 */
async function discoverNearbySecondary({ lat, lng, kind = 'food', excludeName = '' } = {}) {
    if (!getKakaoKey()) return { kind, items: [], apiConfigured: false };
    const safeKind = kind === 'cafe' ? 'cafe' : 'food';
    const catCode = safeKind === 'cafe' ? 'CE7' : 'FD6';
    const cacheKey = `nearby:${lat.toFixed(3)},${lng.toFixed(3)}:${safeKind}:${normalizeName(excludeName)}`;
    const savedMap = await loadSavedPlacesMap();
    const cached = getCache(cacheKey);
    if (cached) {
        return {
            kind: safeKind,
            apiConfigured: true,
            items: cached.items.map((it) => {
                const saved = findSavedMatch(it.name, it.address, savedMap);
                return { ...it, saved_place_id: saved ? saved.id : null, saved_status: saved ? saved.status : null };
            })
        };
    }

    let rawDocs = [];
    try {
        const kw = safeKind === 'cafe' ? '대형 카페 베이커리' : '가족 맛집 한식';
        const [catRes, kwRes] = await Promise.allSettled([
            fetchKakaoCategory(catCode, { lat, lng, radius: 3000, size: 12, sort: 'distance' }),
            fetchKakaoKeyword(kw, { lat, lng, radius: 3000, categoryGroup: catCode, size: 8, sort: 'accuracy' })
        ]);
        if (kwRes.status === 'fulfilled') rawDocs.push(...kwRes.value);
        if (catRes.status === 'fulfilled') rawDocs.push(...catRes.value);
    } catch (err) {
        writeOutingLog('discover_nearby_error', 'error', 'system', `2차 코스 조회 오류: ${err.message}`);
        throw err;
    }

    const items = scoreAndFormatDocs(rawDocs, {
        theme: safeKind === 'cafe' ? 'cafe' : 'food',
        home: { lat, lng },
        savedMap,
        strictFilter: true,
        maxItems: 8,
        excludeNorm: normalizeName(excludeName)
    });

    try {
        await enrichPlacesWithThumbnails(items, '', Math.min(8, items.length));
    } catch (_) {}

    setCache(cacheKey, { items });
    return { kind: safeKind, items, apiConfigured: true };
}

/**
 * 주말 자동 추천 부족 슬롯 보강용 (내 찜이 3곳 미만일 때 근교 신규 장소 제안)
 */
async function discoverWeekendSuggestions({ preferIndoor = false, excludeNames = [], limit = 3 } = {}) {
    if (!getKakaoKey() || limit <= 0) return [];
    const excludeSet = new Set(excludeNames.map((n) => normalizeName(n)).filter(Boolean));
    try {
        const primaryTheme = preferIndoor ? 'indoor' : 'kids';
        const [primaryRes, foodRes] = await Promise.allSettled([
            discoverPlaces({ theme: primaryTheme }),
            discoverPlaces({ theme: 'food' })
        ]);
        const primaryItems = primaryRes.status === 'fulfilled' ? primaryRes.value.items : [];
        const foodItems = foodRes.status === 'fulfilled' ? foodRes.value.items : [];

        const picked = [];
        const used = new Set();
        const addItem = (it) => {
            if (!it || picked.length >= limit) return;
            const norm = normalizeName(it.name);
            if (!norm || used.has(norm) || excludeSet.has(norm) || it.saved_place_id) return;
            used.add(norm);
            picked.push({
                external_id: it.external_id,
                name: it.name,
                category: it.category,
                region: it.region,
                address: it.address,
                lat: it.lat,
                lng: it.lng,
                indoor_outdoor: it.indoor_outdoor,
                ai_summary: it.ai_summary,
                thumbnail: it.thumbnail || '',
                distance_km: it.distance_km,
                drive_min: it.drive_min,
                hints: it.hints || [],
                kakao_url: it.kakao_url,
                naver_map_url: it.naver_map_url,
                naver_review_url: it.naver_review_url,
                is_discovered: true
            });
        };

        const maxLen = Math.max(primaryItems.length, foodItems.length);
        for (let i = 0; i < maxLen && picked.length < limit; i++) {
            addItem(primaryItems[i]);
            addItem(foodItems[i]);
        }
        return picked;
    } catch (err) {
        writeOutingLog('weekend_discover_error', 'error', 'scheduler', `주말 신규 보강 오류: ${err.message}`);
        return [];
    }
}

module.exports = {
    VALID_THEMES,
    getHomeAndNearbyHubs,
    discoverPlaces,
    discoverNearbySecondary,
    discoverWeekendSuggestions
};
