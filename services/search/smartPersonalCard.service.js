/**
 * 🏠 JG 통합 검색 - JG 포털 전용 개인화 원샷 카드 서비스 (smartPersonalCard.service.js)
 * - 건강·복약·병원 카드 (blood 권한 + user_id 격리)
 * - 내 일정·가족 일정 원샷 카드 (user_id 격리 + 복호화)
 * - 내 메모 / 가족 위키 원샷 카드 (user_id 격리)
 */

const { db, portalDb } = require('../db');
const { ADMIN_USERS } = require('../../config/constants');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { decryptMemoText, decryptCalendarText } = require('../crypto.service');
const { searchWikiContent } = require('../wikiSummary.service');
const { isEngineEnabled } = require('./externalSearchState.service');

function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin' || ADMIN_USERS.includes(user.username);
}

function getKstTodayIso() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
}

function addDaysIso(baseIso, days) {
    return new Date(Date.parse(`${baseIso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function safeDecryptCalendar(text, userId, isFamily) {
    try { return decryptCalendarText(text, userId, isFamily) || ''; } catch (_) { return ''; }
}

function safeDecryptMemo(text, userId) {
    try { return decryptMemoText(text, userId) || ''; } catch (_) { return ''; }
}

async function resolveHealthCard(q, user) {
    if (!/(오늘\s*약|내\s*약|복약|약\s*챙겨|최근\s*혈압|내\s*혈압|혈압\s*기록|병원\s*일정|다음\s*병원|진료\s*일정)/.test(q)) {
        return null;
    }
    const hasBlood = isAdminUser(user) || isServiceAllowed('blood', user);
    if (!hasBlood || !db) return null;

    const userId = user.username;
    const isAdmin = isAdminUser(user) ? 1 : 0;
    const todayIso = getKstTodayIso();

    const [meds, visits, bpRows] = await Promise.all([
        new Promise((resolve) => {
            db.all(
                `SELECT med_name, target_label, dosage_note, remain_count
                 FROM medications
                 WHERE is_active = 1 AND (user_id = ? OR ? = 1)
                 ORDER BY id DESC LIMIT 6`,
                [userId, isAdmin],
                (err, rows) => resolve(err || !rows ? [] : rows)
            );
        }),
        new Promise((resolve) => {
            db.all(
                `SELECT hospital_name, department, next_visit_date, visit_date
                 FROM hospital_visits
                 WHERE (user_id = ? OR ? = 1) AND COALESCE(next_visit_date, visit_date) >= ?
                 ORDER BY COALESCE(next_visit_date, visit_date) ASC LIMIT 4`,
                [userId, isAdmin, todayIso],
                (err, rows) => resolve(err || !rows ? [] : rows)
            );
        }),
        new Promise((resolve) => {
            db.all(
                `SELECT systolic, diastolic, pulse, measured_at
                 FROM blood_pressures
                 WHERE (user_id = ? OR ? = 1)
                 ORDER BY measured_at DESC LIMIT 3`,
                [userId, isAdmin],
                (err, rows) => resolve(err || !rows ? [] : rows)
            );
        })
    ]);

    if (!meds.length && !visits.length && !bpRows.length) return null;

    return {
        type: 'personalHealth',
        data: {
            title: '내 건강 · 복약 · 병원 일정',
            meds: meds.map((m) => ({
                name: m.med_name,
                target: m.target_label || '',
                note: m.dosage_note || '',
                remain: m.remain_count
            })),
            visits: visits.map((v) => ({
                hospital: v.hospital_name,
                dept: v.department || '',
                date: v.next_visit_date || v.visit_date
            })),
            recentBp: bpRows.map((b) => ({
                sys: b.systolic,
                dia: b.diastolic,
                pulse: b.pulse,
                at: String(b.measured_at || '').slice(0, 16)
            })),
            url: 'https://blood.j-jg.cc/dashboard.html'
        }
    };
}

async function resolveScheduleCard(q, user) {
    if (!/(오늘\s*일정|이번\s*주\s*일정|내\s*일정|가족\s*일정|다가오는\s*일정|일정\s*알려)/.test(q)) {
        return null;
    }
    if (!portalDb || !user?.username) return null;

    const userId = user.username;
    const todayIso = getKstTodayIso();
    const endIso = /오늘\s*일정/.test(q) ? todayIso : addDaysIso(todayIso, 14);

    const items = await new Promise((resolve) => {
        portalDb.all(
            `SELECT id, user_id, title, event_date, event_time, category, memo, is_all_day, is_family
             FROM calendar_events
             WHERE (is_family = 1 OR category = '가족' OR user_id = ?)
               AND event_date >= ? AND event_date <= ?
             ORDER BY event_date ASC, event_time ASC LIMIT 8`,
            [userId, todayIso, endIso],
            (err, rows) => {
                if (err || !rows) return resolve([]);
                resolve(rows.map((r) => {
                    const isFam = Boolean(r.is_family === 1 || r.category === '가족');
                    return {
                        title: safeDecryptCalendar(r.title, r.user_id, isFam) || '일정',
                        date: r.event_date,
                        time: r.is_all_day ? '하루 종일' : (r.event_time || ''),
                        category: r.category || (isFam ? '가족' : '개인'),
                        url: `/calendar?date=${encodeURIComponent(r.event_date || '')}`
                    };
                }));
            }
        );
    });

    if (!items.length) return null;
    return {
        type: 'personalSchedule',
        data: {
            title: /오늘\s*일정/.test(q) ? '오늘의 일정' : '다가오는 내 · 가족 일정',
            rangeLabel: `${todayIso} ~ ${endIso}`,
            items,
            url: '/calendar'
        }
    };
}

async function resolveMemoOrWikiCard(q, user) {
    if (!user?.username) return null;
    const userId = user.username;

    // 1) 내 메모 / 최근 메모 / 고정 메모
    if (/^(내\s*메모|최근\s*메모|고정\s*메모|메모\s*목록)$/.test(q) && portalDb) {
        const memos = await new Promise((resolve) => {
            portalDb.all(
                `SELECT id, title, content, category, is_pinned, updated_at
                 FROM memos
                 WHERE user_id = ?
                 ORDER BY is_pinned DESC, updated_at DESC LIMIT 5`,
                [userId],
                (err, rows) => {
                    if (err || !rows) return resolve([]);
                    resolve(rows.map((r) => ({
                        title: safeDecryptMemo(r.title, userId) || '(제목 없음)',
                        preview: safeDecryptMemo(r.content, userId).slice(0, 70),
                        category: r.category || '일반',
                        pinned: Boolean(r.is_pinned),
                        url: `/memo?id=${r.id}`
                    })));
                }
            );
        });
        if (!memos.length) return null;
        return {
            type: 'personalMemo',
            data: {
                title: '내 최근 · 고정 메모',
                items: memos,
                url: '/memo'
            }
        };
    }

    // 2) "우리 집 ..." 가족 위키 즉시 카드
    const houseMatch = q.match(/^(?:우리\s*집|가족\s*위키)\s+(.{2,30})$/);
    if (houseMatch && (isAdminUser(user) || isServiceAllowed('wiki', user))) {
        const kw = houseMatch[1].trim();
        const wikiItems = await searchWikiContent(kw, 3).catch(() => []);
        if (Array.isArray(wikiItems) && wikiItems.length > 0) {
            return {
                type: 'personalMemo',
                data: {
                    title: `가족 위키 · '${kw}'`,
                    items: wikiItems.map((w) => ({
                        title: w.title,
                        preview: String(w.excerpt || '').slice(0, 90),
                        category: w.category || '가족 위키',
                        url: w.url || `https://wiki.j-jg.cc/page/${encodeURIComponent(w.slug || '')}`
                    })),
                    url: 'https://wiki.j-jg.cc'
                }
            };
        }
    }

    return null;
}

async function resolvePersonalCardWidget(rawQuery, user) {
    const q = String(rawQuery || '').trim();
    if (!q || !user) return null;

    const enabled = await isEngineEnabled('smartPersonal').catch(() => true);
    if (!enabled) return null;

    const health = await resolveHealthCard(q, user).catch(() => null);
    if (health) return health;

    const schedule = await resolveScheduleCard(q, user).catch(() => null);
    if (schedule) return schedule;

    const memoWiki = await resolveMemoOrWikiCard(q, user).catch(() => null);
    if (memoWiki) return memoWiki;

    return null;
}

module.exports = {
    resolvePersonalCardWidget
};
