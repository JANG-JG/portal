/**
 * 📖 스마트 캘린더: 가족 위키 D-Day & 할일 프로바이더 (wiki.provider.js)
 * - 1차: HP15 family-wiki 내부 HTTP API (requestInternalJson, 2.5초 타임아웃, 60초 캐시)
 * - 2차: HP15 오프라인/오류 시 로컬 wiki.db 읽기 전용 폴백
 */
const { wikiDb } = require('../../db');
const { getInternalServiceUrls, requestInternalJson } = require('../../internalApi.service');

const WIKI_ACTION_URL = '/wiki';
const WIKI_ACTION_LABEL = '위키 →';
const CACHE_TTL_MS = 60 * 1000;

const cache = {
    dday: { items: null, expiresAt: 0 },
    todo: { items: null, expiresAt: 0 }
};

function getTodayKst() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function calcDDayStr(targetDateStr) {
    const clean = String(targetDateStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
    try {
        const target = new Date(`${clean}T00:00:00+09:00`);
        const today = new Date(`${getTodayKst()}T00:00:00+09:00`);
        if (Number.isNaN(target.getTime()) || Number.isNaN(today.getTime())) return '';
        const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
        if (diffDays === 0) return 'D-Day';
        if (diffDays > 0) return `D-${diffDays}`;
        return `D+${Math.abs(diffDays)}`;
    } catch (_) {
        return '';
    }
}

function queryLocalWikiDb(sql, params = []) {
    return new Promise((resolve) => {
        if (!wikiDb) return resolve([]);
        wikiDb.all(sql, params, (err, rows) => {
            if (err || !Array.isArray(rows)) return resolve([]);
            resolve(rows);
        });
    });
}

async function loadRawWikiDdays() {
    const now = Date.now();
    if (Array.isArray(cache.dday.items) && cache.dday.expiresAt > now) {
        return cache.dday.items;
    }

    const wikiUrl = getInternalServiceUrls().wiki;
    const res = await requestInternalJson({
        baseUrl: wikiUrl,
        path: '/api/wiki/dday/list',
        method: 'GET',
        timeoutMs: 2500
    });

    let items = null;
    if (res.ok && res.data && res.data.success && Array.isArray(res.data.items)) {
        items = res.data.items;
    } else {
        items = await queryLocalWikiDb(
            'SELECT id, category, title, target_date, cycle_days, memo, is_completed FROM family_dday WHERE is_completed = 0 ORDER BY target_date ASC LIMIT 60'
        );
    }

    cache.dday.items = items;
    cache.dday.expiresAt = now + CACHE_TTL_MS;
    return items;
}

async function loadRawWikiTodos() {
    const now = Date.now();
    if (Array.isArray(cache.todo.items) && cache.todo.expiresAt > now) {
        return cache.todo.items;
    }

    const wikiUrl = getInternalServiceUrls().wiki;
    const res = await requestInternalJson({
        baseUrl: wikiUrl,
        path: '/api/wiki/todo/list',
        method: 'GET',
        timeoutMs: 2500
    });

    let items = null;
    if (res.ok && res.data && res.data.success && Array.isArray(res.data.items)) {
        items = res.data.items;
    } else {
        items = await queryLocalWikiDb(
            'SELECT id, content, is_routine, is_completed, routine_days, assignee FROM family_todos WHERE is_completed = 0 ORDER BY is_routine DESC, id DESC LIMIT 40'
        );
    }

    cache.todo.items = items;
    cache.todo.expiresAt = now + CACHE_TTL_MS;
    return items;
}

async function fetchWikiDdayEvents() {
    const rows = await loadRawWikiDdays();
    const events = [];

    for (const r of rows) {
        if (!r || Number(r.is_completed) === 1) continue;
        const cleanDate = String(r.target_date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) continue;
        const ddayStr = (r.dday_info && r.dday_info.dday_str) ? r.dday_info.dday_str : calcDDayStr(cleanDate);
        const memoText = [ddayStr, r.memo].filter(Boolean).join(' · ').slice(0, 140);
        events.push({
            id: `wiki-dday-${r.id}`,
            title: `⏳ ${r.title}`,
            date: cleanDate,
            type: 'wiki-dday',
            source: 'wiki-dday',
            category: r.category || 'D-Day',
            color: '#d97706',
            actionUrl: WIKI_ACTION_URL,
            actionLabel: WIKI_ACTION_LABEL,
            memo: memoText
        });
    }

    return events;
}

async function fetchWikiTodoEvents() {
    const rows = await loadRawWikiTodos();
    const todayKst = getTodayKst();
    const events = [];

    for (const r of rows) {
        if (!r || Number(r.is_completed) === 1) continue;
        if (r.is_active_today === false) continue;
        const assignee = String(r.assignee || '').trim();
        const isRoutine = Number(r.is_routine) === 1;
        events.push({
            id: `wiki-todo-${r.id}`,
            title: `${isRoutine ? '🔁' : '✅'} ${r.content}`,
            date: todayKst,
            type: 'wiki-todo',
            source: 'wiki-todo',
            category: isRoutine ? '루틴' : '할일',
            color: '#7c3aed',
            actionUrl: WIKI_ACTION_URL,
            actionLabel: WIKI_ACTION_LABEL,
            memo: assignee ? `담당: ${assignee}` : ''
        });
        if (events.length >= 20) break;
    }

    return events;
}

function invalidateWikiCalendarCache() {
    cache.dday.expiresAt = 0;
    cache.todo.expiresAt = 0;
}

module.exports = {
    fetchWikiDdayEvents,
    fetchWikiTodoEvents,
    invalidateWikiCalendarCache
};
