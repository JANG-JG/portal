const { db, assetDb, newsDb, portalDb } = require('./db');
const { getLiveWeatherData, getDefaultWeatherCity } = require('./weather.service');
const { getLiveMarketData, getKoreanStockName, enrichAssetsWithQuotes } = require('./market.service');
const { getCurrentCpuPercent, getRealMemoryInfo, getSecondaryServerStatus, getDiskUsage } = require('./systemMonitor.service');
const { decryptMemoText } = require('./crypto.service');
const { calculateReservationOpenDate, classifyBloodPressure } = require('./bloodClassifier.util');
const { generateDailyBriefing } = require('./dailyBriefing.service');
const { getTodayCalendarEvents } = require('./calendarSummary.service');
const { getWikiSummary, fetchProactiveWikiTip } = require('./wikiSummary.service');
const { getAlbumSummary } = require('./albumSummary.service');
const { getTopNewsIssues } = require('./newsHeadline.service');
const { fetchAssetEvents } = require('./calendar/providers/asset.provider');
const { fetchOutingContext, fetchStudyContext } = require('./ai/aiOutingStudyContext.service');
const { isServiceAllowed } = require('./moduleRegistry.service');

// KST (Asia/Seoul) 기준 현재 또는 오프셋 시각 문자열 생성 헬퍼 (YYYY-MM-DD HH:mm:ss)
function getKstDateTimeString(offsetMinutes = 0) {
    const d = new Date(Date.now() + offsetMinutes * 60 * 1000);
    const kstFormatter = new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false
    });
    const parts = kstFormatter.formatToParts(d);
    const getPart = (type) => parts.find(p => p.type === type)?.value || '';
    return `${getPart('year')}-${getPart('month')}-${getPart('day')} ${getPart('hour')}:${getPart('minute')}:${getPart('second')}`;
}

// 요약 데이터 캐시 상태
let summaryCache = null;
let summaryCacheTime = 0;
let isRefreshingSummary = false;

function invalidateSummaryCache() {
    summaryCache = null;
    summaryCacheTime = 0;
}

