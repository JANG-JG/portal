/**
 * 🌤️ 이번 주말 나들이·맛집 AI 추천 & 금요일 자동 알림 스케줄러 서비스
 * - 날씨(Open-Meteo 7일 예보 + 기상청 폴백) + 가족 공유 캘린더(복호화) + outing.db 교차 분석
 * - HP17 로컬 LLM(OLLAMA_HOST) 오프라인 시 규칙 기반 자연어 브리핑으로 무중단 폴백
 */
const {
    OLLAMA_HOST,
    getChatModel,
    getBalancedModel,
    ensureModelSlot,
    isOllamaCircuitOpen,
    isOllamaFallbackForced
} = require('../aiModelRouter.service');
const { sendServerTelegram } = require('../telegramAlert.service');
const {
    dbRun,
    dbGet,
    dbAll,
    getOutingSetting,
    setOutingSetting,
    writeOutingLog
} = require('./outingDb.service');
const { discoverWeekendSuggestions } = require('./outingDiscovery.service');
const {
    getKstWeekendWindow,
    fetchWeekendWeather,
    fetchWeekendFamilyEvents,
    parseJsonSafe,
    selectWeekendCandidates
} = require('./outingRecommenderContext.service');

function buildFallbackBriefing(candidates, weather, calInfo) {
    const freeText = calInfo.freeDays.length === 2
        ? '토요일과 일요일 모두 가족 일정이 비어 있어 여유로워요.'
        : calInfo.freeDays.length === 1
            ? `${calInfo.freeDays[0]}에 별도 가족 일정이 없어 나들이하기 좋아요.`
            : '이번 주말에 기존 가족 일정이 있어 가까운 코스로 가볍게 다녀오기 좋아요.';

    const weatherText = weather && weather.preferIndoor
        ? '주말에 비나 눈 소식이 있어 실내 위주로 골라봤어요.'
        : '주말 날씨가 무난해 가족과 나들이·맛집 다녀오기 좋아요.';

    if (candidates.length === 0) {
        return `${weatherText} ${freeText} 오늘 뭐 하지 탭에서 우리 동네·근교 추천 장소를 둘러보고 1탭으로 찜해 보세요.`;
    }
    const names = candidates.map((c) => c.name).join(', ');
    const hasDiscovered = candidates.some((c) => c.is_discovered);
    const tail = hasDiscovered
        ? '내 찜과 근교 신규 추천 장소를 함께 골랐어요. 마음에 드는 곳은 바로 찜해 보세요!'
        : '가족 투표로 가고 싶은 곳을 골라보세요!';
    return `${weatherText} ${freeText} 이번 주 추천 후보는 ${names}입니다. ${tail}`;
}

