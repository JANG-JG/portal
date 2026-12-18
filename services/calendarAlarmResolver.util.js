/**
 * 🕒 캘린더 절대/상대 알람 시각 해석 및 유효성 검증 유틸리티 (calendarAlarmResolver.util.js)
 * - [규칙 3] 500줄 이하 모듈화를 위해 calendarTimingParser.util.js에서 시각 계산·검증 로직 분리
 */

const ALARM_NOUN = '(?:알림|알람|리마인드|리마인더)';
const ALARM_VERB = '(?:보내|알려|울리|울려|띄워|설정|등록|잡아|바꿔|변경|수정|맞춰|옮겨|미뤄|당겨)';
const POLITE_END = '(?:줘|달라|주세요|해줘|해\\s*줘|해달라|해주세요|해\\s*주세요|줄래|바래|부탁해|주라|요)';
const TIME_EXPR = '(?:(?:오전|오후|저녁|아침|새벽|밤|낮)\\s*)?\\d{1,2}\\s*시(?:\\s*\\d{1,2}\\s*분|\\s*반)?|(?:[01]?\\d|2[0-3]):[0-5]\\d';
const EXPLICIT_DATE_EXPR = '(?:\\d{4}\\s*년\\s*)?\\d{1,2}\\s*월\\s*\\d{1,2}\\s*일|\\d{4}-\\d{1,2}-\\d{1,2}|\\b(?:1[0-2]|[1-9])\\/(?:[12]\\d|3[01]|[1-9])\\b';
const REL_TODAY_EXPR = '(?:오늘|내일|모레|글피)';
const REL_EVENT_EXPR = '(?:당일|전날|하루\\s*전|이틀\\s*전|\\d+\\s*일\\s*전)';
const REL_OFFSET_EXPR = '(?:정시|정각|반\\s*시간\\s*전|\\d+\\s*분\\s*전|(?:한|두|세|\\d+)\\s*시간\\s*전|(?:하루|이틀|\\d+\\s*일)\\s*전)';
const DATE_TIME_IN_CLAUSE = `(?:(?:${REL_EVENT_EXPR}|${REL_TODAY_EXPR}|${EXPLICIT_DATE_EXPR})\\s*(?:${TIME_EXPR})?|(?:${TIME_EXPR}))`;

function toKstNow(nowKst) {
    if (nowKst instanceof Date && !Number.isNaN(nowKst.getTime())) return nowKst;
    const now = new Date();
    return new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + (9 * 3600000));
}

function formatYmd(y, m, d) {
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addDaysToYmd(ymd, deltaDays) {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function parseYmdToUtcMin(ymd, hhmm = '00:00') {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    const [y, m, d] = ymd.split('-').map(Number);
    const [hh, mm] = (hhmm || '00:00').split(':').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d, hh || 0, mm || 0) / 60000);
}

function extractTimeFromClause(str) {
    if (!str) return null;
    const colon = str.match(/([01]?\d|2[0-3]):([0-5]\d)/);
    if (colon) {
        return { hour: parseInt(colon[1], 10), minute: parseInt(colon[2], 10) };
    }
    const hm = str.match(/(오전|오후|저녁|아침|새벽|밤|낮)?\s*(\d{1,2})\s*시(?![간명])(?:\s*(\d{1,2})\s*분(?!\s*전)|\s*(반))?/);
    if (!hm) return null;
    const period = hm[1] || '';
    let hour = parseInt(hm[2], 10);
    const minute = hm[3] ? parseInt(hm[3], 10) : (hm[4] ? 30 : 0);
    if ((period === '오후' || period === '저녁' || period === '밤') && hour < 12) hour += 12;
    else if (period === '낮' && hour >= 1 && hour <= 6) hour += 12;
    else if ((period === '오전' || period === '새벽' || period === '아침') && hour === 12) hour = 0;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return { hour, minute };
}

