/**
 * ==============================================================================
 * 매일 1개 오늘의 학습 주제 자동 선정 & 미완료 시 다음 날 이월 서비스
 * (studyDailyTheme.service.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 유아 친화적 한국어 | [규칙 3] 500줄 이하 모듈화
 * - 아이별로 매일 1가지 오늘의 주제를 자동 선정합니다.
 * - 해당 날에 문제 학습지를 1장도 풀지(완료하지) 않으면 다음 날에도 같은 주제가 이월됩니다.
 * - 완료한 다음 날에는 자동으로 다음 주제로 넘어갑니다.
 * ==============================================================================
 */

const {
    dbGet,
    dbAll,
    dbRun,
    normalizeChildId,
    getKstDateString
} = require('./studyDb.service');

const DAILY_THEME_POOL = [
    { theme: '동물 친구', emoji: '🐾' },
    { theme: '공룡 탐험', emoji: '🦕' },
    { theme: '달콤 과일', emoji: '🍓' },
    { theme: '탈것 여행', emoji: '🚒' },
    { theme: '바다 친구', emoji: '🐳' },
    { theme: '우주 모험', emoji: '🚀' },
    { theme: '숲속 생물', emoji: '🦋' },
    { theme: '우리말 고운 낱말', emoji: '📖' },
    { theme: '색깔과 모양', emoji: '🎨' },
    { theme: '공주·요정', emoji: '👑' },
    { theme: '로봇·변신', emoji: '🤖' },
    { theme: '전통과 옛날 생활', emoji: '🎎' },
    { theme: '오늘 날씨와 계절', emoji: '⛅' },
    { theme: '맛있는 간식', emoji: '🍰' }
];

const SUBJECT_THEME_POOLS = {
    korean: [
        { theme: '동물 친구', emoji: '🐾' },
        { theme: '우리말 고운 낱말', emoji: '📖' },
        { theme: '달콤 과일', emoji: '🍓' },
        { theme: '탈것 여행', emoji: '🚒' },
        { theme: '공룡 탐험', emoji: '🦕' },
        { theme: '바다 친구', emoji: '🐳' },
        { theme: '공주·요정', emoji: '👑' },
        { theme: '로봇·변신', emoji: '🤖' }
    ],
    math: [
        { theme: '동물 친구', emoji: '🐾' },
        { theme: '달콤 과일', emoji: '🍓' },
        { theme: '탈것 여행', emoji: '🚒' },
        { theme: '공룡 탐험', emoji: '🦕' },
        { theme: '우주 모험', emoji: '🚀' },
        { theme: '로봇·변신', emoji: '🤖' },
        { theme: '포켓몬 친구', emoji: '⚡' },
        { theme: '맛있는 간식', emoji: '🍰' }
    ],
    english: [
        { theme: '동물 친구', emoji: '🐾' },
        { theme: '달콤 과일', emoji: '🍎' },
        { theme: '색깔과 모양', emoji: '🎨' },
        { theme: '탈것 여행', emoji: '🚗' },
        { theme: '우주 모험', emoji: '🚀' },
        { theme: '바다 친구', emoji: '🐳' },
        { theme: '우리 가족', emoji: '👨‍👩‍👧' },
        { theme: '맛있는 간식', emoji: '🍰' }
    ],
    science: [
        { theme: '오늘 밤하늘과 달', emoji: '🌙' },
        { theme: '오늘 날씨와 계절', emoji: '⛅' },
        { theme: '우리나라 숲속 생물', emoji: '🦋' },
        { theme: '신비한 바다 생물', emoji: '🌊' },
        { theme: '태양계 우주 탐험', emoji: '🚀' },
        { theme: '공룡과 화석', emoji: '🦕' }
    ],
    history: [
        { theme: '한복과 전통놀이', emoji: '🎎' },
        { theme: '기와집과 옛날 생활', emoji: '🏠' },
        { theme: '세종대왕과 훈민정음', emoji: '👑' },
        { theme: '이순신 장군과 거북선', emoji: '🐢' },
        { theme: '첨성대와 신라 보물', emoji: '🔭' },
        { theme: '신나는 전통 음식', emoji: '🍡' }
    ],
    reading: [
        { theme: '토끼와 거북이', emoji: '🐢' },
        { theme: '해님 달님', emoji: '🌞' },
        { theme: '흥부와 놀부', emoji: '🕊️' },
        { theme: '개미와 베짱이', emoji: '🐜' },
        { theme: '단짝 포켓몬 모험', emoji: '🌟' },
        { theme: '별나라 우주 여행', emoji: '🚀' }
    ],
    logic: [
        { theme: '동물 친구', emoji: '🐾' },
        { theme: '우주 모험', emoji: '🚀' },
        { theme: '공룡 탐험', emoji: '🦕' },
        { theme: '바다 친구', emoji: '🐳' },
        { theme: '달콤 과일', emoji: '🍓' },
        { theme: '로봇·변신', emoji: '🤖' }
    ],
    music: [
        { theme: '동물 친구', emoji: '🐾' },
        { theme: '별나라 동요', emoji: '⭐' },
        { theme: '숲속 음악회', emoji: '🎵' },
        { theme: '신나는 행진', emoji: '🎺' },
        { theme: '포켓몬 리듬', emoji: '⚡' },
        { theme: '신나는 동요', emoji: '🎤' }
    ]
};

