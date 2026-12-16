/**
 * 🛠️ JG 통합 검색 - 즉시 응답 생활 도구 스마트 위젯 서비스 (smartQuickTools.service.js)
 * - 세계 시간 & 시차 (IANA 타임존 기반 DST 자동 반영)
 * - 날짜·한국 공휴일·D-Day 계산
 * - 생활 변환 확장 (요리 계량, 데이터 용량, 색상 코드 HEX/RGB/HSL)
 * - 로또 최신 회차 당첨번호 (동행복권 공개 API)
 * - 빠른 어학사전·번역 (공개 사전/번역 API + 캐시)
 */

const axios = require('axios');

const WORLD_CITIES = [
    { keys: ['서울', '한국', 'seoul'], name: '서울 (대한민국)', tz: 'Asia/Seoul' },
    { keys: ['도쿄', '일본', 'tokyo', '오사카', '후쿠오카', '삿포로'], name: '도쿄 (일본)', tz: 'Asia/Tokyo' },
    { keys: ['베이징', '상하이', '중국', 'beijing', 'shanghai'], name: '베이징 (중국)', tz: 'Asia/Shanghai' },
    { keys: ['홍콩', 'hongkong', 'hong kong'], name: '홍콩', tz: 'Asia/Hong_Kong' },
    { keys: ['타이베이', '대만', 'taipei'], name: '타이베이 (대만)', tz: 'Asia/Taipei' },
    { keys: ['방콕', '태국', 'bangkok'], name: '방콕 (태국)', tz: 'Asia/Bangkok' },
    { keys: ['싱가포르', 'singapore'], name: '싱가포르', tz: 'Asia/Singapore' },
    { keys: ['하노이', '호치민', '베트남', '다낭', 'hanoi'], name: '하노이 (베트남)', tz: 'Asia/Ho_Chi_Minh' },
    { keys: ['마닐라', '필리핀', '세부', 'manila'], name: '마닐라 (필리핀)', tz: 'Asia/Manila' },
    { keys: ['발리', '자카르타', '인도네시아'], name: '자카르타 (인도네시아)', tz: 'Asia/Jakarta' },
    { keys: ['시드니', '멜버른', '호주', 'sydney'], name: '시드니 (호주)', tz: 'Australia/Sydney' },
    { keys: ['오클랜드', '뉴질랜드', 'auckland'], name: '오클랜드 (뉴질랜드)', tz: 'Pacific/Auckland' },
    { keys: ['런던', '영국', 'london'], name: '런던 (영국)', tz: 'Europe/London' },
    { keys: ['파리', '프랑스', 'paris'], name: '파리 (프랑스)', tz: 'Europe/Paris' },
    { keys: ['베를린', '프랑크푸르트', '독일', 'berlin'], name: '베를린 (독일)', tz: 'Europe/Berlin' },
    { keys: ['로마', '밀라노', '이탈리아', 'rome'], name: '로마 (이탈리아)', tz: 'Europe/Rome' },
    { keys: ['마드리드', '바르셀로나', '스페인', 'madrid'], name: '마드리드 (스페인)', tz: 'Europe/Madrid' },
    { keys: ['취리히', '스위스', 'zurich'], name: '취리히 (스위스)', tz: 'Europe/Zurich' },
    { keys: ['암스테르담', '네덜란드', 'amsterdam'], name: '암스테르담 (네덜란드)', tz: 'Europe/Amsterdam' },
    { keys: ['두바이', '아랍에미리트', 'dubai'], name: '두바이 (UAE)', tz: 'Asia/Dubai' },
    { keys: ['이스탄불', '튀르키예', '터키', 'istanbul'], name: '이스탄불 (튀르키예)', tz: 'Europe/Istanbul' },
    { keys: ['뉴욕', '워싱턴', '보스턴', '미국 동부', 'new york', 'nyc'], name: '뉴욕 (미국 동부)', tz: 'America/New_York' },
    { keys: ['시카고', '댈러스', 'chicago'], name: '시카고 (미국 중부)', tz: 'America/Chicago' },
    { keys: ['로스앤젤레스', 'la', '엘에이', '샌프란시스코', '시애틀', '라스베이거스', '미국 서부'], name: '로스앤젤레스 (미국 서부)', tz: 'America/Los_Angeles' },
    { keys: ['하와이', '호놀룰루', 'hawaii'], name: '호놀룰루 (하와이)', tz: 'Pacific/Honolulu' },
    { keys: ['괌', 'guam'], name: '괌', tz: 'Pacific/Guam' },
    { keys: ['토론토', '캐나다', 'toronto'], name: '토론토 (캐나다)', tz: 'America/Toronto' },
    { keys: ['밴쿠버', 'vancouver'], name: '밴쿠버 (캐나다)', tz: 'America/Vancouver' },
    { keys: ['델리', '인도', 'delhi'], name: '뉴델리 (인도)', tz: 'Asia/Kolkata' }
];

