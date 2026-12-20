// 대한민국 주요 공휴일 (2026년)
const KOREAN_HOLIDAYS_2026 = [
    { date: '2026-01-01', title: '새해 첫날' },
    { date: '2026-02-16', title: '설날 연휴' },
    { date: '2026-02-17', title: '설날' },
    { date: '2026-02-18', title: '설날 연휴' },
    { date: '2026-03-01', title: '삼일절' },
    { date: '2026-03-02', title: '삼일절 대체공휴일' },
    { date: '2026-05-05', title: '어린이날' },
    { date: '2026-05-24', title: '부처님오신날' },
    { date: '2026-05-25', title: '대체공휴일' },
    { date: '2026-06-06', title: '현충일' },
    { date: '2026-08-15', title: '광복절' },
    { date: '2026-08-17', title: '광복절 대체공휴일' },
    { date: '2026-09-24', title: '추석 연휴' },
    { date: '2026-09-25', title: '추석' },
    { date: '2026-09-26', title: '추석 연휴' },
    { date: '2026-10-03', title: '개천절' },
    { date: '2026-10-05', title: '개천절 대체공휴일' },
    { date: '2026-10-09', title: '한글날' },
    { date: '2026-12-25', title: '기독탄신일(크리스마스)' }
];

async function fetchHolidayEvents() {
    return KOREAN_HOLIDAYS_2026.map(hol => ({
        id: `hol-${hol.date}`,
        title: `🚩 ${hol.title}`,
        date: hol.date,
        type: 'holiday',
        source: 'holiday',
        color: '#dc2626',
        memo: '대한민국 법정 공휴일'
    }));
}

module.exports = {
    KOREAN_HOLIDAYS_2026,
    fetchHolidayEvents
};