function resolveDateInAlarmClause(clause, eventDate, nowYmd) {
    const relEv = clause.match(/(당일|전날|하루\s*전|이틀\s*전|(\d+)\s*일\s*전)/);
    if (relEv) {
        let diffDays = 0;
        if (relEv[2]) diffDays = parseInt(relEv[2], 10) || 0;
        else if (/전날|하루\s*전/.test(relEv[1])) diffDays = 1;
        else if (/이틀\s*전/.test(relEv[1])) diffDays = 2;
        const base = eventDate || nowYmd;
        return { dateStr: addDaysToYmd(base, -diffDays), diffDaysFromEvent: eventDate ? diffDays : null, kind: 'rel_event' };
    }
    const relToday = clause.match(/(오늘|내일|모레|글피)/);
    if (relToday) {
        const offset = { '오늘': 0, '내일': 1, '모레': 2, '글피': 3 }[relToday[1]] || 0;
        const dateStr = addDaysToYmd(nowYmd, offset);
        const diffDays = eventDate ? Math.round((parseYmdToUtcMin(eventDate) - parseYmdToUtcMin(dateStr)) / 1440) : null;
        return { dateStr, diffDaysFromEvent: diffDays, kind: 'rel_today' };
    }
    const exp = clause.match(/(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일/) ||
                clause.match(/(\d{4})-(\d{1,2})-(\d{1,2})/) ||
                clause.match(/\b(1[0-2]|[1-9])\/([12]\d|3[01]|[1-9])\b/);
    if (exp) {
        const nowYear = parseInt(nowYmd.slice(0, 4), 10);
        const evYear = eventDate ? parseInt(eventDate.slice(0, 4), 10) : nowYear;
        const y = exp[1] && exp[1].length === 4 ? parseInt(exp[1], 10) : evYear;
        const m = parseInt(exp[2] || exp[1], 10);
        const d = parseInt(exp[3] || exp[2], 10);
        let dateStr = formatYmd(y, m, d);
        if (!exp[1] || exp[1].length !== 4) {
            const diffFromNow = Math.round((parseYmdToUtcMin(dateStr) - parseYmdToUtcMin(nowYmd)) / 1440);
            if (diffFromNow < -180) dateStr = formatYmd(y + 1, m, d);
        }
        return { dateStr, diffDaysFromEvent: null, kind: 'explicit_date' };
    }
    return { dateStr: eventDate || nowYmd, diffDaysFromEvent: 0, kind: 'time_only' };
}

function findAbsoluteAlarmClause(prompt) {
    const prefixRe = new RegExp(`${ALARM_NOUN}(?:은|을|이)?\\s*(${DATE_TIME_IN_CLAUSE})(?:\\s*(?:에|으로|로))?(?:\\s*${ALARM_VERB}?\\s*${POLITE_END}?)?`, 'i');
    const pm = prompt.match(prefixRe);
    if (pm && pm[1] && !/^(?:정시|정각)$/.test(pm[1].trim())) {
        return { full: pm[0], expr: pm[1].trim() };
    }
    const suffixRe = new RegExp(`(${DATE_TIME_IN_CLAUSE})\\s*(?:에|으로|로)?\\s*(?:${ALARM_NOUN}(?:을|은|이)?\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END}?|(?:알려|울려|울리게|보내|리마인드)\\s*(?:${ALARM_VERB}\\s*)?${POLITE_END})`, 'i');
    const sm = prompt.match(suffixRe);
    if (sm && sm[1]) {
        return { full: sm[0], expr: sm[1].trim() };
    }
    return null;
}

function parseOffsetMinutesSimple(timing) {
    const map = { '5m': 5, '10m': 10, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '3h': 180, '1d': 1440, '2d': 2880 };
    if (map[timing]) return map[timing];
    const m = String(timing).match(/^custom_([mhd]):(\d+)$/);
    if (!m) return 0;
    const val = parseInt(m[2], 10) || 0;
    return m[1] === 'm' ? val : (m[1] === 'h' ? val * 60 : val * 1440);
}

function validateAlarmTime(notifyTiming, { eventDate, eventTime, isAllDay, nowKst }) {
    if (!eventDate || !notifyTiming || notifyTiming === 'none' || notifyTiming === 'exact') {
        return { notifyTiming, adjusted: false, warning: '' };
    }
    const nowDt = toKstNow(nowKst);
    const nowMin = Math.floor(Date.UTC(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate(), nowDt.getHours(), nowDt.getMinutes()) / 60000);
    const eventEndMin = (!isAllDay && eventTime)
        ? parseYmdToUtcMin(eventDate, eventTime)
        : parseYmdToUtcMin(eventDate, '23:59');
    let alarmMin = null;

    if (notifyTiming.startsWith('at:')) {
        const m = notifyTiming.match(/^at:(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
        if (m) alarmMin = parseYmdToUtcMin(m[1], m[2]);
    } else if (notifyTiming.startsWith('allday:')) {
        const p = notifyTiming.split(':');
        const diff = parseInt(p[1], 10) || 0;
        alarmMin = parseYmdToUtcMin(addDaysToYmd(eventDate, -diff), `${p[2] || '09'}:${p[3] || '00'}`);
    } else {
        const off = parseOffsetMinutesSimple(notifyTiming);
        if (off > 0) {
            const baseMin = (!isAllDay && eventTime)
                ? parseYmdToUtcMin(eventDate, eventTime)
                : parseYmdToUtcMin(eventDate, '09:00');
            alarmMin = baseMin - off;
        }
    }

    if (alarmMin !== null && nowMin !== null && eventEndMin !== null && (alarmMin < nowMin || alarmMin > eventEndMin)) {
        return {
            notifyTiming: 'exact',
            adjusted: true,
            warning: '⚠️ 지정한 알람 시각이 이미 지났거나 일정 시작 이후여서 정시 알림으로 설정했어요.'
        };
    }
    return { notifyTiming, adjusted: false, warning: '' };
}

module.exports = {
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
};