const KR_HOLIDAYS = [
    { date: '2026-01-01', name: '신정' },
    { date: '2026-02-16', name: '설날 연휴' },
    { date: '2026-02-17', name: '설날' },
    { date: '2026-02-18', name: '설날 연휴' },
    { date: '2026-03-01', name: '삼일절' },
    { date: '2026-03-02', name: '삼일절 대체공휴일' },
    { date: '2026-05-05', name: '어린이날' },
    { date: '2026-05-24', name: '부처님오신날' },
    { date: '2026-05-25', name: '부처님오신날 대체공휴일' },
    { date: '2026-06-03', name: '전국동시지방선거' },
    { date: '2026-06-06', name: '현충일' },
    { date: '2026-08-15', name: '광복절' },
    { date: '2026-08-17', name: '광복절 대체공휴일' },
    { date: '2026-09-24', name: '추석 연휴' },
    { date: '2026-09-25', name: '추석' },
    { date: '2026-09-26', name: '추석 연휴' },
    { date: '2026-10-03', name: '개천절' },
    { date: '2026-10-05', name: '개천절 대체공휴일' },
    { date: '2026-10-09', name: '한글날' },
    { date: '2026-12-25', name: '성탄절 (크리스마스)' },
    { date: '2027-01-01', name: '신정' },
    { date: '2027-02-06', name: '설날 연휴' },
    { date: '2027-02-07', name: '설날' },
    { date: '2027-02-08', name: '설날 연휴' },
    { date: '2027-02-09', name: '설날 대체공휴일' },
    { date: '2027-03-01', name: '삼일절' },
    { date: '2027-05-05', name: '어린이날' },
    { date: '2027-05-13', name: '부처님오신날' },
    { date: '2027-06-06', name: '현충일' },
    { date: '2027-08-15', name: '광복절' },
    { date: '2027-09-14', name: '추석 연휴' },
    { date: '2027-09-15', name: '추석' },
    { date: '2027-09-16', name: '추석 연휴' },
    { date: '2027-10-03', name: '개천절' },
    { date: '2027-10-09', name: '한글날' },
    { date: '2027-12-25', name: '성탄절 (크리스마스)' }
];

const lottoCache = { ts: 0, data: null };
const LOTTO_TTL_MS = 10 * 60 * 1000;
const dictCache = new Map();
const DICT_TTL_MS = 10 * 60 * 1000;

function getTzOffsetMinutes(date, timeZone) {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            timeZoneName: 'shortOffset'
        }).formatToParts(date);
        const tzText = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+0';
        const m = tzText.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
        if (!m) return 0;
        const sign = m[1] === '-' ? -1 : 1;
        return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || '0', 10));
    } catch (_) {
        return 0;
    }
}

function getKstTodayIso() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    return `${y}-${m}-${d}`;
}

function diffDaysIso(fromIso, toIso) {
    const a = Date.parse(`${fromIso}T00:00:00Z`);
    const b = Date.parse(`${toIso}T00:00:00Z`);
    return Math.round((b - a) / 86400000);
}

function formatKstDateKo(iso) {
    const d = new Date(`${iso}T00:00:00+09:00`);
    return d.toLocaleDateString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'short'
    });
}

function resolveWorldTimeWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!/(시간|몇\s*시|시차|현지\s*시각|현재\s*시각)/i.test(q)) return null;
    const lower = q.toLowerCase();
    const city = WORLD_CITIES.find((c) => c.keys.some((k) => lower.includes(k)));
    if (!city) return null;

    const now = new Date();
    const localTime = now.toLocaleTimeString('ko-KR', {
        timeZone: city.tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
    const localDate = now.toLocaleDateString('ko-KR', {
        timeZone: city.tz,
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'short'
    });
    const seoulTime = now.toLocaleTimeString('ko-KR', {
        timeZone: 'Asia/Seoul',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });

    const diffMin = getTzOffsetMinutes(now, city.tz) - getTzOffsetMinutes(now, 'Asia/Seoul');
    const diffHours = diffMin / 60;
    let diffLabel = '한국과 시차 없음';
    if (diffHours > 0) diffLabel = `한국보다 ${diffHours}시간 빠름`;
    else if (diffHours < 0) diffLabel = `한국보다 ${Math.abs(diffHours)}시간 느림`;

    return {
        type: 'worldTime',
        data: {
            city: city.name,
            timeZone: city.tz,
            localTime,
            localDate,
            seoulTime,
            diffLabel
        }
    };
}

function resolveDateHolidayWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    const todayIso = getKstTodayIso();
    const todayYear = parseInt(todayIso.slice(0, 4), 10);

    // 1) "오늘부터 100일 뒤 / 30일 전"
    const relMatch = q.match(/(?:오늘(?:부터)?\s*)?(\d{1,4})\s*일\s*(뒤|후|전)/);
    if (relMatch) {
        const days = parseInt(relMatch[1], 10);
        const dir = relMatch[2] === '전' ? -1 : 1;
        const targetMs = Date.parse(`${todayIso}T00:00:00Z`) + dir * days * 86400000;
        const targetIso = new Date(targetMs).toISOString().slice(0, 10);
        return {
            type: 'dateCalc',
            data: {
                mode: 'offset',
                title: `오늘 기준 ${days}일 ${relMatch[2]}`,
                highlight: formatKstDateKo(targetIso),
                subtitle: `기준일: ${formatKstDateKo(todayIso)}`,
                badge: dir > 0 ? `D+${days}` : `${days}일 전`
            }
        };
    }

    // 2) 특정 날짜 D-Day ("2026-12-25 디데이", "2026년 12월 25일 며칠")
    const dateMatch = q.match(/(20\d{2})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})일?/);
    if (dateMatch && /(디데이|d-?day|며칠|남았|지난|까지|부터)/i.test(q)) {
        const iso = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
        const diff = diffDaysIso(todayIso, iso);
        const badge = diff === 0 ? 'D-Day (오늘)' : diff > 0 ? `D-${diff}` : `D+${Math.abs(diff)}`;
        return {
            type: 'dateCalc',
            data: {
                mode: 'dday',
                title: `${formatKstDateKo(iso)} 까지`,
                highlight: badge,
                subtitle: diff > 0 ? `오늘부터 ${diff}일 남았습니다.` : diff === 0 ? '바로 오늘입니다!' : `${Math.abs(diff)}일 지났습니다.`,
                badge
            }
        };
    }

    // 3) 주요 명절·기념일 D-Day ("추석 며칠 남았어", "크리스마스 디데이")
    const namedTargets = [
        { re: /설날/, name: '설날' },
        { re: /어린이날/, name: '어린이날' },
        { re: /광복절/, name: '광복절' },
        { re: /추석/, name: '추석' },
        { re: /한글날/, name: '한글날' },
        { re: /크리스마스|성탄절/, name: '성탄절 (크리스마스)' },
        { re: /새해|신정/, name: '신정' }
    ];
    if (/(며칠|디데이|d-?day|언제|남았)/i.test(q)) {
        const hit = namedTargets.find((t) => t.re.test(q));
        if (hit) {
            const upcoming = KR_HOLIDAYS.find((h) => h.name === hit.name && h.date >= todayIso);
            if (upcoming) {
                const diff = diffDaysIso(todayIso, upcoming.date);
                const badge = diff === 0 ? 'D-Day' : `D-${diff}`;
                return {
                    type: 'dateCalc',
                    data: {
                        mode: 'dday',
                        title: `다가오는 ${upcoming.name}`,
                        highlight: `${formatKstDateKo(upcoming.date)}`,
                        subtitle: diff === 0 ? '오늘입니다!' : `오늘부터 ${diff}일 남았습니다.`,
                        badge
                    }
                };
            }
        }
    }

    // 4) 공휴일 목록 ("2026 공휴일", "올해 공휴일", "다음 공휴일")
    if (/공휴일|빨간날|휴일/.test(q)) {
        const yearMatch = q.match(/(202[67])/);
        const targetYear = yearMatch ? parseInt(yearMatch[1], 10) : (/내년/.test(q) ? todayYear + 1 : todayYear);
        const list = KR_HOLIDAYS
            .filter((h) => h.date.startsWith(String(targetYear)) && (yearMatch || /내년/.test(q) || h.date >= todayIso))
            .slice(0, 8)
            .map((h) => {
                const diff = diffDaysIso(todayIso, h.date);
                return {
                    name: h.name,
                    dateKo: formatKstDateKo(h.date),
                    dday: diff === 0 ? '오늘' : diff > 0 ? `D-${diff}` : `지남`
                };
            });
        if (list.length > 0) {
            const nextUp = list.find((h) => h.dday !== '지남') || list[0];
            return {
                type: 'dateCalc',
                data: {
                    mode: 'holidays',
                    title: `${targetYear}년 주요 공휴일`,
                    highlight: nextUp.dday !== '지남' ? `다음 휴일: ${nextUp.name} (${nextUp.dday})` : `${targetYear}년 공휴일 목록`,
                    items: list
                }
            };
        }
    }

    return null;
}