const SUPPORTED_SUBJECTS = Object.keys(SUBJECT_THEME_POOLS);
let tableReadyPromise = null;

function ensureDailyThemeTable() {
    if (tableReadyPromise) return tableReadyPromise;
    tableReadyPromise = Promise.all([
        dbRun(`
            CREATE TABLE IF NOT EXISTS study_daily_theme (
                child_id TEXT PRIMARY KEY,
                theme TEXT NOT NULL,
                emoji TEXT NOT NULL DEFAULT '🌟',
                theme_index INTEGER NOT NULL DEFAULT 0,
                assigned_date TEXT NOT NULL,
                completed_at DATETIME,
                completed_date TEXT,
                carried_over INTEGER NOT NULL DEFAULT 0,
                updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
            )
        `),
        dbRun(`
            CREATE TABLE IF NOT EXISTS study_subject_daily_theme (
                child_id TEXT NOT NULL,
                subject TEXT NOT NULL,
                theme TEXT NOT NULL,
                emoji TEXT NOT NULL DEFAULT '🌟',
                theme_index INTEGER NOT NULL DEFAULT 0,
                assigned_date TEXT NOT NULL,
                completed_at DATETIME,
                completed_date TEXT,
                carried_over INTEGER NOT NULL DEFAULT 0,
                updated_at DATETIME DEFAULT (datetime('now', 'localtime')),
                PRIMARY KEY (child_id, subject)
            )
        `)
    ]).catch((err) => {
        tableReadyPromise = null;
        throw err;
    });
    return tableReadyPromise;
}

function getPoolEntry(idx) {
    const safeIdx = ((Number(idx) || 0) % DAILY_THEME_POOL.length + DAILY_THEME_POOL.length) % DAILY_THEME_POOL.length;
    return { index: safeIdx, ...DAILY_THEME_POOL[safeIdx] };
}

function getSubjectPoolEntry(subject, idx) {
    const pool = SUBJECT_THEME_POOLS[subject] || SUBJECT_THEME_POOLS.korean;
    const safeIdx = ((Number(idx) || 0) % pool.length + pool.length) % pool.length;
    return { index: safeIdx, ...pool[safeIdx] };
}

function formatState(row, today) {
    const completedToday = Boolean(row.completed_date && row.completed_date === today);
    const carriedOver = Boolean(row.carried_over) && !completedToday;
    return {
        theme: row.theme,
        emoji: row.emoji || '🌟',
        themeIndex: Number(row.theme_index || 0),
        assignedDate: row.assigned_date,
        completedToday,
        carriedOver
    };
}

/**
 * 아이별 오늘의 주제를 조회하고, 날짜 변경 및 미완료 이월 상태를 갱신합니다. (하위 호환)
 */
async function getDailyThemeState(childId) {
    await ensureDailyThemeTable();
    const cid = normalizeChildId(childId);
    const today = getKstDateString();

    const row = await dbGet('SELECT * FROM study_daily_theme WHERE child_id = ?', [cid]);
    if (!row) {
        const entry = getPoolEntry(0);
        await dbRun(
            `INSERT INTO study_daily_theme (child_id, theme, emoji, theme_index, assigned_date, carried_over)
             VALUES (?, ?, ?, ?, ?, 0)`,
            [cid, entry.theme, entry.emoji, entry.index, today]
        );
        return formatState({
            theme: entry.theme,
            emoji: entry.emoji,
            theme_index: entry.index,
            assigned_date: today,
            completed_date: null,
            carried_over: 0
        }, today);
    }

    if (!row.completed_at) {
        if (row.assigned_date < today && !row.carried_over) {
            await dbRun(
                `UPDATE study_daily_theme
                 SET carried_over = 1, updated_at = datetime('now', 'localtime')
                 WHERE child_id = ?`,
                [cid]
            );
            row.carried_over = 1;
        }
        return formatState(row, today);
    }

    if (row.completed_date === today) {
        return formatState(row, today);
    }

    const nextEntry = getPoolEntry((Number(row.theme_index) || 0) + 1);
    await dbRun(
        `UPDATE study_daily_theme
         SET theme = ?, emoji = ?, theme_index = ?, assigned_date = ?,
             completed_at = NULL, completed_date = NULL, carried_over = 0,
             updated_at = datetime('now', 'localtime')
         WHERE child_id = ?`,
        [nextEntry.theme, nextEntry.emoji, nextEntry.index, today, cid]
    );
    return formatState({
        theme: nextEntry.theme,
        emoji: nextEntry.emoji,
        theme_index: nextEntry.index,
        assigned_date: today,
        completed_date: null,
        carried_over: 0
    }, today);
}

