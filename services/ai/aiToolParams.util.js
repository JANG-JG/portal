/**
 * 🎯 JG 포털 AI 비서 - 도구 파라미터 스마트 추출 유틸 (aiToolParams.util.js)
 * - 질문 문장에서 검색어(위키·앨범·메모·클립·뉴스)와 일정 날짜 범위(오늘·내일·주말·이번달·M월D일) 추출
 * - [규칙 3] 500줄 이하 모듈화
 */

function formatYmdKst(dateObj) {
    return dateObj.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function getKstBaseDate() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc + (9 * 60 * 60000));
}

function addDays(base, days) {
    const d = new Date(base);
    d.setDate(d.getDate() + days);
    return d;
}

/**
 * 📅 일정 조회용 시작/종료 날짜 범위 추출
 */
function extractCalendarDateRange(prompt) {
    const text = String(prompt || '').trim();
    const base = getKstBaseDate();
    const y = base.getFullYear();
    const m = base.getMonth();

    // 1. 명시적 YYYY-MM-DD 또는 M월 D일
    const isoMatch = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
        const ymd = `${isoMatch[1]}-${String(isoMatch[2]).padStart(2, '0')}-${String(isoMatch[3]).padStart(2, '0')}`;
        return { startDate: ymd, endDate: ymd };
    }
    const mdMatch = text.match(/(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (mdMatch) {
        const year = mdMatch[1] ? parseInt(mdMatch[1], 10) : y;
        const month = String(parseInt(mdMatch[2], 10)).padStart(2, '0');
        const day = String(parseInt(mdMatch[3], 10)).padStart(2, '0');
        const ymd = `${year}-${month}-${day}`;
        return { startDate: ymd, endDate: ymd };
    }

    // 2. 상대 단일 날짜
    if (/오늘/.test(text) && !/이번\s*주|다음\s*주|이번\s*달/.test(text)) {
        const ymd = formatYmdKst(base);
        return { startDate: ymd, endDate: ymd };
    }
    if (/내일/.test(text)) {
        const ymd = formatYmdKst(addDays(base, 1));
        return { startDate: ymd, endDate: ymd };
    }
    if (/모레/.test(text)) {
        const ymd = formatYmdKst(addDays(base, 2));
        return { startDate: ymd, endDate: ymd };
    }

    // 3. 주말 / 주간 범위
    if (/이번\s*주말/.test(text)) {
        const day = base.getDay();
        const satOffset = day === 0 ? -1 : (6 - day);
        const sat = addDays(base, satOffset);
        const sun = addDays(sat, 1);
        return { startDate: formatYmdKst(sat), endDate: formatYmdKst(sun) };
    }
    if (/이번\s*주/.test(text)) {
        return { startDate: formatYmdKst(base), endDate: formatYmdKst(addDays(base, 7 - base.getDay())) };
    }
    if (/다음\s*주/.test(text)) {
        const daysToNextMon = ((8 - base.getDay()) % 7) || 7;
        const nextMon = addDays(base, daysToNextMon);
        return { startDate: formatYmdKst(nextMon), endDate: formatYmdKst(addDays(nextMon, 6)) };
    }

    // 4. 월간 범위
    if (/이번\s*달/.test(text)) {
        const endOfMonth = new Date(y, m + 1, 0);
        return { startDate: formatYmdKst(base), endDate: formatYmdKst(endOfMonth) };
    }
    if (/다음\s*달/.test(text)) {
        const startNext = new Date(y, m + 1, 1);
        const endNext = new Date(y, m + 2, 0);
        return { startDate: formatYmdKst(startNext), endDate: formatYmdKst(endNext) };
    }

    return {};
}

/**
 * 🔍 자연어 질문에서 핵심 검색 키워드 추출 (불용어 제거)
 */
function extractSearchKeyword(prompt, stopPattern) {
    const raw = String(prompt || '').trim();
    if (!raw) return '';

    const cleaned = raw
        .replace(/[?!.~,'"()[\]]+/g, ' ')
        .replace(stopPattern, ' ')
        .replace(/(?:에\s*대한|에\s*대해|에\s*관한|관련된?|관련해서|에서|으로|로|좀|다|최근|내|우리|가족|저장된|등록된|적어둔|적은)\s*/g, ' ')
        .replace(/(?:알려\s*줘|알려\s*주세요|보여\s*줘|보여\s*주세요|찾아\s*줘|찾아\s*주세요|검색해\s*줘|조회해\s*줘|정리해\s*줘|요약해\s*줘|뭐\s*있어|무엇이|어떤|있나요|있어|어때)\s*$/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!cleaned || cleaned.length < 2) return '';
    return cleaned.slice(0, 40);
}

/**
 * 🛠️ 도구명별 파라미터 통합 추출
 */
function extractToolParams(toolName, prompt) {
    if (!prompt || typeof prompt !== 'string') return {};
    const text = prompt.trim();

    if (toolName === 'get_news_top') {
        const isGeneral = /^(주요\s*뉴스|오늘\s*뉴스|실시간\s*뉴스|속보|뉴스\s*(알려|보여|요약|정리|있어|뭐\s*있|소식)|오늘\s*소식)/i.test(text);
        if (!isGeneral) {
            const m = text.match(/([가-힣a-zA-Z0-9]{2,})\s*(관련|에\s*대한)?\s*(뉴스|기사|속보|소식)/);
            if (m && m[1] && !/^(주요|오늘|실시간|최신|요즘|모든|전체)$/.test(m[1])) {
                return { keyword: m[1] };
            }
        }
        return {};
    }

    if (toolName === 'get_family_calendar' || toolName === 'get_personal_calendar') {
        return extractCalendarDateRange(text);
    }

    if (toolName === 'get_family_wiki') {
        const query = extractSearchKeyword(text, /(?:가족\s*위키|위키|wiki|매뉴얼|사용법|어떻게\s*써|규칙|생활\s*가이드|생활\s*팁)/gi);
        return query ? { query } : {};
    }

    if (toolName === 'get_family_photos') {
        const query = extractSearchKeyword(text, /(?:가족\s*앨범|가족\s*사진|사진첩|앨범|사진|갤러리|추억|찍은\s*거)/gi);
        return query ? { query } : {};
    }

    if (toolName === 'get_personal_memos') {
        const query = extractSearchKeyword(text, /(?:개인\s*메모|메모장|메모|기록한\s*거|적은\s*거)/gi);
        return query ? { query } : {};
    }

    if (toolName === 'get_saved_clips') {
        const query = extractSearchKeyword(text, /(?:저장\s*클립|웹\s*클립|스크랩|북마크|보관함|저장한\s*글|저장한\s*링크)/gi);
        return query ? { query } : {};
    }

    if (toolName === 'get_outing_places') {
        const query = extractSearchKeyword(text, /(?:나들이|맛집|위시\s*리스트|찜\s*목록|찜한\s*곳|방문\s*이력|다녀온\s*곳|갈\s*만\s*한\s*곳|주말\s*계획|주말\s*코스|여행\s*코스)/gi);
        return query ? { query } : {};
    }

    return {};
}

module.exports = {
    extractCalendarDateRange,
    extractSearchKeyword,
    extractToolParams
};