function rgbToHsl(r, g, b) {
    const rn = r / 255; const gn = g / 255; const bn = b / 255;
    const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
    let h = 0; let s = 0; const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
        else if (max === gn) h = ((bn - rn) / d + 2);
        else h = ((rn - gn) / d + 4);
        h /= 6;
    }
    return `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

function resolveExtendedUnitOrColor(rawQuery) {
    const q = String(rawQuery || '').trim();

    // 1) 색상 코드 (#HEX 또는 rgb(r,g,b))
    const hexMatch = q.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
        let hex = hexMatch[1].toUpperCase();
        if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        return {
            type: 'colorCode',
            data: {
                hex: `#${hex}`,
                rgb: `rgb(${r}, ${g}, ${b})`,
                hsl: rgbToHsl(r, g, b)
            }
        };
    }

    // 2) 요리 계량 (큰술, 작은술, 컵, 온스)
    const cookMatch = q.match(/^(\d+(?:\.\d+)?)\s*(큰술|스푼|tbsp|작은술|티스푼|tsp|컵|cup|온스|oz)(?=\s|$|[가-힣?])/i);
    if (cookMatch) {
        const val = parseFloat(cookMatch[1]);
        const u = cookMatch[2].toLowerCase();
        if (u === '큰술' || u === '스푼' || u === 'tbsp') {
            return { type: 'unit', data: { from: `${val} 큰술 (tbsp)`, to: `${(val * 15).toFixed(1)} ml`, category: '요리 계량' } };
        }
        if (u === '작은술' || u === '티스푼' || u === 'tsp') {
            return { type: 'unit', data: { from: `${val} 작은술 (tsp)`, to: `${(val * 5).toFixed(1)} ml`, category: '요리 계량' } };
        }
        if (u === '컵' || u === 'cup') {
            return { type: 'unit', data: { from: `${val} 컵 (한국 기준)`, to: `${(val * 200).toFixed(0)} ml`, category: '요리 계량' } };
        }
        if (u === '온스' || u === 'oz') {
            return { type: 'unit', data: { from: `${val} oz`, to: `${(val * 28.3495).toFixed(2)} g`, category: '무게·요리 계량' } };
        }
    }

    // 3) 데이터 용량 (KB, MB, GB, TB)
    const dataMatch = q.match(/^(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb)(?=\s|$|[가-힣?])/i);
    if (dataMatch) {
        const val = parseFloat(dataMatch[1]);
        const u = dataMatch[2].toUpperCase();
        if (u === 'TB') return { type: 'unit', data: { from: `${val} TB`, to: `${(val * 1024).toLocaleString()} GB`, category: '데이터 용량' } };
        if (u === 'GB') return { type: 'unit', data: { from: `${val} GB`, to: `${(val * 1024).toLocaleString()} MB (${(val / 1024).toFixed(3)} TB)`, category: '데이터 용량' } };
        if (u === 'MB') return { type: 'unit', data: { from: `${val} MB`, to: `${(val * 1024).toLocaleString()} KB (${(val / 1024).toFixed(3)} GB)`, category: '데이터 용량' } };
        if (u === 'KB') return { type: 'unit', data: { from: `${val} KB`, to: `${(val / 1024).toFixed(3)} MB`, category: '데이터 용량' } };
    }

    return null;
}

