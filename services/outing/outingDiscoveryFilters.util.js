/**
 * 🔍 나들이·맛집 탐색 품질 필터·스코어링·거리 계산 유틸 (outingDiscoveryFilters.util.js)
 * - 술집/유흥/저가 체인 제외, 아이 동반·가족 식사·주차/드라이브 가산
 * - Haversine 직선거리 + 도로 굴곡 계수 기반 차량 예상 소요시간 계산
 */

// 술집·유흥·저가 체인·편의점·배달전문 프랜차이즈 제외
const EXCLUDE_NAME_RE = /(포차|술집|호프|주점|이자카야|와인바|칵테일|맥주|소주|막걸리|단란|유흥|노래방|모텔|무인텔|성인|피씨방|pc방|당구장|메가커피|메가MGC|컴포즈커피|빽다방|이디야|더벤티|매머드커피|파스쿠찌|배스킨라빈스|던킨|파리바게뜨|뚜레쥬르|롯데리아|맥도날드|버거킹|KFC|써브웨이|편의점|CU\b|GS25|세븐일레븐|이마트24|올리브영|다이소|장례식장|주차장|화장실|ATM)/i;
const EXCLUDE_CAT_RE = /(술집|호프|요리주점|유흥주점|나이트|클럽|칵테일바|와인바|이자카야|모텔|장례|편의점|마트|주유소|주차장|은행|약국|병원|학원|미용실|부동산|세탁|PC방|노래방)/i;

// 가족·아이·주차/드라이브 친화 가산 키워드
const KIDS_FRIENDLY_RE = /(어린이|키즈|아이|박물관|과학관|미술관|수목원|식물원|동물원|아쿠아리움|농장|체험|놀이|테마파크|유원지|워터파크|생태|자연휴양림|한옥|도서관|공방|딸기|목장|생태공원|호수공원)/i;
const FAMILY_FOOD_RE = /(한식|한정식|칼국수|수제비|국밥|곰탕|설렁탕|갈비|삼겹살|불고기|샤브|쌈밥|돈까스|돈가스|소바|우동|파스타|화덕|피자|백반|보리밥|순두부|두부|해물|생선구이|낙지|쭈꾸미|오리|백숙|삼계탕|전골|가든|농원|밥집|면옥)/i;
const PARKING_DRIVE_RE = /(가든|농원|수목원|공원|박물관|과학관|미술관|휴양림|전망대|호수|저수지|대형|베이커리|한옥|마을|리조트|식물원|목장|체험|관광지|명소|온천|스파)/i;
const INDOOR_RE = /(박물관|과학관|미술관|전시관|기념관|아쿠아리움|키즈카페|키즈|실내|도서관|공방|복합문화|테마파크|온천|스파|쇼핑몰|아트센터|문화회관|어린이회관|천문대|생태관)/i;
const OUTDOOR_RE = /(공원|수목원|식물원|동물원|산|계곡|저수지|호수|해수욕장|바다|숲|자연휴양림|농장|목장|한옥마을|유원지|둘레길|산책|전망대|정원|생태)/i;

