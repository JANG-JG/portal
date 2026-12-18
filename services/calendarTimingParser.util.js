/**
 * 🔔 캘린더 알림 시점 자연어 파서 및 표시 유틸리티 (calendarTimingParser.util.js)
 * - [핵심 역할] 자연어 명령에서 알림 시점(정시/N분 전/N시간 전/종일·절대 맞춤시각) 파싱 및 제목 정제
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const {
    ALARM_NOUN,
    ALARM_VERB,
    POLITE_END,
    TIME_EXPR,
    EXPLICIT_DATE_EXPR,
    REL_TODAY_EXPR,
    REL_EVENT_EXPR,
    REL_OFFSET_EXPR,
    DATE_TIME_IN_CLAUSE,
    toKstNow,
    formatYmd,
    extractTimeFromClause,
    resolveDateInAlarmClause,
    findAbsoluteAlarmClause,
    validateAlarmTime
} = require('./calendarAlarmResolver.util');

/**
 * 🕒 자연어 프롬프트에서 알림 시점(notifyTiming)과 유효성 검사 결과를 통합 추출
 */
function resolveNotifyTimingFromPrompt(prompt, opts = {}) {
    if (!prompt || typeof prompt !== 'string') {
        return { notifyTiming: 'exact', explicit: false, adjusted: false, warning: '', clause: '' };
    }
    const { eventDate = '', eventTime = '', isAllDay = false, nowKst = null } = opts;
    const nowDt = toKstNow(nowKst);
    const nowYmd = formatYmd(nowDt.getFullYear(), nowDt.getMonth() + 1, nowDt.getDate());

    // 0. 알림/알람 끄기 / 해제
    if (new RegExp(`${ALARM_NOUN}\\s*(?:은|을|이)?\\s*(?:없|끄|꺼|해제|안\\s*울리게|없이|빼고)`, 'i').test(prompt)) {
        return { notifyTiming: 'none', explicit: true, adjusted: false, warning: '', clause: '' };
    }

    // 1. 정시 / 정각 알림
    if (/(?:정시|정각)(?:에|으로)?\s*(?:알림|알람|알려|울려|보내|리마인드)?/i.test(prompt)) {
        return { notifyTiming: 'exact', explicit: true, adjusted: false, warning: '', clause: '' };
    }

    // 2. 상대 오프셋 우선 검사 (N분 전, 반시간 전, N시간 전)
    if (/반\s*시간\s*전/.test(prompt)) {
        return { ...validateAlarmTime('30m', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    const minMatch = prompt.match(/(\d+)\s*분\s*전/);
    if (minMatch) {
        const m = parseInt(minMatch[1], 10);
        const code = [5, 10, 15, 30].includes(m) ? `${m}m` : `custom_m:${m}`;
        return { ...validateAlarmTime(code, { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    if (/(?:한|1)\s*시간\s*전/.test(prompt)) {
        return { ...validateAlarmTime('1h', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    if (/(?:두|2)\s*시간\s*전/.test(prompt)) {
        return { ...validateAlarmTime('2h', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    if (/(?:세|3)\s*시간\s*전/.test(prompt)) {
        return { ...validateAlarmTime('3h', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    const hrMatch = prompt.match(/(\d+)\s*시간\s*전/);
    if (hrMatch) {
        const h = parseInt(hrMatch[1], 10);
        const code = [1, 2, 3].includes(h) ? `${h}h` : `custom_h:${h}`;
        return { ...validateAlarmTime(code, { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }

    // 3. 절대 시각 / 날짜+시각 알람 절 파싱
    const absClause = findAbsoluteAlarmClause(prompt);
    if (absClause) {
        const parsedTime = extractTimeFromClause(absClause.expr);
        const dateInfo = resolveDateInAlarmClause(absClause.expr, eventDate, nowYmd);
        if (parsedTime || dateInfo.kind === 'explicit_date') {
            const hh = String(parsedTime ? parsedTime.hour : 9).padStart(2, '0');
            const mm = String(parsedTime ? parsedTime.minute : 0).padStart(2, '0');
            let code;
            if (isAllDay && (dateInfo.kind === 'rel_event' || dateInfo.kind === 'rel_today' || dateInfo.kind === 'time_only') &&
                dateInfo.diffDaysFromEvent !== null && dateInfo.diffDaysFromEvent >= 0 && dateInfo.diffDaysFromEvent <= 2) {
                code = `allday:${dateInfo.diffDaysFromEvent}d:${hh}:${mm}`;
            } else {
                code = `at:${dateInfo.dateStr}T${hh}:${mm}`;
            }
            return { ...validateAlarmTime(code, { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: absClause.full };
        }
    }

    // 4. 일 단위 상대 알림 (하루 전, 전날, 이틀 전, N일 전)
    if (new RegExp(`(?:하루|1일|전날)\\s*전?`).test(prompt) && new RegExp(`(?:${ALARM_NOUN}|알려|울리|등록|잡아|설정|보내|바꿔|변경)`).test(prompt)) {
        return { ...validateAlarmTime('1d', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    if (/(?:이틀|2일)\s*전/.test(prompt)) {
        return { ...validateAlarmTime('2d', { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }
    const dayMatch = prompt.match(/(\d+)\s*일\s*전/);
    if (dayMatch) {
        const d = parseInt(dayMatch[1], 10);
        const code = d === 1 ? '1d' : (d === 2 ? '2d' : `custom_d:${d}`);
        return { ...validateAlarmTime(code, { eventDate, eventTime, isAllDay, nowKst: nowDt }), explicit: true, clause: '' };
    }

    const hasKeyword = new RegExp(`${ALARM_NOUN}`, 'i').test(prompt);
    return { notifyTiming: 'exact', explicit: hasKeyword, adjusted: false, warning: '', clause: '' };
}

/**
 * 🕒 자연어 프롬프트에서 알림 시점(notifyTiming) 추출 (기존 시그니처 하위 호환)
 */
function parseNotifyTimingFromPrompt(prompt, isAllDay = false) {
    return resolveNotifyTimingFromPrompt(prompt, { isAllDay }).notifyTiming;
}

/**
 * 🏷️ 알림 시점 코드(timing)를 일상 친화적 한국어 라벨로 변환
 */
function getNotifyTimingDisplay(timing) {
    if (!timing || timing === 'exact') return '정시 알림 🔔';
    if (timing === 'none') return '알림 없음 🔕';
    if (timing === '5m') return '5분 전 알림 🔔';
    if (timing === '10m') return '10분 전 알림 🔔';
    if (timing === '15m') return '15분 전 알림 🔔';
    if (timing === '30m') return '30분 전 알림 🔔';
    if (timing === '1h' || timing === '1hour_before') return '1시간 전 알림 🔔';
    if (timing === '2h') return '2시간 전 알림 🔔';
    if (timing === '3h') return '3시간 전 알림 🔔';
    if (timing === '1d') return '1일 전 알림 🔔';
    if (timing === '2d') return '2일 전 알림 🔔';

    const customMatch = String(timing).match(/^custom_([mhd]):(\d+)$/);
    if (customMatch) {
        const unit = customMatch[1];
        const val = customMatch[2];
        if (unit === 'm') return `${val}분 전 맞춤 알림 🔔`;
        if (unit === 'h') return `${val}시간 전 맞춤 알림 🔔`;
        if (unit === 'd') return `${val}일 전 맞춤 알림 🔔`;
    }

    if (String(timing).startsWith('allday:')) {
        const parts = timing.split(':');
        const days = parseInt(parts[1], 10) || 0;
        const time = `${parts[2] || '09'}:${parts[3] || '00'}`;
        const dayLabel = days === 0 ? '당일' : `${days}일 전`;
        return `${dayLabel} ${time} 맞춤 알림 🔔`;
    }

    const atMatch = String(timing).match(/^at:\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})$/);
    if (atMatch) {
        return `${Number(atMatch[1])}월 ${Number(atMatch[2])}일 ${atMatch[3]} 맞춤 알림 🔔`;
    }

    return `${timing} 알림 🔔`;
}

function hasAnyDateOrTimeToken(text) {
    if (!text) return false;
    return /(?:오늘|내일|모레|글피|\d+\s*일\s*(?:뒤|후)|(?:이번|다음)\s*주?\s*[월화수목금토일]요일|(?:\d{4}\s*년\s*)?\d{1,2}\s*월\s*\d{1,2}\s*일|\d{4}-\d{1,2}-\d{1,2}|\b(?:1[0-2]|[1-9])\/(?:[12]\d|3[01]|[1-9])\b|(?:[01]?\d|2[0-3]):[0-5]\d|(?:오전|오후|저녁|아침|새벽|밤|낮)?\s*\d{1,2}\s*시(?![간명]))/.test(text);
}

/**
 * 🧹 일정 프롬프트에서 알림/알람 관련 문구 완전 제거
 */
function stripNotifyTimingPatterns(text) {
    if (!text || typeof text !== 'string') return '';
    let res = text;

    // 1. 날짜/오프셋이 반드시 뒤따르는 접두 알림/알람 절 ("알람 내일 오전 9시에 보내줘", "알림 2시간 전에 보내줘")
    res = res.replace(new RegExp(`${ALARM_NOUN}(?:은|을|이)?\\s*(?:${REL_OFFSET_EXPR}|${DATE_TIME_IN_CLAUSE})(?:\\s*(?:에|으로|로))?\\s*(?:${ALARM_VERB})?\\s*${POLITE_END}?`, 'gi'), ' ');

    // 2. 상대 오프셋/일정 기준일 접미 절 ("전날 저녁 8시에 알람", "1시간 전에 알람 보내줘", "반시간 전에 알려줘")
    res = res.replace(new RegExp(`${REL_EVENT_EXPR}\\s*(?:${TIME_EXPR})?\\s*(?:에|으로|로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?|알려|울리게|울려|보내)?\\s*(?:${ALARM_VERB})?\\s*${POLITE_END}?`, 'gi'), ' ');
    res = res.replace(new RegExp(`${REL_OFFSET_EXPR}\\s*(?:에|으로|로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?|알려|울리게|울려|보내)?\\s*(?:${ALARM_VERB})?\\s*${POLITE_END}?`, 'gi'), ' ');

    // 3. 오늘/내일/명시날짜/시각 접미 절 (남은 문장에 다른 날짜·시각이 있을 때만 전체 제거, 없으면 키워드만 제거)
    const suffixAbsRe = new RegExp(`(?:(?:${REL_TODAY_EXPR}|${EXPLICIT_DATE_EXPR})\\s*(?:${TIME_EXPR})?|(?:${TIME_EXPR}))\\s*(?:에|으로|로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END}?|(?:알려|울려|울리게|보내|리마인드)\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END})`, 'gi');
    res = res.replace(suffixAbsRe, (match, offset, full) => {
        const candidate = `${full.slice(0, offset)} ${full.slice(offset + match.length)}`;
        if (hasAnyDateOrTimeToken(candidate)) return ' ';
        return match.replace(new RegExp(`(?:에|으로|로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END}?|(?:알려|울려|울리게|보내|리마인드)\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END})`, 'gi'), ' ');
    });

    // 4. 단순 알림/알람 요청 및 해제 잔여 문구
    res = res.replace(new RegExp(`${ALARM_NOUN}\\s*(?:은|을|이)?\\s*(?:없|끄|꺼|해제|끄기|안\\s*울리게|없이|빼고)\\s*${POLITE_END}?`, 'gi'), ' ');
    res = res.replace(new RegExp(`${ALARM_NOUN}\\s*(?:은|을|이)?\\s*(?:${ALARM_VERB})?\\s*${POLITE_END}?`, 'gi'), ' ');
    res = res.replace(/(?:정시|정각)(?:에|으로)?\s*/gi, ' ');
    res = res.replace(/\s*(?:보내\s*줘|보내\s*주세요|보내\s*달라|보내\s*줄래|보내\s*주라|보내)\s*$/gi, ' ');

    return res.replace(/^[,\s]+|[,\s]+$/g, '').replace(/\s*,\s*$/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * 🔍 조회 가드(isQueryOrRecommend)용 알림/알람 요청 문구만 안전 제거
 */
function stripAlarmQueryPhrases(prompt) {
    if (!prompt || typeof prompt !== 'string') return '';
    return prompt
        .replace(new RegExp(`(?:${REL_OFFSET_EXPR}|${DATE_TIME_IN_CLAUSE})\\s*(?:에|으로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?\\s*)?(?:알려|보내|울려)\\s*${POLITE_END}`, 'gi'), ' ')
        .replace(new RegExp(`${ALARM_NOUN}(?:은|을|이)?\\s*(?:${REL_OFFSET_EXPR}|${DATE_TIME_IN_CLAUSE})?\\s*(?:에|으로)?\\s*(?:보내|알려|울려|설정|등록)\\s*${POLITE_END}?`, 'gi'), ' ');
}

/**
 * 🔔 프롬프트에 알림/알람 예약 동사가 포함되어 있는지 판별
 */
function hasAlarmRequestPhrase(prompt) {
    if (!prompt || typeof prompt !== 'string') return false;
    return new RegExp(`(?:${REL_OFFSET_EXPR}|${DATE_TIME_IN_CLAUSE})\\s*(?:에|으로)?\\s*(?:알려|${ALARM_NOUN}|보내|울려)`, 'i').test(prompt) ||
           new RegExp(`${ALARM_NOUN}(?:은|을|이)?\\s*(?:${REL_OFFSET_EXPR}|${DATE_TIME_IN_CLAUSE})?\\s*(?:에|으로)?\\s*(?:${ALARM_VERB}|꺼|끄|해제|없이)`, 'i').test(prompt) ||
           new RegExp(`${ALARM_NOUN}\\s*(?:보내|알려|울려|설정|꺼|끄|없)`, 'i').test(prompt);
}

/**
 * 🕒 날짜/시간 토큰 패턴 제거 (장소 추출 정확도 향상용)
 */
function removeDateTimePatterns(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일|\d{1,2}\/\d{1,2}|\d{4}-\d{1,2}-\d{1,2}|\d+\s*일\s*(?:뒤|후)/gi, ' ')
        .replace(/(?:오늘|내일|모레|글피|이번\s*주|다음\s*주|[월화수목금토일]요일)/gi, ' ')
        .replace(/(?:at|시간)?\s*([01]?\d|2[0-3]):([0-5]\d)/gi, ' ')
        .replace(/(?:오전|오후|저녁|아침|새벽|밤)?\s*\d{1,2}\s*시(?![간명])(?:\s*\d{1,2}\s*분(?!\s*전)|반)?/gi, ' ')
        .replace(/\s+/g, ' ');
}

/**
 * 📍 장소명 후보 문자열 정제
 */
function cleanLocationCandidate(loc) {
    if (!loc) return '';
    let l = removeDateTimePatterns(loc);
    l = l.replace(/^[,\s.:;~-]+|[,\s.:;~-]+$/g, '')
         .replace(/^(?:에|은|는|이|가|을|를)\s+/gi, '')
         .replace(/\s*(?:에서)$/gi, '')
         .trim();
    return l;
}

/**
 * 📍 장소(Location) 및 메모(Memo) 분리 추출
 * @param {string} text 
 * @returns {{ location: string, note: string, combinedMemo: string, textWithoutMemo: string }}
 */
function extractLocationAndMemo(text) {
    if (!text || typeof text !== 'string') return { location: '', note: '', combinedMemo: '', textWithoutMemo: '' };

    let cleanedText = text;
    let location = '';
    let note = '';

    // 1. 명시적 메모/준비물/비고/참석자/내용 추출
    const memoPrefixMatch = cleanedText.match(/(?:메모|내용|준비물|참석자|비고|참고)\s*[:：]\s*([^\n,]+)/i);
    if (memoPrefixMatch) {
        note = memoPrefixMatch[0].trim();
        cleanedText = cleanedText.replace(memoPrefixMatch[0], ' ');
    }

    // 2. 명시적 장소/위치 접두사 추출 (예: "장소: 판교 카카오아지트", "위치: 강남역 11번 출구")
    const locPrefixMatch = cleanedText.match(/(?:장소|위치)\s*[:：]\s*([^\n,]+)/i);
    if (locPrefixMatch) {
        let locRaw = locPrefixMatch[1].trim();
        const eventBoundary = locRaw.match(/^(.*?(?:역|출구|점|센터|빌딩|타워|아지트|사옥|본사|병원|치과|카페|스벅|스타벅스|룸|회의실|식당|호텔|홀|관|캠퍼스|도서관|아울렛|매장|지점|학교))\s+(미팅|회의|보고|모임|약속|진료|식사|점심|저녁|세미나|워크숍|파티|행사.*)$/i);
        if (eventBoundary) {
            locRaw = eventBoundary[1].trim();
            cleanedText = cleanedText.replace(locPrefixMatch[0], ` ${eventBoundary[2]} `);
        } else {
            cleanedText = cleanedText.replace(locPrefixMatch[0], ' ');
        }
        location = cleanLocationCandidate(locRaw);
    }

    // 3. '~에서', '~서', '~앞에서', '~근처에서', '~맞은편에서' 자연어 장소 추출
    if (!location) {
        const textForLocSearch = removeDateTimePatterns(cleanedText);
        const locRegex = /([가-힣a-zA-Z0-9_\-\(\)·\s]{1,30}?)(?:\s*(?:앞|근처|주변|맞은편|인근|입구|출구))?\s*(?:에서|서\b)/g;
        let match;
        while ((match = locRegex.exec(textForLocSearch)) !== null) {
            const rawCandidate = match[0].trim();
            const candidate = cleanLocationCandidate(match[1]);

            // 시스템 키워드, 시간, 조사, 대명사 배제
            if (/^(?:캘린더|일정|스케줄|앱|여기|거기|어디|밖|내용|등록|추가|잡아|예약)$/.test(candidate)) continue;
            if (!candidate || candidate.length < 2) continue;

            location = cleanLocationCandidate(rawCandidate);
            const escapedPattern = rawCandidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
            cleanedText = cleanedText.replace(new RegExp(escapedPattern, 'g'), ' ');
            break;
        }
    }

    // 4. 최종 조합 메모 생성
    const memoParts = [];
    if (location) memoParts.push(`장소: ${location}`);
    if (note) memoParts.push(note);
    const combinedMemo = memoParts.join('\n');

    return {
        location,
        note,
        combinedMemo,
        textWithoutMemo: cleanedText
    };
}

/**
 * ✂️ 사용자 발화에서 일정 제목을 깔끔하게 추출/정제
 */
function cleanCalendarTitle(prompt) {
    if (!prompt || typeof prompt !== 'string') return '새로운 일정';
    let t = stripNotifyTimingPatterns(prompt);

    // 장소 및 메모 부분 분리/제거
    const extracted = extractLocationAndMemo(t);
    t = extracted.textWithoutMemo;

    t = t
        .replace(/\s*(?:을|를)?\s*(?:확인하고\s*)?(?:등록|추가|잡아|넣어|적어|기록|저장|예약)\s*(?:해줘|해\s*주세요|해주세요|줄래|바래|요|부탁(?:해|드립니다)?|할래)?/gi, '')
        .replace(/\s*(?:을|를)?\s*(?:잡아줘|넣어줘|적어줘|기록해줘|저장해줘|등록해줘|추가해줘|예약해줘)/gi, '')
        .replace(/(?:해줘|해\s*주세요|해주세요|줄래|바래|부탁해|부탁드립니다|보내줘|보내주세요|보내달라|보내|줘)\s*$/gi, '')
        .replace(/(?:개인\s*(?:용|으로)?|가족\s*(?:공유|용)?|공유)\s*(?:캘린더|스케줄|일정)(?:에|으로|을|를)?/gi, '')
        .replace(/(?:캘린더|스케줄|일정)(?:에|으로|을|를)?/gi, '')
        .replace(/(?:^|\s)(?:개인으로|가족으로|비공개로|나만\s*보게|개인용|개인)(?=\s|$)/gi, ' ')
        .replace(/(?:오늘|내일|모레|글피|이번\s*주|다음\s*주|[월화수목금토일]요일)/gi, '')
        .replace(/(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일|\d{1,2}\/\d{1,2}|\d{4}-\d{1,2}-\d{1,2}|\d+\s*일\s*(?:뒤|후)/gi, '')
        .replace(/(?:at|시간)?\s*([01]?\d|2[0-3]):([0-5]\d)/gi, '')
        .replace(/(?:오전|오후|저녁|아침|새벽|밤)?\s*\d{1,2}\s*시(?![간명])(?:\s*\d{1,2}\s*분(?!\s*전)|반)?/gi, '')
        .replace(/^[,\s.:;~-]+|[,\s.:;~-]+$/g, '').trim()
        .replace(/^(?:에|으로|은|는|이|가|을|를|좀|새로|새로운|내용은)\s+/gi, '')
        .replace(/\s+(?:을|를|은|는|이|가|에|으로|좀)$/gi, '')
        .replace(/^[,\s.:;~-]+|[,\s.:;~-]+$/g, '').trim();

    if (!t || t.length < 2) {
        if (extracted.location) return extracted.location;
        return '새로운 일정';
    }

    return t;
}

/**
 * 🧩 일정 자연어에서 제목, 메모(장소 포함), 알림 시점을 원스톱 파싱
 */
function parseCalendarDetails(prompt, isAllDayOrOpts = false) {
    const opts = typeof isAllDayOrOpts === 'object' && isAllDayOrOpts !== null
        ? isAllDayOrOpts
        : { isAllDay: Boolean(isAllDayOrOpts) };
    const resolved = resolveNotifyTimingFromPrompt(prompt, opts);
    const timingStripped = stripNotifyTimingPatterns(prompt);
    const { location, combinedMemo } = extractLocationAndMemo(timingStripped);
    const title = cleanCalendarTitle(prompt);

    return {
        title,
        memo: combinedMemo,
        location,
        notifyTiming: resolved.notifyTiming,
        alarmWarning: resolved.warning,
        alarmAdjusted: resolved.adjusted,
        alarmExplicit: resolved.explicit
    };
}

module.exports = {
    parseNotifyTimingFromPrompt,
    resolveNotifyTimingFromPrompt,
    getNotifyTimingDisplay,
    stripNotifyTimingPatterns,
    stripAlarmQueryPhrases,
    hasAlarmRequestPhrase,
    extractLocationAndMemo,
    cleanCalendarTitle,
    parseCalendarDetails
};