async function resolveLottoWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!/(로또|lotto)/i.test(q)) return null;

    const roundMatch = q.match(/(\d{3,4})\s*회/);
    const reqRound = roundMatch ? parseInt(roundMatch[1], 10) : null;

    if (!reqRound && lottoCache.data && Date.now() - lottoCache.ts < LOTTO_TTL_MS) {
        return { type: 'lotto', data: lottoCache.data };
    }

    try {
        const res = await axios.get('https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do', {
            params: { srchLtEpsd: reqRound ? String(reqRound) : 'all' },
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 3500
        });
        const list = Array.isArray(res.data?.data?.list) ? res.data.data.list : [];
        if (!list.length) return null;
        const row = reqRound
            ? (list.find((it) => Number(it.ltEpsd) === reqRound) || list[list.length - 1])
            : list[list.length - 1];
        if (!row || !row.tm1WnNo) return null;

        const ymd = String(row.ltRflYmd || '');
        const dateFmt = ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : ymd;
        const data = {
            round: Number(row.ltEpsd),
            date: dateFmt,
            numbers: [row.tm1WnNo, row.tm2WnNo, row.tm3WnNo, row.tm4WnNo, row.tm5WnNo, row.tm6WnNo].map(Number),
            bonus: Number(row.bnsWnNo),
            firstWinAmount: Number(row.rnk1WnAmt || 0),
            firstWinners: Number(row.rnk1WnNope || 0)
        };
        if (!reqRound) {
            lottoCache.ts = Date.now();
            lottoCache.data = data;
        }
        return { type: 'lotto', data };
    } catch (_) {
        return null;
    }
}

async function resolveDictionaryWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    let word = '';
    let direction = ''; // 'en2ko' | 'ko2en'

    const enMeaning = q.match(/^([a-zA-Z][a-zA-Z\s-]{1,28})\s*(?:뜻|의미|번역|한글로)$/);
    const koToEn = q.match(/^(?:영어(?:로)?\s+)?([가-힣\s]{1,20})\s*(?:영어로|영어\s*뜻|영어\s*단어)$/)
        || q.match(/^영어(?:로)?\s+([가-힣\s]{1,20})$/);

    if (enMeaning) {
        word = enMeaning[1].trim();
        direction = 'en2ko';
    } else if (koToEn) {
        word = koToEn[1].trim();
        direction = 'ko2en';
    } else {
        return null;
    }

    const cacheKey = `${direction}::${word.toLowerCase()}`;
    const cached = dictCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < DICT_TTL_MS) {
        return { type: 'dictionary', data: cached.data };
    }

    try {
        const langpair = direction === 'en2ko' ? 'en|ko' : 'ko|en';
        const transRes = await axios.get('https://api.mymemory.translated.net/get', {
            params: { q: word, langpair },
            timeout: 2500
        });
        const translated = String(transRes.data?.responseData?.translatedText || '').trim();
        let phonetic = '';
        let definitions = [];

        if (direction === 'en2ko' && !word.includes(' ')) {
            const dictRes = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
                timeout: 2200
            }).catch(() => null);
            const entry = Array.isArray(dictRes?.data) ? dictRes.data[0] : null;
            if (entry) {
                phonetic = entry.phonetic || (entry.phonetics || []).find((p) => p.text)?.text || '';
                (entry.meanings || []).slice(0, 2).forEach((m) => {
                    const def = m.definitions?.[0];
                    if (def?.definition) {
                        definitions.push({
                            pos: m.partOfSpeech || '',
                            text: def.definition,
                            example: def.example || ''
                        });
                    }
                });
            }
        }

        if (!translated && definitions.length === 0) return null;
        const data = {
            word,
            direction,
            translated,
            phonetic,
            definitions
        };
        dictCache.set(cacheKey, { ts: Date.now(), data });
        return { type: 'dictionary', data };
    } catch (_) {
        return null;
    }
}

async function resolveQuickToolsWidget(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q || q.length > 60) return null;

    const extUnit = resolveExtendedUnitOrColor(q);
    if (extUnit) return extUnit;

    const worldTime = resolveWorldTimeWidget(q);
    if (worldTime) return worldTime;

    const dateCalc = resolveDateHolidayWidget(q);
    if (dateCalc) return dateCalc;

    const lotto = await resolveLottoWidget(q);
    if (lotto) return lotto;

    const dict = await resolveDictionaryWidget(q);
    if (dict) return dict;

    return null;
}

module.exports = {
    resolveQuickToolsWidget
};