function normalizeName(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateDrive(homeLat, homeLng, lat, lng) {
    if (!Number.isFinite(homeLat) || !Number.isFinite(homeLng) || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return { distance_km: null, drive_min: null };
    }
    const straight = haversineKm(homeLat, homeLng, lat, lng);
    const roadKm = Math.max(0.2, straight * 1.28);
    const avgSpeed = roadKm < 12 ? 32 : (roadKm < 30 ? 44 : 54);
    const driveMin = Math.max(5, Math.round(((roadKm / avgSpeed) * 60) / 5) * 5);
    return {
        distance_km: Number(roadKm.toFixed(1)),
        drive_min: driveMin
    };
}

function cleanRegionFromAddress(address) {
    const parts = String(address || '').trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0]} ${parts[1]}`.slice(0, 50);
    return (parts[0] || '').slice(0, 50);
}

function mapCategory(doc) {
    const group = String(doc.category_group_code || '');
    const full = `${doc.place_name || ''} ${doc.category_name || ''}`;
    if (group === 'CE7') return '카페';
    if (group === 'FD6') return '맛집';
    if (group === 'AD5') return '숙소';
    if (/(어린이|키즈|놀이|동물원|아쿠아리움|체험|과학관)/.test(full)) return '키즈';
    if (/(박물관|미술관|공원|수목원|한옥|관광|명소|휴양림|유원지)/.test(full)) return '나들이';
    return '나들이';
}

function detectIndoorOutdoor(doc) {
    const full = `${doc.place_name || ''} ${doc.category_name || ''}`;
    const hasIn = INDOOR_RE.test(full);
    const hasOut = OUTDOOR_RE.test(full);
    if (hasIn && !hasOut) return 'indoor';
    if (hasOut && !hasIn) return 'outdoor';
    if (doc.category_group_code === 'FD6' || doc.category_group_code === 'CE7') return 'indoor';
    return 'both';
}

function isExcludedPlace(doc, strictMode = true) {
    const name = String(doc.place_name || '');
    const cat = String(doc.category_name || '');
    if (EXCLUDE_CAT_RE.test(cat)) return true;
    if (strictMode && EXCLUDE_NAME_RE.test(name)) return true;
    return false;
}

function findSavedMatch(name, address, savedMap) {
    const list = savedMap.get(normalizeName(name));
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];
    const addrNorm = normalizeName(address);
    const exact = list.find((s) => s.address && addrNorm.includes(normalizeName(s.region || s.address.split(' ')[1] || '')));
    return exact || list[0];
}

function buildPlaceSummary(doc, theme, hints) {
    const catLast = String(doc.category_name || '').split('>').map((s) => s.trim()).filter(Boolean).slice(-2).join(' · ');
    if (hints.length > 0 && catLast) return `${catLast} · ${hints.join(', ')}`.slice(0, 140);
    if (catLast) return catLast.slice(0, 140);
    if (theme === 'indoor') return '비나 미세먼지가 있는 날 편하게 다녀오기 좋은 실내 공간';
    if (theme === 'kids') return '아이와 함께 둘러보기 좋은 나들이·체험 장소';
    return '';
}

function scoreAndFormatDocs(docs, { theme, home, savedMap, strictFilter = true, maxItems = 12, excludeNorm = '' }) {
    const seen = new Set();
    const scored = [];

    for (const doc of docs) {
        const name = String(doc.place_name || '').trim();
        const lat = parseFloat(doc.y);
        const lng = parseFloat(doc.x);
        if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const norm = normalizeName(name);
        if (!norm || seen.has(norm)) continue;
        if (excludeNorm && norm === excludeNorm) continue;
        if (isExcludedPlace(doc, strictFilter)) continue;
        seen.add(norm);

        const address = doc.road_address_name || doc.address_name || '';
        const region = cleanRegionFromAddress(address);
        const kakaoCat = String(doc.category_name || '').split('>').pop().trim();
        const category = mapCategory(doc);
        const indoorOutdoor = detectIndoorOutdoor(doc);
        const fullText = `${name} ${doc.category_name || ''} ${address}`;
        const drive = estimateDrive(home.lat, home.lng, lat, lng);
        const saved = findSavedMatch(name, address, savedMap);

        let score = 10;
        const hints = [];

        if (KIDS_FRIENDLY_RE.test(fullText)) {
            score += theme === 'kids' || theme === 'indoor' ? 18 : 10;
            hints.push('아이 동반');
        }
        if (FAMILY_FOOD_RE.test(fullText) && category === '맛집') {
            score += 11;
            hints.push('가족 식사');
        }
        if (PARKING_DRIVE_RE.test(fullText)) {
            score += 9;
            hints.push('주차·드라이브');
        }
        if (theme === 'indoor') {
            if (indoorOutdoor === 'indoor') score += 15;
            else score -= 6;
        } else if (theme === 'drive') {
            if (drive.distance_km !== null && drive.distance_km >= 10 && drive.distance_km <= 50) score += 12;
            if (drive.distance_km !== null && drive.distance_km < 6) score -= 5;
        } else if (theme === 'cafe') {
            if (/(대형|베이커리|정원|뷰|브런치|한옥)/.test(fullText)) {
                score += 12;
                if (!hints.includes('주차·드라이브')) hints.push('주차·드라이브');
            }
        } else if (theme === 'food') {
            if (drive.distance_km !== null && drive.distance_km <= 25) score += 6;
        }

        if (saved && (saved.status === 'visited' || saved.status === 'favorite')) {
            score -= 10;
        }
        if (strictFilter && drive.distance_km !== null && drive.distance_km > 65) {
            score -= 18;
        }

        const encName = encodeURIComponent(name);
        const encReview = encodeURIComponent(`${region.split(' ').pop() || ''} ${name} 후기`.trim());
        const item = {
            external_id: String(doc.id || `${lat},${lng}`),
            name: name.slice(0, 80),
            category,
            kakao_category: kakaoCat.slice(0, 40),
            indoor_outdoor: indoorOutdoor,
            region,
            address: address.slice(0, 150),
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6)),
            phone: String(doc.phone || '').slice(0, 30),
            kakao_url: `https://map.kakao.com/link/map/${encName},${lat},${lng}`,
            naver_map_url: `https://map.naver.com/p/search/${encodeURIComponent(`${name} ${region.split(' ').pop() || ''}`.trim())}`,
            naver_review_url: `https://search.naver.com/search.naver?query=${encReview}`,
            thumbnail: '',
            distance_km: drive.distance_km,
            drive_min: drive.drive_min,
            hints: hints.slice(0, 2),
            ai_summary: buildPlaceSummary(doc, theme, hints.slice(0, 2)),
            saved_place_id: saved ? saved.id : null,
            saved_status: saved ? saved.status : null
        };
        scored.push({ item, score });
    }

    scored.sort((a, b) => b.score - a.score || (a.item.distance_km ?? 999) - (b.item.distance_km ?? 999));
    return scored.slice(0, maxItems).map((x) => x.item);
}

module.exports = {
    normalizeName,
    haversineKm,
    findSavedMatch,
    scoreAndFormatDocs
};
