/**
 * 자산 일정(배당락·실적발표) 캘린더 프로바이더
 * - 관리자 전용 (isAdmin !== true 시 즉시 빈 배열 반환)
 * - 기본 토글 OFF (defaultOn: false), assetDb 읽기 조회 전용
 */
const { assetDb } = require('../../db');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KOREAN_RE = /[가-힣]/;

function dbAll(db, sql, params = []) {
    return new Promise((resolve) => {
        if (!db || typeof db.all !== 'function') return resolve([]);
        db.all(sql, params, (err, rows) => {
            if (err || !Array.isArray(rows)) return resolve([]);
            resolve(rows);
        });
    });
}

function pickBetterName(existing, candidate) {
    const e = String(existing || '').trim();
    const c = String(candidate || '').trim();
    if (!e) return c;
    if (!c) return e;
    if (KOREAN_RE.test(c) && !KOREAN_RE.test(e)) return c;
    if (KOREAN_RE.test(e) && !KOREAN_RE.test(c)) return e;
    return c.length > e.length ? c : e;
}

function formatDisplayName(symbol, fullName) {
    const stripped = String(fullName || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    if (stripped && stripped.toUpperCase() !== String(symbol).toUpperCase()) {
        return stripped;
    }
    return String(symbol || '').trim();
}

async function loadRawAssetScheduleEntries() {
    const [assetRows, intelRows] = await Promise.all([
        dbAll(assetDb, 'SELECT DISTINCT symbol, full_name FROM assets WHERE quantity > 0'),
        dbAll(assetDb, 'SELECT symbol, earnings_date, ex_dividend_date, ex_div_estimated FROM stock_intel_cache')
    ]);

    const heldMap = new Map();
    for (const r of assetRows) {
        const symbol = String(r.symbol || '').trim();
        if (!symbol) continue;
        const prev = heldMap.get(symbol) || '';
        heldMap.set(symbol, pickBetterName(prev, r.full_name));
    }

    if (heldMap.size === 0 || intelRows.length === 0) return [];

    const entries = [];
    for (const r of intelRows) {
        const symbol = String(r.symbol || '').trim();
        if (!symbol || !heldMap.has(symbol)) continue;
        const displayName = formatDisplayName(symbol, heldMap.get(symbol));

        const exDivDate = String(r.ex_dividend_date || '').trim();
        if (DATE_RE.test(exDivDate)) {
            entries.push({
                kind: 'dividend',
                symbol,
                displayName,
                date: exDivDate,
                estimated: Boolean(r.ex_div_estimated)
            });
        }

        const earnDate = String(r.earnings_date || '').trim();
        if (DATE_RE.test(earnDate)) {
            entries.push({
                kind: 'earnings',
                symbol,
                displayName,
                date: earnDate,
                estimated: false
            });
        }
    }

    return entries;
}

async function fetchAssetEvents({ isAdmin } = {}) {
    if (isAdmin !== true) return [];

    const entries = await loadRawAssetScheduleEntries();
    return entries.map((ev) => {
        if (ev.kind === 'earnings') {
            return {
                id: `asset-earn-${ev.symbol}-${ev.date}`,
                title: `${ev.displayName} 실적발표`,
                date: ev.date,
                time: '종일',
                type: 'asset-earnings',
                source: 'asset',
                color: '#0369a1',
                memo: `${ev.symbol} · 실적발표 예정`,
                actionUrl: 'https://asset.j-jg.cc/',
                actionLabel: '자산관리 →',
                isAllDay: true,
                isCompleted: false
            };
        }
        return {
            id: `asset-exdiv-${ev.symbol}-${ev.date}`,
            title: `${ev.displayName} 배당락${ev.estimated ? ' (예상)' : ''}`,
            date: ev.date,
            time: '종일',
            type: 'asset-dividend',
            source: 'asset',
            color: '#0f766e',
            memo: `${ev.symbol} · 배당락일${ev.estimated ? ' (예상)' : ''}`,
            actionUrl: 'https://asset.j-jg.cc/',
            actionLabel: '자산관리 →',
            isAllDay: true,
            isCompleted: false
        };
    });
}

async function fetchAssetEventsForDate(targetDateStr) {
    const target = String(targetDateStr || '').trim();
    if (!DATE_RE.test(target)) return [];
    const entries = await loadRawAssetScheduleEntries();
    return entries.filter((ev) => ev.date === target);
}

module.exports = {
    fetchAssetEvents,
    fetchAssetEventsForDate
};