async function buildSummaryData() {
    const todayKst = getKstDateTimeString().slice(0, 10);

    function calcDDay(targetDateStr) {
        if (!targetDateStr || targetDateStr === '-') return null;
        try {
            const cleanDate = targetDateStr.slice(0, 10);
            const target = new Date(cleanDate + 'T00:00:00+09:00');
            const today = new Date(todayKst + 'T00:00:00+09:00');
            if (isNaN(target.getTime()) || isNaN(today.getTime())) return null;
            const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
            if (diffDays === 0) return 'D-Day';
            if (diffDays > 0) return `D-${diffDays}`;
            return `D+${Math.abs(diffDays)}`;
        } catch (e) {
            return null;
        }
    }

    // 1) 혈압 최근 측정치 Promise
    const bloodPromise = new Promise((resolve) => {
        db.get('SELECT systolic, diastolic, pulse, measured_at FROM records WHERE systolic IS NOT NULL ORDER BY measured_at DESC LIMIT 1', (err, row) => {
            if (err || !row) return resolve(null);
            const sys = Number(row.systolic);
            const dia = Number(row.diastolic);
            const grade = classifyBloodPressure(sys, dia) || {
                key: 'normal', label: '정상 혈압 🟢', name: '정상 혈압',
                desc: '수축기 120 미만 그리고 이완기 80 미만', color: '#059669', badgeClass: 'bp-badge-normal'
            };
            const isToday = row.measured_at ? row.measured_at.startsWith(todayKst) : false;
            resolve({ systolic: sys, diastolic: dia, pulse: row.pulse, measured_at: row.measured_at, is_today_measured: isToday, grade });
        });
    });

    // 2) 최근 투약 일시 및 오늘 복약 완료 여부 Promise (records + health_medication_logs 통합)
    const medicationPromise = new Promise((resolve) => {
        const latestMedSql = `
            SELECT medication_time FROM (
                SELECT medication_time FROM records
                WHERE medication_time IS NOT NULL AND medication_time != ''
                UNION ALL
                SELECT strftime('%Y-%m-%dT%H:%M', l.taken_at) AS medication_time
                FROM health_medication_logs l
                LEFT JOIN health_medications m ON m.id = l.medication_id
                WHERE l.status = 'taken'
                  AND l.taken_at IS NOT NULL
                  AND m.is_bp_related = 1
                  AND (m.target_label IS NULL OR m.target_label = '' OR m.target_label = '본인')
            ) ORDER BY medication_time DESC LIMIT 1
        `;
        const todayMedSql = `
            SELECT 1 FROM (
                SELECT 1 FROM records WHERE substr(medication_time, 1, 10) = ?
                UNION ALL
                SELECT 1 FROM health_medication_logs l
                LEFT JOIN health_medications m ON m.id = l.medication_id
                WHERE l.log_date = ? AND l.status = 'taken'
                  AND m.is_bp_related = 1
                  AND (m.target_label IS NULL OR m.target_label = '' OR m.target_label = '본인')
            ) LIMIT 1
        `;
        db.get(latestMedSql, (err, row) => {
            db.get(todayMedSql, [todayKst, todayKst], (tErr, todayRow) => {
                const isTodayTaken = !!todayRow;
                resolve({
                    medication_time: row ? row.medication_time : null,
                    is_today_taken: isTodayTaken
                });
            });
        });
    });

    // 3) 병원 진료 및 남은 약 수량 Promise
    const hospitalPromise = new Promise((resolve) => {
        const hospitalQuery = `
            SELECT 
                MIN(visit_date) as first_visit,
                MAX(visit_date) as last_visit,
                SUM(prescription_days) as total_prescribed
            FROM hospital_visits
        `;
        db.get(hospitalQuery, [], (hErr, visitSummary) => {
            if (hErr || !visitSummary || !visitSummary.first_visit) {
                return resolve(null);
            }

            db.get('SELECT * FROM hospital_visits ORDER BY visit_date DESC LIMIT 1', [], (lvErr, lastVisit) => {
                if (lvErr || !lastVisit) return resolve(null);

                const medQuery = `
                    SELECT COUNT(DISTINCT substr(measured_at, 1, 10)) as total_taken 
                    FROM records 
                    WHERE substr(measured_at, 1, 10) >= ? 
                      AND medication_time IS NOT NULL 
                      AND length(medication_time) > 5
                `;
                db.get(medQuery, [visitSummary.first_visit], (mErr, medResult) => {
                    const totalTaken = medResult ? medResult.total_taken : 0;
                    const totalPrescribed = visitSummary.total_prescribed || 0;
                    const remainingPills = Math.max(0, totalPrescribed - totalTaken);

                    const today = new Date();
                    const predictedVisit = new Date(today);
                    predictedVisit.setDate(today.getDate() + remainingPills - 3);

                    const predictedVisitStr = predictedVisit.toISOString().split('T')[0];
                    const nextVisitDate = lastVisit.next_visit_date || predictedVisitStr;
                    const reservationOpenDate = calculateReservationOpenDate(nextVisitDate);

                    resolve({
                        hospitalName: lastVisit.hospital_name || '',
                        lastVisitDate: lastVisit.visit_date,
                        nextVisitDate: lastVisit.next_visit_date || null,
                        predictedVisitDate: predictedVisitStr,
                        displayNextVisit: lastVisit.next_visit_date ? lastVisit.next_visit_date : `${predictedVisitStr} (예상)`,
                        remainingPills: remainingPills,
                        reservationOpenDate: reservationOpenDate,
                        prescriptionDays: lastVisit.prescription_days || 0,
                        nextVisitDDay: calcDDay(nextVisitDate),
                        reservationOpenDDay: calcDDay(reservationOpenDate)
                    });
                });
            });
        });
    });

    // 3-1) 최근 메모 3건 및 메모 총 개수 Promise (AES-256-GCM 복호화 적용)
    const memoPromise = new Promise((resolve) => {
        portalDb.all("SELECT id, user_id, title, category, updated_at, is_pinned FROM user_memos ORDER BY is_pinned DESC, updated_at DESC LIMIT 3", [], (err, rows) => {
            const decRows = (rows || []).map(r => ({
                id: r.id,
                title: decryptMemoText(r.title, r.user_id),
                category: r.category,
                updated_at: r.updated_at,
                is_pinned: r.is_pinned
            }));
            portalDb.get("SELECT COUNT(*) as cnt FROM user_memos", [], (cErr, cRow) => {
                resolve({
                    recent: decRows,
                    totalCount: cRow ? cRow.cnt : decRows.length
                });
            });
        });
    });

    // 4) 자산 보유 종목 Promise (실시간 시세 및 환율 반영)
    const assetsPromise = new Promise((resolve) => {
        assetDb.all('SELECT id, account_id, symbol, full_name, quantity, avg_price, currency FROM assets WHERE quantity > 0 ORDER BY id DESC', async (err, rows) => {
            try {
                const result = await enrichAssetsWithQuotes(rows || []);
                resolve(result);
            } catch (e) {
                resolve({ enrichedAssets: rows || [], exchangeRate: 1350.0 });
            }
        });
    });

    // 5) 실시간 날씨 Promise
    const weatherPromise = getLiveWeatherData();

    // 6) 뉴스 추천 기사 Promise
    const newsPromise = new Promise((resolve) => {
        newsDb.all("SELECT id, name FROM categories WHERE is_active = 1 AND name != '속보' ORDER BY id ASC", [], async (cErr, categories) => {
            if (cErr || !categories || categories.length === 0) {
                newsDb.all("SELECT id, title, link, media_name, category_name, published_at, image_url, summary FROM news_articles WHERE category_name != '속보' AND title NOT LIKE '%[속보]%' ORDER BY id DESC LIMIT 5", [], (aErr, fallbackRows) => {
                    resolve(fallbackRows || []);
                });
                return;
            }

            try {
                const articlePromises = categories.map(cat => {
                    return new Promise(innerResolve => {
                        newsDb.get(
                            'SELECT id, title, link, media_name, category_name, published_at, image_url, summary FROM news_articles WHERE category_name = ? AND title NOT LIKE "%[속보]%" AND title NOT LIKE "%(속보)%" ORDER BY id DESC LIMIT 1',
                            [cat.name],
                            (err, row) => innerResolve(row || null)
                        );
                    });
                });

                const results = (await Promise.all(articlePromises)).filter(Boolean);
                resolve(results);
            } catch (e) {
                resolve([]);
            }
        });
    });

    // 6-1) 실시간 속보 기사 Promise
    const breakingThreshold = getKstDateTimeString(-60).slice(0, 16);
    const breakingPromise = new Promise((resolve) => {
        newsDb.all(
            `SELECT id, title, link, media_name, published_at, image_url, summary 
             FROM news_articles 
             WHERE (category_name = '속보' OR title LIKE '%[속보]%' OR title LIKE '%(속보)%') 
               AND (
                 CASE 
                   WHEN published_at IS NOT NULL AND published_at != '' AND length(published_at) >= 16 
                   THEN substr(published_at, 1, 16) 
                   ELSE substr(created_at, 1, 16) 
                 END
               ) >= ? 
             ORDER BY id DESC LIMIT 8`,
            [breakingThreshold],
            (bErr, rows) => resolve(rows || [])
        );
    });

    // 7) 실시간 시장 지표 Promise
    const marketPromise = getLiveMarketData();

    // 8) 오늘 캘린더 일정 Promise (portal.db 기반 복호화 조회)
    const calendarPromise = getTodayCalendarEvents(1, true).catch(() => []);

    const maxAssetDate = new Date(Date.now() + 7 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    const assetSchedulePromise = fetchAssetEvents({ isAdmin: true })
        .then((events) => (Array.isArray(events) ? events.filter((e) => e.date >= todayKst && e.date <= maxAssetDate).slice(0, 4) : []))
        .catch(() => []);
    const studyBriefingPromise = fetchStudyContext({ role: 'admin', username: 'system' }).catch(() => null);
    const outingBriefingPromise = fetchOutingContext({ role: 'admin', username: 'system' }).catch(() => null);

    const [
        blood,
        medication,
        hospital,
        memoData,
        assetQuoteResult,
        weather,
        newsRecommendation,
        breakingArticles,
        marketData,
        todayEvents,
        wikiData,
        albumData,
        topIssues,
        assetSchedule,
        studySummary,
        outingSummary
    ] = await Promise.all([
        bloodPromise,
        medicationPromise,
        hospitalPromise,
        memoPromise,
        assetsPromise,
        weatherPromise,
        newsPromise,
        breakingPromise,
        marketPromise,
        calendarPromise,
        getWikiSummary(),
        getAlbumSummary(),
        getTopNewsIssues(todayKst, 5).catch(() => []),
        assetSchedulePromise,
        studyBriefingPromise,
        outingBriefingPromise
    ]);

    const enrichedAssets = (assetQuoteResult && assetQuoteResult.enrichedAssets) ? assetQuoteResult.enrichedAssets : [];
    const currentRate = (assetQuoteResult && assetQuoteResult.exchangeRate) ? assetQuoteResult.exchangeRate : 1350.0;

    const assetMap = new Map();
    let totalUsd = 0;

    for (const a of enrichedAssets) {
        const curPrice = (typeof a.currentPrice === 'number' && a.currentPrice > 0) ? a.currentPrice : a.avg_price;
        const curVal = a.quantity * curPrice;
        const costVal = a.quantity * a.avg_price;
        const isUsd = (a.currency || '').toUpperCase() === 'USD';

        const curValKrw = isUsd ? (curVal * currentRate) : curVal;
        const costValKrw = isUsd ? (costVal * currentRate) : costVal;

        if (isUsd) {
            totalUsd += curVal;
        } else {
            totalUsd += (curVal / currentRate);
        }

        const sym = a.symbol.trim();
        const korName = getKoreanStockName(sym, a.full_name);
        const existing = assetMap.get(sym) || {
            symbol: sym,
            name: korName,
            quantity: 0,
            total: 0,
            costTotal: 0
        };
        existing.quantity += a.quantity;
        existing.total += curValKrw;
        existing.costTotal += costValKrw;
        assetMap.set(sym, existing);
    }

    const totalKrw = Math.round(totalUsd * currentRate);

    const sortedAssets = Array.from(assetMap.values())
        .filter(item => item.total > 0)
        .sort((a, b) => b.total - a.total);

    const assetItems = sortedAssets.map((item) => {
        const profitPct = item.costTotal > 0 ? ((item.total - item.costTotal) / item.costTotal) * 100 : 0;
        const diffStr = profitPct.toFixed(1);
        const isUp = profitPct >= 0;
        return {
            symbol: item.symbol,
            name: item.name,
            quantity: item.quantity,
            formattedTotal: '₩' + Math.round(item.total).toLocaleString(),
            diffPercent: (isUp ? '+' : '') + diffStr + '%',
            direction: isUp ? 'up' : 'down'
        };
    });

    // 5) 주서버 & 구형 노트북 보조서버 인프라 메트릭 취합
    let primaryCpu = '0.0%';
    let primaryRam = '44.7%';
    let primaryDisk = '42% (26.8GB / 64.0GB)';
    let primaryNet = '정상 (온라인)';

    let secondaryCpu = '대기 중';
    let secondaryRam = '대기 중';
    let secondaryDisk = '2.1% (9.6GB / 456GB)';
    let secondaryNet = '백업 대기 (새벽 04:00)';
    let secondaryTemp = '38.5°C';
    let secondaryStatus = {
        online: false
    };

    try {
        primaryCpu = (typeof getCurrentCpuPercent === 'function' ? getCurrentCpuPercent() : '0.0') + '%';
        const memInfo = typeof getRealMemoryInfo === 'function' ? getRealMemoryInfo() : null;
        if (memInfo && memInfo.percent) {
            primaryRam = memInfo.percent;
        }
        if (typeof getDiskUsage === 'function') {
            const diskInfo = await getDiskUsage();
            if (diskInfo && diskInfo.total !== '0 GB') {
                primaryDisk = `${diskInfo.percent} (${diskInfo.used} / ${diskInfo.total})`;
            }
        }
        primaryNet = '정상 (온라인)';

        if (typeof getSecondaryServerStatus === 'function') {
            const secInfo = await getSecondaryServerStatus();
            if (secInfo) {
                secondaryStatus.online = !!secInfo.online;
                if (secInfo.online) {
                    secondaryCpu = (secInfo.cpu && secInfo.cpu.percent) ? secInfo.cpu.percent : '1.2%';
                    secondaryRam = (secInfo.memory && secInfo.memory.percent) ? secInfo.memory.percent : '17.2%';
                    if (secInfo.disk && secInfo.disk.total) {
                        secondaryDisk = `${secInfo.disk.percent} (${secInfo.disk.used} / ${secInfo.disk.total})`;
                    }
                    secondaryNet = '정상 (온라인)';
                    secondaryTemp = (secInfo.cpu && secInfo.cpu.temp) ? secInfo.cpu.temp : '38.5°C';
                } else {
                    secondaryCpu = '대기 중';
                    secondaryRam = '대기 중';
                    if (secInfo.disk && secInfo.disk.total) {
                        secondaryDisk = `${secInfo.disk.percent} (${secInfo.disk.used} / ${secInfo.disk.total})`;
                    }
                    secondaryNet = '백업 대기 (새벽 04:00)';
                    secondaryTemp = (secInfo.cpu && secInfo.cpu.temp && secInfo.cpu.temp !== '대기 중') ? secInfo.cpu.temp : '38.5°C';
                }
            }
        }
    } catch (e) {}

    return {
        success: true,
        blood: blood || null,
        medication: medication || null,
        hospital: hospital || null,
        memo: memoData || null,
        weather: weather || null,
        asset: {
            totalKrw: '₩' + totalKrw.toLocaleString(),
            count: enrichedAssets.length,
            items: assetItems
        },
        news: {
            market: marketData,
            recommendedArticles: newsRecommendation,
            topIssues: topIssues || [],
            breakingArticles: breakingArticles || []
        },
        system: {
            primary: {
                name: '주서버 (갤럭시 노트 9)',
                cpu: primaryCpu,
                ram: primaryRam,
                disk: primaryDisk,
                network: primaryNet,
                status: 'online',
                statusText: '상시 가동'
            },
            secondary: {
                name: '보조서버 (구형 노트북)',
                cpu: secondaryCpu,
                ram: secondaryRam,
                disk: secondaryDisk,
                network: secondaryNet,
                temp: secondaryTemp,
                status: secondaryStatus.online ? 'online' : 'standby',
                statusText: secondaryStatus.online ? '정상 가동' : '백업 대기'
            }
        },
        todayEvents: todayEvents || [],
        wiki: wikiData || null,
        album: albumData || null,
        assetSchedule: assetSchedule || [],
        studySummary: studySummary || null,
        outingSummary: outingSummary || null
    };
}

async function refreshSummaryInBackground() {
    if (isRefreshingSummary) return;
    isRefreshingSummary = true;
    try {
        const freshData = await buildSummaryData();
        summaryCache = freshData;
        summaryCacheTime = Date.now();
    } catch (e) {
        console.error('백그라운드 요약 데이터 갱신 오류:', e);
    } finally {
        isRefreshingSummary = false;
    }
}

async function attachUserWeather(baseSummary, reqUser) {
    if (!baseSummary) return baseSummary;
    const username = reqUser ? reqUser.username : 'admin';
    let userCity = null;
    try {
        const userRow = await new Promise((resUser) => {
            db.get("SELECT weather_city FROM users WHERE username = ?", [username], (uErr, row) => resUser(row || null));
        });
        if (userRow && userRow.weather_city && userRow.weather_city.trim()) {
            userCity = userRow.weather_city.trim();
        }
    } catch (e) {}

    if (!userCity) {
        userCity = await getDefaultWeatherCity();
    }

    const userWeather = await getLiveWeatherData(userCity);
    const result = {
        ...baseSummary,
        user_city: userCity,
        weather: userWeather || baseSummary.weather
    };

    // 🛡️ 혈압·복약·자산은 관리자 전용 기능 -> 비관리자 요청 시 데이터 원천 차단
    const isAdminUserRole = Boolean(reqUser && reqUser.role === 'admin');
    if (!isAdminUserRole) {
        result.blood = null;
        result.medication = null;
        result.hospital = null;
        result.asset = null;
        result.assetSchedule = null;
    }
    if (!reqUser || reqUser.role === 'kid' || (!isAdminUserRole && !isServiceAllowed(reqUser, 'study'))) {
        result.studySummary = null;
    }
    if (!reqUser || (!isAdminUserRole && !isServiceAllowed(reqUser, 'outing'))) {
        result.outingSummary = null;
    }

    // 💡 날씨 맞춤형 위키 생활 팁 보강
    if (result.wiki && !result.wiki.proactiveTip) {
        try {
            result.wiki.proactiveTip = await fetchProactiveWikiTip(result.weather);
        } catch (_) {}
    }

    // 📅 사용자 맞춤형 오늘 캘린더 일정 조회 (portal.db 복호화 반영)
    const userRole = reqUser ? reqUser.role : 'admin';
    const userName = (reqUser && (reqUser.nickname || reqUser.username)) ? (reqUser.nickname || reqUser.username) : '가족';
    const userId = reqUser ? reqUser.id : 1;
    const isAdmin = (userRole === 'admin');
    const userTodayEvents = await getTodayCalendarEvents(userId, isAdmin).catch(() => baseSummary.todayEvents || []);
    result.todayEvents = userTodayEvents;

    // 🌅 능동형 스마트 데일리 브리핑 객체 생성 및 첨부
    result.briefing = generateDailyBriefing({
        summary: result,
        todayEvents: userTodayEvents,
        userRole,
        userName
    });

    return result;
}

async function getPortalSummary(reqUser) {
    const now = Date.now();

    // 1. 60초 이내 신선한 캐시: 0ms 즉시 반환
    if (summaryCache && (now - summaryCacheTime < 60 * 1000)) {
        return await attachUserWeather(summaryCache, reqUser);
    }

    // 2. 만료되었지만 기존 캐시가 있음: 0ms 즉시 반환하고 백그라운드에서 조용히 갱신 (SWR)
    if (summaryCache) {
        refreshSummaryInBackground();
        return await attachUserWeather(summaryCache, reqUser);
    }

    // 3. 서버 시작 후 최초 1회 요청 시
    const resultData = await buildSummaryData();
    summaryCache = resultData;
    summaryCacheTime = now;
    return await attachUserWeather(resultData, reqUser);
}

module.exports = {
    getKstDateTimeString,
    buildSummaryData,
    getPortalSummary,
    invalidateSummaryCache
};
