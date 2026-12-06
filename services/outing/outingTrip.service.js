/**
 * 🧳 당일치기 · 1박 2일 AI 여행 타임라인 & 준비물 체크리스트 빌더 서비스
 * - 저장된 나들이·맛집 장소 + 기상청 단기/중기 예보 + HP17 로컬 LLM 조합
 * - HP17 오프라인 시 규칙 기반 스마트 일정·준비물 생성으로 무중단 폴백
 * - 가족 공유 캘린더(calendar_events) 암호화 원클릭 등록 지원
 */
const { portalDb } = require('../db');
const { encryptCalendarText } = require('../crypto.service');
const { invalidateSummaryCache } = require('../portalSummary.service');
const { OLLAMA_HOST, getChatModel, getBalancedModel } = require('../aiModelRouter.service');
const { CITY_COORDS, getDefaultWeatherCity } = require('../weather.service');
const { JWT_SECRET } = require('../../config/constants');
const { dbRun, dbGet, dbAll, writeOutingLog } = require('./outingDb.service');
const { searchKakaoRegionCandidates } = require('./outingParser.service');

const VALID_TRIP_TYPES = new Set(['당일치기', '1박 2일', '2박 3일']);
const VALID_CHECKLIST_CATS = new Set(['필수', '아이', '날씨·계절', '숙소·차량']);

function portalRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        portalDb.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function calcDaysCount(startDate, endDate, tripType) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        const s = new Date(`${startDate}T12:00:00+09:00`);
        const e = new Date(`${endDate}T12:00:00+09:00`);
        const diff = Math.round((e - s) / 86400000) + 1;
        if (diff >= 1 && diff <= 5) return diff;
    }
    if (tripType === '1박 2일') return 2;
    if (tripType === '2박 3일') return 3;
    return 1;
}

/**
 * 출발일~종료일이 7일 이내면 기상청 단기+중기 통합 예보 조회
 */