async function generateAiBriefing(candidates, weather, calInfo) {
    if (!OLLAMA_HOST || candidates.length === 0) {
        return { briefing: buildFallbackBriefing(candidates, weather, calInfo), aiMode: 'fallback' };
    }

    const model = getChatModel() || getBalancedModel();
    const isE2b = /e2b/i.test(String(model || ''));
    const indoorMap = { indoor: '실내', outdoor: '야외', both: '실내·야외' };
    const satTxt = weather?.sat ? `토(${weather.sat.condition}, ${weather.sat.min}~${weather.sat.max}, 강수${weather.sat.rainProb}%)` : '토(예보없음)';
    const sunTxt = weather?.sun ? `일(${weather.sun.condition}, ${weather.sun.min}~${weather.sun.max}, 강수${weather.sun.rainProb}%)` : '일(예보없음)';
    const freeTxt = calInfo.freeDays.length ? calInfo.freeDays.join('·') : '양일 일정 있음';
    const listTxt = candidates.map((c, i) => `${i + 1}. ${c.name} (${c.category}, ${indoorMap[c.indoor_outdoor] || c.indoor_outdoor || '실내·야외'}, ${c.region || '지역미상'})`).join('\n');

    const prompt = [
        '한국어 가족 나들이 플래너 도우미로서 아래 주말 날씨, 빈 요일, 후보 3곳을 보고',
        '따뜻하고 자연스러운 2문장 한국어 주말 추천 멘트를 작성해 주세요. 마크다운/이모지 남발 없이 간결하게 작성하세요.',
        `- 날씨(${weather?.city || '우리 동네'}): ${satTxt}, ${sunTxt}`,
        `- 가족 일정 여유 요일: ${freeTxt}`,
        `- 후보:\n${listTxt}`
    ].join('\n');

    if (isOllamaFallbackForced() || isOllamaCircuitOpen()) {
        return { briefing: buildFallbackBriefing(candidates, weather, calInfo), aiMode: 'fallback' };
    }

    try {
        const slot = await ensureModelSlot(model);
        if (slot && (slot.offline || slot.forcedFallback)) {
            return { briefing: buildFallbackBriefing(candidates, weather, calInfo), aiMode: 'fallback' };
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 25000);
        const resp = await fetch(`${OLLAMA_HOST}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                stream: false,
                think: false,
                keep_alive: isE2b ? '24h' : '10m',
                messages: [
                    { role: 'system', content: '한국어 가족 나들이 플래너입니다. 자연스러운 평문 2문장만 출력하세요.' },
                    { role: 'user', content: prompt }
                ],
                options: { num_ctx: isE2b ? 8192 : 4096, temperature: 0.4, num_predict: 240 }
            }),
            signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const text = String(data?.message?.content || data?.response || '')
            .replace(/<think>[\s\S]*?<\/think>/gi, '')
            .replace(/\*\*/g, '')
            .replace(/[\r\n]+/g, ' ')
            .trim()
            .slice(0, 260);
        if (text.length >= 15) {
            return { briefing: text, aiMode: 'hp17_llm' };
        }
    } catch (_) {}

    return { briefing: buildFallbackBriefing(candidates, weather, calInfo), aiMode: 'fallback' };
}

async function hydrateWeeklyPick(row, currentUserId = '') {
    const candidateIds = parseJsonSafe(row.candidate_ids_json, []);
    const discoveredRaw = parseJsonSafe(row.discovered_candidates_json, []);
    const weather = parseJsonSafe(row.weather_json, {});
    const calInfo = parseJsonSafe(row.free_days_json, { freeDays: [], satEvents: [], sunEvents: [] });

    let candidates = [];
    if (candidateIds.length > 0) {
        const placeholders = candidateIds.map(() => '?').join(',');
        const places = await dbAll(
            `SELECT p.*,
                    (SELECT COUNT(*) FROM outing_votes v WHERE v.place_id = p.id AND v.week_key = ?) AS weekly_votes,
                    (SELECT COUNT(*) FROM outing_votes v WHERE v.place_id = p.id AND v.week_key = ? AND v.user_id = ?) AS user_weekly_voted
             FROM outing_places p
             WHERE p.id IN (${placeholders})`,
            [row.week_key, row.week_key, currentUserId || '', ...candidateIds]
        );
        const byId = new Map(places.map((p) => [p.id, p]));
        candidates = candidateIds
            .map((id) => byId.get(id))
            .filter(Boolean)
            .map((p) => ({
                id: p.id,
                name: p.name,
                category: p.category,
                status: p.status,
                region: p.region,
                address: p.address,
                indoor_outdoor: p.indoor_outdoor,
                tags: parseJsonSafe(p.tags_json, []),
                ai_summary: p.ai_summary,
                estimated_cost: p.estimated_cost || 0,
                weekly_votes: p.weekly_votes || 0,
                user_weekly_voted: Boolean(p.user_weekly_voted),
                is_discovered: false
            }));
    }

    // 부족 슬롯에 채워진 근교 신규 추천 후보 병합 (이미 찜한 이름이면 saved_place_id 연결)
    if (Array.isArray(discoveredRaw) && discoveredRaw.length > 0 && candidates.length < 3) {
        const savedRows = await dbAll('SELECT id, name FROM outing_places ORDER BY id DESC LIMIT 300');
        const savedByName = new Map(
            savedRows.map((s) => [String(s.name || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, ''), s.id])
        );
        for (const d of discoveredRaw) {
            if (candidates.length >= 3) break;
            if (!d || !d.name) continue;
            const norm = String(d.name).toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
            candidates.push({
                id: null,
                saved_place_id: savedByName.get(norm) || null,
                external_id: d.external_id || '',
                name: d.name,
                category: d.category || '나들이',
                status: 'discovered',
                region: d.region || '',
                address: d.address || '',
                lat: Number.isFinite(Number(d.lat)) ? Number(d.lat) : null,
                lng: Number.isFinite(Number(d.lng)) ? Number(d.lng) : null,
                indoor_outdoor: d.indoor_outdoor || 'both',
                tags: Array.isArray(d.hints) ? d.hints : [],
                ai_summary: d.ai_summary || '',
                thumbnail: d.thumbnail || '',
                distance_km: d.distance_km ?? null,
                drive_min: d.drive_min ?? null,
                kakao_url: d.kakao_url || '',
                naver_map_url: d.naver_map_url || '',
                naver_review_url: d.naver_review_url || '',
                weekly_votes: 0,
                user_weekly_voted: false,
                is_discovered: true
            });
        }
    }

    return {
        week_key: row.week_key,
        weekend_sat: row.weekend_sat,
        weekend_sun: row.weekend_sun,
        weather,
        calendar: calInfo,
        candidates,
        ai_briefing: row.ai_briefing || '',
        ai_mode: row.ai_mode || 'fallback',
        confirmed_place_id: row.confirmed_place_id || null,
        confirmed_date: row.confirmed_date || '',
        created_at: row.created_at
    };
}

/**
 * 이번 주말 추천 조회 또는 생성 (forceRefresh=true 시 재계산)
 */
async function getOrCreateWeekendRecommendation({ forceRefresh = false, actor = 'system', currentUserId = '' } = {}) {
    const startMs = Date.now();
    const { satDate, sunDate, weekKey } = getKstWeekendWindow();

    if (!forceRefresh) {
        const existing = await dbGet('SELECT * FROM outing_weekly_picks WHERE week_key = ?', [weekKey]);
        if (existing) {
            return hydrateWeeklyPick(existing, currentUserId);
        }
    }

    const [weather, calInfo, allPlaces] = await Promise.all([
        fetchWeekendWeather(satDate, sunDate),
        fetchWeekendFamilyEvents(satDate, sunDate),
        dbAll(`
            SELECT p.*,
                   (SELECT COUNT(*) FROM outing_votes v WHERE v.place_id = p.id AND v.week_key = '') AS vote_count
            FROM outing_places p
            ORDER BY p.id DESC
            LIMIT 100
        `)
    ]);

    const savedCandidates = selectWeekendCandidates(allPlaces, weather);
    let discoveredCandidates = [];
    if (savedCandidates.length < 3) {
        const excludeNames = allPlaces.map((p) => p.name);
        discoveredCandidates = await discoverWeekendSuggestions({
            preferIndoor: Boolean(weather && weather.preferIndoor),
            excludeNames,
            limit: 3 - savedCandidates.length
        });
    }
    const combinedCandidates = [...savedCandidates, ...discoveredCandidates];
    const { briefing, aiMode } = await generateAiBriefing(combinedCandidates, weather, calInfo);
    const candidateIds = savedCandidates.map((c) => c.id);

    await dbRun(
        `INSERT INTO outing_weekly_picks
         (week_key, weekend_sat, weekend_sun, weather_json, free_days_json, candidate_ids_json, discovered_candidates_json, ai_briefing, ai_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(week_key) DO UPDATE SET
            weekend_sat = excluded.weekend_sat,
            weekend_sun = excluded.weekend_sun,
            weather_json = excluded.weather_json,
            free_days_json = excluded.free_days_json,
            candidate_ids_json = excluded.candidate_ids_json,
            discovered_candidates_json = excluded.discovered_candidates_json,
            ai_briefing = excluded.ai_briefing,
            ai_mode = excluded.ai_mode,
            created_at = datetime('now', 'localtime')`,
        [
            weekKey,
            satDate,
            sunDate,
            JSON.stringify(weather),
            JSON.stringify(calInfo),
            JSON.stringify(candidateIds),
            JSON.stringify(discoveredCandidates),
            briefing,
            aiMode
        ]
    );

    writeOutingLog(
        'weekly_recommend',
        aiMode === 'hp17_llm' ? 'ok' : 'fallback',
        actor,
        `${weekKey} 저장 ${candidateIds.length}곳 + 신규 ${discoveredCandidates.length}곳 (${aiMode})`,
        Date.now() - startMs
    );

    const saved = await dbGet('SELECT * FROM outing_weekly_picks WHERE week_key = ?', [weekKey]);
    return hydrateWeeklyPick(saved, currentUserId);
}

/**
 * 금요일 저녁 자동 주말 추천 스케줄러 (1분 루틴에서 호출, 주 1회 중복 방지)
 */
async function checkAndDispatchWeeklyOuting(kstDateStr, kstTimeStr, sendBroadcastPush, sentHistoryCache) {
    try {
        const enabled = await getOutingSetting('weekly_recommend_enabled', '1');
        if (enabled !== '1') return;

        const targetDay = parseInt(await getOutingSetting('weekly_recommend_day', '5'), 10);
        const targetTime = (await getOutingSetting('weekly_recommend_time', '18:00')).trim();

        const dayNum = new Date(`${kstDateStr}T12:00:00+09:00`).getDay();
        if (dayNum !== targetDay || kstTimeStr !== targetTime) return;

        const { weekKey } = getKstWeekendWindow(kstDateStr);
        const cacheKey = `outing:weekly:${weekKey}`;
        if (sentHistoryCache && sentHistoryCache.has(cacheKey)) return;

        const lastSentKey = await getOutingSetting('last_weekly_push_key', '');
        if (lastSentKey === weekKey) {
            if (sentHistoryCache) sentHistoryCache.add(cacheKey);
            return;
        }

        if (sentHistoryCache) sentHistoryCache.add(cacheKey);
        await setOutingSetting('last_weekly_push_key', weekKey);

        const rec = await getOrCreateWeekendRecommendation({ forceRefresh: true, actor: 'scheduler' });
        if (!rec.candidates || rec.candidates.length === 0) return;

        const names = rec.candidates
            .map((c, idx) => `${idx + 1}. ${c.name} (${c.category}${c.is_discovered ? ' · ✨ 근교 추천' : ''})`)
            .join('\n');
        const satSummary = rec.weather?.sat ? `토 ${rec.weather.sat.icon}${rec.weather.sat.condition}` : '';
        const sunSummary = rec.weather?.sun ? `일 ${rec.weather.sun.icon}${rec.weather.sun.condition}` : '';
        const weatherLine = [satSummary, sunSummary].filter(Boolean).join(' / ');

        if (typeof sendBroadcastPush === 'function') {
            sendBroadcastPush({
                title: '🗺️ 이번 주말 나들이·맛집 추천 도착!',
                body: `${rec.candidates.map((c) => c.name).join(', ')} 중 가족 투표로 골라보세요.`,
                url: 'https://j-jg.cc/outing',
                type: 'outing_weekly',
                tag: `jg-outing-weekly-${weekKey}`
            });
        }

        const escHtml = (s) => String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');

        const tgText = [
            '🗺️ <b>이번 주말 나들이·맛집 추천</b>',
            weatherLine ? `🌤️ 날씨: ${escHtml(weatherLine)}` : '',
            '',
            escHtml(rec.ai_briefing),
            '',
            escHtml(names),
            '',
            '👉 <a href="https://j-jg.cc/outing">투표하고 가족 일정에 바로 등록하기</a>'
        ].filter(Boolean).join('\n');

        await sendServerTelegram(tgText, { parseMode: 'HTML' });
    } catch (err) {
        console.warn('⚠️ [OutingScheduler] 주간 추천 발송 오류:', err.message);
        writeOutingLog('weekly_push', 'error', 'scheduler', err.message);
    }
}

module.exports = {
    getKstWeekendWindow,
    getOrCreateWeekendRecommendation,
    checkAndDispatchWeeklyOuting
};