/**
 * 단일 과목의 오늘추천 상태를 조회/갱신합니다. (미완료 시 다음 날 이월)
 */
async function getOrUpdateSubjectTheme(cid, subject, today, existingRow) {
    if (!existingRow) {
        const entry = getSubjectPoolEntry(subject, 0);
        await dbRun(
            `INSERT OR IGNORE INTO study_subject_daily_theme
             (child_id, subject, theme, emoji, theme_index, assigned_date, carried_over)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
            [cid, subject, entry.theme, entry.emoji, entry.index, today]
        );
        return formatState({
            theme: entry.theme,
            emoji: entry.emoji,
            theme_index: entry.index,
            assigned_date: today,
            completed_date: null,
            carried_over: 0
        }, today);
    }

    if (!existingRow.completed_at) {
        if (existingRow.assigned_date < today && !existingRow.carried_over) {
            await dbRun(
                `UPDATE study_subject_daily_theme
                 SET carried_over = 1, updated_at = datetime('now', 'localtime')
                 WHERE child_id = ? AND subject = ?`,
                [cid, subject]
            );
            existingRow.carried_over = 1;
        }
        return formatState(existingRow, today);
    }

    if (existingRow.completed_date === today) {
        return formatState(existingRow, today);
    }

    const nextEntry = getSubjectPoolEntry(subject, (Number(existingRow.theme_index) || 0) + 1);
    await dbRun(
        `UPDATE study_subject_daily_theme
         SET theme = ?, emoji = ?, theme_index = ?, assigned_date = ?,
             completed_at = NULL, completed_date = NULL, carried_over = 0,
             updated_at = datetime('now', 'localtime')
         WHERE child_id = ? AND subject = ?`,
        [nextEntry.theme, nextEntry.emoji, nextEntry.index, today, cid, subject]
    );
    return formatState({
        theme: nextEntry.theme,
        emoji: nextEntry.emoji,
        theme_index: nextEntry.index,
        assigned_date: today,
        completed_date: null,
        carried_over: 0
    }, today);
}

/**
 * 아이별 8개 과목의 오늘추천 상태 + 오늘/최근 14일 완료 카테고리 목록을 반환합니다.
 */
async function getSubjectDailyThemesState(childId) {
    await ensureDailyThemeTable();
    const cid = normalizeChildId(childId);
    const today = getKstDateString();

    const [rows, completedRows] = await Promise.all([
        dbAll('SELECT * FROM study_subject_daily_theme WHERE child_id = ?', [cid]),
        dbAll(
            `SELECT subject, theme, date(completed_at) AS done_date
             FROM study_sheets
             WHERE child_id = ?
               AND subject != 'coloring'
               AND completed_at IS NOT NULL
               AND completed_at >= datetime('now', 'localtime', '-14 days')`,
            [cid]
        ).catch(() => [])
    ]);

    const rowMap = new Map(rows.map((r) => [r.subject, r]));
    const bySubject = {};
    for (const subj of SUPPORTED_SUBJECTS) {
        bySubject[subj] = await getOrUpdateSubjectTheme(cid, subj, today, rowMap.get(subj));
    }

    const completedBySubject = {};
    for (const subj of SUPPORTED_SUBJECTS) {
        completedBySubject[subj] = { today: [], recent: [] };
    }
    const todaySets = {};
    const recentSets = {};
    for (const r of completedRows) {
        const subj = r.subject;
        if (!SUBJECT_THEME_POOLS[subj] || !r.theme) continue;
        if (!todaySets[subj]) todaySets[subj] = new Set();
        if (!recentSets[subj]) recentSets[subj] = new Set();
        recentSets[subj].add(r.theme);
        if (r.done_date === today) todaySets[subj].add(r.theme);
    }
    for (const subj of SUPPORTED_SUBJECTS) {
        completedBySubject[subj] = {
            today: [...(todaySets[subj] || [])],
            recent: [...(recentSets[subj] || [])]
        };
    }

    return {
        date: today,
        bySubject,
        completedBySubject
    };
}

/**
 * 문제 학습지 완료 시 해당 과목의 오늘추천 카테고리 일치 여부를 확인하고 완료 처리합니다.
 */
async function markSubjectDailyThemeCompleted(childId, subject, theme) {
    await ensureDailyThemeTable();
    const cid = normalizeChildId(childId);
    const subj = SUBJECT_THEME_POOLS[subject] ? subject : null;
    if (!subj) return { matchedRecommended: false, firstTimeToday: false, state: null };

    const today = getKstDateString();
    const existing = await dbGet(
        'SELECT * FROM study_subject_daily_theme WHERE child_id = ? AND subject = ?',
        [cid, subj]
    );
    const current = await getOrUpdateSubjectTheme(cid, subj, today, existing);
    const normalizedTheme = String(theme || '').trim();
    const matchedRecommended = Boolean(normalizedTheme && normalizedTheme === current.theme);

    if (!matchedRecommended) {
        return { matchedRecommended: false, firstTimeToday: false, state: current };
    }

    if (current.completedToday) {
        return { matchedRecommended: true, firstTimeToday: false, state: current };
    }

    await dbRun(
        `UPDATE study_subject_daily_theme
         SET completed_at = datetime('now', 'localtime'),
             completed_date = ?,
             carried_over = 0,
             updated_at = datetime('now', 'localtime')
         WHERE child_id = ? AND subject = ?`,
        [today, cid, subj]
    );

    return {
        matchedRecommended: true,
        firstTimeToday: true,
        state: {
            ...current,
            completedToday: true,
            carriedOver: false
        }
    };
}

/**
 * 문제 학습지를 완료했을 때 공통 오늘의 주제를 완료 처리합니다. (하위 호환)
 */
async function markDailyThemeCompleted(childId) {
    const cid = normalizeChildId(childId);
    const today = getKstDateString();
    const current = await getDailyThemeState(cid);
    if (!current.completedToday) {
        await dbRun(
            `UPDATE study_daily_theme
             SET completed_at = datetime('now', 'localtime'),
                 completed_date = ?,
                 carried_over = 0,
                 updated_at = datetime('now', 'localtime')
             WHERE child_id = ?`,
            [today, cid]
        );
    }
    return getDailyThemeState(cid);
}

/**
 * 관리자 관제용: 아이별·과목별 오늘추천 진행 현황 및 최근 14일 인기 카테고리 집계
 */
async function getAdminSubjectThemesOverview() {
    await ensureDailyThemeTable();
    const today = getKstDateString();
    const [themeRows, topCategories] = await Promise.all([
        dbAll(
            `SELECT child_id, subject, theme, emoji, assigned_date, completed_date, carried_over
             FROM study_subject_daily_theme
             ORDER BY child_id ASC, subject ASC`
        ).catch(() => []),
        dbAll(
            `SELECT subject, theme, COUNT(*) AS total_count,
                    SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS done_count
             FROM study_sheets
             WHERE subject != 'coloring'
               AND created_at >= datetime('now', 'localtime', '-14 days')
             GROUP BY subject, theme
             ORDER BY total_count DESC, done_count DESC
             LIMIT 12`
        ).catch(() => [])
    ]);

    return {
        date: today,
        recommendations: themeRows.map((r) => ({
            childId: r.child_id,
            subject: r.subject,
            theme: r.theme,
            emoji: r.emoji || '🌟',
            assignedDate: r.assigned_date,
            completedToday: Boolean(r.completed_date && r.completed_date === today),
            carriedOver: Boolean(r.carried_over) && !(r.completed_date && r.completed_date === today)
        })),
        topCategories: topCategories.map((c) => ({
            subject: c.subject,
            theme: c.theme,
            totalCount: Number(c.total_count || 0),
            doneCount: Number(c.done_count || 0)
        }))
    };
}

module.exports = {
    DAILY_THEME_POOL,
    SUBJECT_THEME_POOLS,
    getDailyThemeState,
    markDailyThemeCompleted,
    getSubjectDailyThemesState,
    markSubjectDailyThemeCompleted,
    getAdminSubjectThemesOverview
};