async function fetchTripWeatherBrief(startDate, endDate) {
    if (!JWT_SECRET || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
    try {
        let cityCode = 'Seoul';
        try { cityCode = (await getDefaultWeatherCity()) || 'Seoul'; } catch (_) {}
        const coords = CITY_COORDS[cityCode] || CITY_COORDS.Seoul;
        const base = process.env.NEWS_INTERNAL_URL || 'http://127.0.0.1:5050';
        const qs = new URLSearchParams({
            city: cityCode,
            lat: coords.lat.toFixed(4),
            lon: coords.lon.toFixed(4)
        });
        const resp = await fetch(`${base}/api/internal/weather/mid?${qs.toString()}`, {
            method: 'GET',
            headers: { 'X-Internal-Secret': JWT_SECRET },
            signal: AbortSignal.timeout(5000)
        });
        if (!resp.ok) return null;
        const json = await resp.json();
        const days = Array.isArray(json?.days) ? json.days : [];
        const matched = days.filter((d) => d.date >= startDate && d.date <= (endDate || startDate));
        if (matched.length === 0) return null;
        const rainy = matched.some((d) => Number(d.rain_prob || 0) >= 50 || /비|소나기|눈|뇌우/.test(String(d.condition || '')));
        const maxTemps = matched.map((d) => Number(d.max_temp)).filter(Number.isFinite);
        const minTemps = matched.map((d) => Number(d.min_temp)).filter(Number.isFinite);
        return {
            rainy,
            cold: minTemps.length > 0 && Math.min(...minTemps) <= 7,
            hot: maxTemps.length > 0 && Math.max(...maxTemps) >= 27,
            summary: matched.map((d) => `${d.date.slice(5)} ${d.condition}(강수 ${d.rain_prob ?? 0}%)`).join(', ')
        };
    } catch (_) {
        return null;
    }
}

/**
 * 날씨·계절·아이 동반·숙박 여부에 맞춘 기본 체크리스트 생성
 */
function buildSmartChecklist({ daysCount, hasKids, startDate, weather }) {
    const list = [
        { category: '필수', item_name: '신분증 · 운전면허증 · 카드' },
        { category: '필수', item_name: '보조배터리 · 충전 케이블' },
        { category: '필수', item_name: '물티슈 · 휴지 · 개인 상비약' },
        { category: '필수', item_name: '생수 · 간단한 간식' }
    ];

    if (hasKids) {
        list.push(
            { category: '아이', item_name: '아이 여벌 옷 · 양말' },
            { category: '아이', item_name: '아이 간식 · 빨대컵/물통' },
            { category: '아이', item_name: '유모차/아기띠 또는 돗자리' },
            { category: '아이', item_name: '장난감 · 색칠북 등 이동 중 놀잇감' }
        );
    }

    const month = parseInt(String(startDate || '').slice(5, 7), 10) || (new Date().getMonth() + 1);
    if (weather?.rainy) {
        list.push(
            { category: '날씨·계절', item_name: '우산 · 아이 우비/장화 (비 예보)' },
            { category: '날씨·계절', item_name: '젖은 옷 담을 지퍼백 · 수건' }
        );
    }
    if (weather?.cold || month <= 2 || month >= 11) {
        list.push(
            { category: '날씨·계절', item_name: '따뜻한 겉옷 · 핫팩' },
            { category: '날씨·계절', item_name: '보습 크림 · 립밤' }
        );
    } else if (weather?.hot || (month >= 6 && month <= 8)) {
        list.push(
            { category: '날씨·계절', item_name: '선크림 · 모자 · 선글라스' },
            { category: '날씨·계절', item_name: '휴대용 선풍기 · 벌레 퇴치제' }
        );
    } else {
        list.push({ category: '날씨·계절', item_name: '일교차 대비 얇은 겉옷 · 선크림' });
    }

    if (daysCount > 1) {
        list.push(
            { category: '숙소·차량', item_name: '세면도구 · 칫솔/치약 · 잠옷' },
            { category: '숙소·차량', item_name: '속옷 · 다음날 갈아입을 옷' },
            { category: '숙소·차량', item_name: '멀티탭 · 차량용 충전기' }
        );
    } else {
        list.push({ category: '숙소·차량', item_name: '차량용 충전기 · 주차 할인권/앱 확인' });
    }

    return list;
}

/**
 * HP17 오프라인 시 선택 장소 기반 스마트 일차별 타임라인 자동 생성
 */
function buildFallbackTimeline({ title, region, daysCount, places, weather }) {
    const items = [];
    const foodPlaces = places.filter((p) => p.category === '맛집');
    const cafePlaces = places.filter((p) => p.category === '카페');
    const stayPlaces = places.filter((p) => p.category === '숙소');
    const mainPlaces = places.filter((p) => !['맛집', '카페', '숙소'].includes(p.category));

    let fIdx = 0;
    let cIdx = 0;
    let mIdx = 0;
    let sIdx = 0;

    for (let day = 1; day <= daysCount; day++) {
        const isFirst = day === 1;
        const isLast = day === daysCount;

        if (isFirst) {
            items.push({
                day_no: day,
                time_slot: '09:30',
                title: region ? `${region} 향해 출발` : '가족 나들이 출발',
                place_id: null,
                category: '여행',
                memo: '출발 전 주차·영업시간 확인',
                estimated_cost: 0
            });
        } else {
            items.push({
                day_no: day,
                time_slot: '09:30',
                title: '숙소 조식 및 체크아웃 준비',
                place_id: null,
                category: '숙소',
                memo: '짐 챙기기 및 체크리스트 점검',
                estimated_cost: 0
            });
        }

        const morningMain = mainPlaces[mIdx++];
        if (morningMain) {
            items.push({
                day_no: day,
                time_slot: '10:30',
                title: morningMain.name,
                place_id: morningMain.id,
                category: morningMain.category || '나들이',
                memo: morningMain.ai_summary || morningMain.memo || '여유롭게 둘러보기',
                estimated_cost: Number(morningMain.estimated_cost || 0)
            });
        }

        const lunch = foodPlaces[fIdx++];
        items.push({
            day_no: day,
            time_slot: '12:30',
            title: lunch ? lunch.name : `${region || '현지'} 가족 점심 식사`,
            place_id: lunch ? lunch.id : null,
            category: '맛집',
            memo: lunch ? (lunch.ai_summary || lunch.memo || '아이 메뉴 확인') : '근처 평점 좋은 식당 방문',
            estimated_cost: lunch ? (Number(lunch.estimated_cost || 0) || 45000) : 45000
        });

        const afternoonMain = mainPlaces[mIdx++];
        if (afternoonMain) {
            items.push({
                day_no: day,
                time_slot: '14:00',
                title: afternoonMain.name,
                place_id: afternoonMain.id,
                category: afternoonMain.category || '나들이',
                memo: afternoonMain.ai_summary || afternoonMain.memo || '오후 메인 코스',
                estimated_cost: Number(afternoonMain.estimated_cost || 0)
            });
        }

        const cafe = cafePlaces[cIdx++];
        if (cafe || !afternoonMain) {
            items.push({
                day_no: day,
                time_slot: '15:30',
                title: cafe ? cafe.name : `${region || '근처'} 카페 휴식`,
                place_id: cafe ? cafe.id : null,
                category: '카페',
                memo: cafe ? (cafe.ai_summary || cafe.memo || '잠시 쉬어가기') : '음료·간식으로 에너지 충전',
                estimated_cost: cafe ? (Number(cafe.estimated_cost || 0) || 20000) : 20000
            });
        }

        if (!isLast) {
            const stay = stayPlaces[sIdx++];
            items.push({
                day_no: day,
                time_slot: '17:00',
                title: stay ? `${stay.name} 체크인` : '숙소 체크인 및 휴식',
                place_id: stay ? stay.id : null,
                category: '숙소',
                memo: stay ? (stay.ai_summary || stay.memo || '체크인 시간 확인') : '짐 풀고 휴식',
                estimated_cost: stay ? Number(stay.estimated_cost || 0) : 0
            });
            const dinner = foodPlaces[fIdx++];
            items.push({
                day_no: day,
                time_slot: '18:30',
                title: dinner ? dinner.name : '가족 저녁 식사',
                place_id: dinner ? dinner.id : null,
                category: '맛집',
                memo: dinner ? (dinner.ai_summary || dinner.memo || '') : '하루 마무리 저녁 식사',
                estimated_cost: dinner ? (Number(dinner.estimated_cost || 0) || 55000) : 55000
            });
        } else {
            items.push({
                day_no: day,
                time_slot: '17:30',
                title: '집으로 출발 및 마무리',
                place_id: null,
                category: '여행',
                memo: '다녀온 곳 후기·사진 남기기',
                estimated_cost: 0
            });
        }
    }

    const weatherNote = weather ? ` 기상청 예보(${weather.summary})를 반영해 준비물을 챙겼어요.` : '';
    const summary = `${title} (${daysCount === 1 ? '당일치기' : `${daysCount - 1}박 ${daysCount}일`}) 일정으로 총 ${items.length}개 코스를 구성했어요.${weatherNote}`;
    return { summary, items };
}

/**
 * HP17 로컬 LLM으로 여행 타임라인 + 체크리스트 초안 생성 (오프라인 시 스마트 폴백)
 */
async function generateTripDraft({ title, tripType, startDate, endDate, region, placeIds = [], hasKids = true, actor = 'system' }) {
    const t0 = Date.now();
    const safeType = VALID_TRIP_TYPES.has(tripType) ? tripType : '당일치기';
    const daysCount = calcDaysCount(startDate, endDate, safeType);
    const cleanTitle = String(title || '').trim() || `${region || '우리 가족'} ${safeType}`;
    const cleanRegion = String(region || '').trim();

    // 선택 장소 조회 (없으면 지역 매칭 상위 5곳)
    let places = [];
    const validIds = (Array.isArray(placeIds) ? placeIds : [])
        .map((v) => parseInt(v, 10))
        .filter((v) => Number.isFinite(v) && v > 0)
        .slice(0, 12);

    if (validIds.length > 0) {
        const placeholders = validIds.map(() => '?').join(',');
        places = await dbAll(
            `SELECT id, name, category, region, indoor_outdoor, estimated_cost, ai_summary, memo
             FROM outing_places WHERE id IN (${placeholders})`,
            validIds
        );
    } else if (cleanRegion) {
        places = await dbAll(
            `SELECT id, name, category, region, indoor_outdoor, estimated_cost, ai_summary, memo
             FROM outing_places WHERE region LIKE ? OR address LIKE ?
             ORDER BY updated_at DESC LIMIT 6`,
            [`%${cleanRegion}%`, `%${cleanRegion}%`]
        );
    }

    // 여행 지역이 있으면 카카오 로컬 실제 명소·맛집·카페·숙소 후보를 보강 (저장 장소와 중복 제거)
    const [weather, kakaoCandidates] = await Promise.all([
        fetchTripWeatherBrief(startDate, endDate),
        cleanRegion ? searchKakaoRegionCandidates(cleanRegion, { includeStay: daysCount >= 2 }) : Promise.resolve([])
    ]);
    const savedNames = new Set(places.map((p) => String(p.name || '').trim().toLowerCase()));
    const mergedPlaces = [
        ...places,
        ...kakaoCandidates.filter((c) => !savedNames.has(String(c.name || '').trim().toLowerCase()))
    ];

    const fallbackTimeline = buildFallbackTimeline({
        title: cleanTitle,
        region: cleanRegion,
        daysCount,
        places: mergedPlaces,
        weather
    });
    const fallbackChecklist = buildSmartChecklist({ daysCount, hasKids, startDate, weather });

    let aiMode = 'fallback';
    let summary = fallbackTimeline.summary;
    let items = fallbackTimeline.items;
    let checklist = fallbackChecklist;

    if (OLLAMA_HOST) {
        try {
            // 1) 오프라인 서버 대기 방지: 2초 내 빠른 연결 확인 후 켜져 있을 때만 45초 추론 수행
            const ping = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(2000) });
            if (!ping.ok) throw new Error(`Ollama 상태 코드 ${ping.status}`);

            const model = getChatModel() || getBalancedModel();
            const pickByCat = (cat, limit) => mergedPlaces.filter((p) => p.category === cat).slice(0, limit);
            const compactCandidates = [
                ...places.slice(0, 4),
                ...pickByCat('나들이', 3),
                ...pickByCat('맛집', 3),
                ...pickByCat('카페', 2),
                ...(daysCount >= 2 ? pickByCat('숙소', 2) : [])
            ].filter((p, idx, arr) => arr.findIndex((x) => x.name === p.name) === idx).slice(0, 10);

            const placeLines = compactCandidates.length > 0
                ? compactCandidates.map((p) => {
                    const tag = p.id ? `[id:${p.id}]` : '[실제]';
                    const info = String(p.ai_summary || p.memo || '').slice(0, 45);
                    return `- ${tag} ${p.name} (${p.category}${info ? `, ${info}` : ''})`;
                }).join('\n')
                : '(해당 지역의 실제 유명 가족 명소·식당·카페 이름으로 구체 제안)';

            const prompt = [
                '한국 가족(어린 아이 동반) 여행 플래너로서 아래 실제 후보를 활용해 시간순 여행 코스를 작성하세요.',
                '규칙: 막연한 표현 대신 실제 장소명을 쓰고, 팁에 추천 메뉴·아이 동반 팁·관람 포인트를 구체 작성하세요.',
                `제목: ${cleanTitle} / 유형: ${safeType}(${daysCount}일, ${startDate}~${endDate}) / 지역: ${cleanRegion || '미지정'} / 아이동반: ${hasKids ? '예' : '아니오'}`,
                `기상청 예보: ${weather ? weather.summary : '예보 범위 외'}`,
                `실제 장소 후보:\n${placeLines}`,
                '출력 형식(반드시 이 형식으로만 출력, 다른 설명 금지):',
                'SUMMARY: 한두 문장 한국어 요약',
                'ITEM|일차숫자|HH:MM|카테고리(나들이/맛집/카페/키즈/숙소/여행)|실제 장소명|추천 메뉴·아이 팁·관람 포인트|예상경비숫자'
            ].join('\n');

            const resp = await fetch(`${OLLAMA_HOST}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model,
                    think: false,
                    stream: false,
                    options: { temperature: 0.3, num_predict: 550 },
                    messages: [
                        { role: 'system', content: '한국어 가족 여행 플래너입니다. 지정된 SUMMARY / ITEM 형식으로만 간결하게 출력하세요.' },
                        { role: 'user', content: prompt }
                    ]
                }),
                signal: AbortSignal.timeout(60000)
            });

            if (resp.ok) {
                const raw = await resp.json();
                const content = String(raw?.message?.content || raw?.response || '').trim();
                const placeByName = new Map(places.map((p) => [String(p.name || '').trim().toLowerCase(), p.id]));
                const parsedItems = [];
                let parsedSummary = '';

                for (const rawLine of content.split(/\r?\n/)) {
                    const line = rawLine.replace(/^[-*\d.\s]+/, '').trim();
                    if (/^SUMMARY\s*:/i.test(line)) {
                        parsedSummary = line.replace(/^SUMMARY\s*:\s*/i, '').trim().slice(0, 300);
                    } else if (/^ITEM\s*\|/i.test(line)) {
                        const cols = line.split('|').map((s) => s.trim());
                        if (cols.length >= 6) {
                            const titleTxt = cols[4].slice(0, 80);
                            if (!titleTxt) continue;
                            parsedItems.push({
                                day_no: Math.min(daysCount, Math.max(1, parseInt(cols[1], 10) || 1)),
                                time_slot: /^\d{1,2}:\d{2}$/.test(cols[2]) ? cols[2].padStart(5, '0') : '10:00',
                                category: (cols[3] || '나들이').slice(0, 20),
                                title: titleTxt,
                                place_id: placeByName.get(titleTxt.toLowerCase()) || null,
                                memo: (cols[5] || '').slice(0, 200),
                                estimated_cost: Math.max(0, parseInt(String(cols[6] || '0').replace(/[^\d]/g, ''), 10) || 0)
                            });
                        }
                    }
                }

                if (parsedItems.length >= 2) {
                    items = parsedItems.slice(0, 24);
                    if (parsedSummary.length > 5) summary = parsedSummary;
                    aiMode = 'hp17_llm';
                }
            }
        } catch (err) {
            console.warn('⚠️ [OutingTrip] HP17 LLM 오프라인/지연 -> 스마트 폴백:', err.message);
        }
    }

    const budgetEstimated = items.reduce((acc, it) => acc + (Number(it.estimated_cost) || 0), 0);
    writeOutingLog('trip_generate', aiMode === 'hp17_llm' ? 'ok' : 'fallback', actor, `${cleanTitle} (${safeType}, ${items.length}코스)`, Date.now() - t0);

    return {
        title: cleanTitle,
        trip_type: safeType,
        start_date: startDate,
        end_date: endDate,
        region: cleanRegion,
        ai_mode: aiMode,
        ai_summary: summary,
        weather_summary: weather ? weather.summary : '',
        budget_estimated: budgetEstimated,
        items,
        checklist
    };
}

/**
 * 여행 전체 일정을 가족 공유 암호화 캘린더(calendar_events)에 원클릭 등록
 */
async function syncTripToCalendar(tripId, userId) {
    const trip = await dbGet('SELECT * FROM outing_trips WHERE id = ?', [tripId]);
    if (!trip) {
        const err = new Error('여행 코스를 찾을 수 없습니다.');
        err.status = 404;
        throw err;
    }

    const items = await dbAll(
        'SELECT day_no, time_slot, title FROM outing_trip_items WHERE trip_id = ? ORDER BY day_no ASC, time_slot ASC, sort_order ASC',
        [tripId]
    );

    const titlePlain = `🧳 ${trip.title} (${trip.trip_type})`;
    const timelineLines = items.slice(0, 10).map((it) => `${it.day_no}일차 ${it.time_slot} ${it.title}`);
    const descPlain = [trip.region ? `지역: ${trip.region}` : '', ...timelineLines]
        .filter(Boolean)
        .join(' / ')
        .slice(0, 450);

    const encTitle = encryptCalendarText(titlePlain, userId);
    const encDesc = descPlain ? encryptCalendarText(descPlain, userId) : '';
    const firstTime = items[0]?.time_slot && /^\d{2}:\d{2}$/.test(items[0].time_slot) ? items[0].time_slot : '09:30';

    const calRes = await portalRun(
        `INSERT INTO calendar_events (user_id, title, start_date, end_date, start_time, color, description, scope)
         VALUES (?, ?, ?, ?, ?, '#0ea5e9', ?, 'family')`,
        [userId, encTitle, trip.start_date, trip.end_date, firstTime, encDesc]
    );
    try { invalidateSummaryCache(); } catch (_) {}

    await dbRun(
        `UPDATE outing_trips SET calendar_synced = 1, status = 'confirmed', updated_at = datetime('now', 'localtime') WHERE id = ?`,
        [tripId]
    );
    writeOutingLog('trip_calendar_sync', 'ok', userId, `여행 캘린더 등록: ${trip.title} (${trip.start_date}~${trip.end_date})`);

    return {
        calendar_event_id: calRes.lastID,
        message: `${trip.start_date} ~ ${trip.end_date} 가족 일정에 '${trip.title}'을(를) 등록했어요!`
    };
}

module.exports = {
    VALID_TRIP_TYPES,
    VALID_CHECKLIST_CATS,
    generateTripDraft,
    syncTripToCalendar
};
