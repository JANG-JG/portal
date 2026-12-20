/**
 * ↩️ JG 포털 AI 비서 - 최근 생성 데이터 되돌리기(Undo) 서비스 (aiActionUndo.service.js)
 * - 사용자별 방금 등록한 일정·메모·혈압·약복용·아이체온·병원예약·신규위키를 본인 소유 검증 후 안전 삭제
 * - 유효시간 30분 / 메모리 스토어 관리
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

const { db, portalDb, wikiDb } = require('../db');
const { dbRun: outingDbRun } = require('../outing/outingDb.service');
const { getInternalServiceUrls, requestInternalJson } = require('../internalApi.service');
const { invalidateWikiCalendarCache } = require('../calendar/providers/wiki.provider');
const { invalidateSummaryCache } = require('../portalSummary.service');
const { isAdmin } = require('./aiDataFetchers.service');

const UNDO_TTL_MS = 30 * 60 * 1000;
const recentUndoMap = new Map();

function dbRun(targetDb, sql, params = []) {
    return new Promise((resolve, reject) => {
        if (!targetDb) return reject(new Error('DB 미연결'));
        targetDb.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

function dbGet(targetDb, sql, params = []) {
    return new Promise((resolve, reject) => {
        if (!targetDb) return resolve(null);
        targetDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
    });
}

function makeUndoToken(userId) {
    return `undo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${String(userId || 'u').slice(0, 8)}`;
}

/**
 * 📝 방금 생성된 액션 메타 등록 (웹 버튼·텔레그램 버튼·자연어 취소 공용)
 */
function recordUndoableAction(userId, meta) {
    if (!userId || !meta || !meta.actionType) return null;
    const undoToken = makeUndoToken(userId);
    const entry = {
        undoToken,
        userId: String(userId),
        createdAt: Date.now(),
        ...meta
    };
    recentUndoMap.set(undoToken, entry);
    recentUndoMap.set(`latest:${userId}`, entry);
    if (meta.actionType === 'CALENDAR' && meta.id) {
        recentUndoMap.set(`latest_calendar:${userId}`, { ...entry, calendarId: meta.id });
    } else if (meta.actionType === 'HOSPITAL_VISIT' && meta.calendarEventId) {
        recentUndoMap.set(`latest_calendar:${userId}`, { ...entry, calendarId: meta.calendarEventId });
    }

    if (recentUndoMap.size > 200) {
        const now = Date.now();
        for (const [k, v] of recentUndoMap.entries()) {
            if (now - v.createdAt > UNDO_TTL_MS) recentUndoMap.delete(k);
        }
    }
    return undoToken;
}

function isUndoRequestPrompt(prompt) {
    if (!prompt || typeof prompt !== 'string') return false;
    return /(?:방금\s*(?:등록|추가|저장|입력|기록|작성)?(?:한\s*거|한것|거|것)?|아까\s*(?:등록|저장)한\s*거|이전\s*등록|마지막\s*등록)\s*(?:취소|되돌려|삭제|지워|원복)\s*(?:해줘|해\s*줘|해주세요|해|줘)?/i.test(prompt.trim());
}

/**
 * ↩️ 최근 생성 항목 실행 취소 (본인 소유 엄격 검증)
 */
async function undoRecentAction({ user, undoToken = null }) {
    const userId = user?.username;
    if (!userId) return { success: false, message: '로그인이 필요합니다.' };

    const key = undoToken || `latest:${userId}`;
    const entry = recentUndoMap.get(key);
    if (!entry) {
        return { success: false, message: '취소할 최근 등록 내역이 없거나 이미 취소되었습니다.' };
    }
    if (entry.userId !== userId && !isAdmin(user)) {
        return { success: false, message: '본인이 등록한 항목만 취소할 수 있습니다.' };
    }
    if (Date.now() - entry.createdAt > UNDO_TTL_MS) {
        recentUndoMap.delete(entry.undoToken);
        recentUndoMap.delete(`latest:${entry.userId}`);
        return { success: false, message: '등록 후 30분이 지나 자동 취소 가능 시간이 만료되었습니다.' };
    }

    try {
        let deleted = false;
        let label = entry.label || entry.actionType;

        if (entry.actionType === 'CALENDAR' && entry.id) {
            const res = await dbRun(portalDb, 'DELETE FROM calendar_events WHERE id = ? AND user_id = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
        } else if (entry.actionType === 'MEMO' && entry.id) {
            const res = await dbRun(portalDb, 'DELETE FROM user_memos WHERE id = ? AND user_id = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
        } else if (entry.actionType === 'BLOOD' && entry.id) {
            const res = await dbRun(db, 'DELETE FROM records WHERE id = ? AND user_id = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
        } else if (entry.actionType === 'FEVER_LOG' && entry.id) {
            const res = await dbRun(db, 'DELETE FROM health_fever_logs WHERE id = ? AND user_id = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
        } else if (entry.actionType === 'MEDICATION_CHECK' && entry.logId) {
            const res = await dbRun(
                db,
                'DELETE FROM health_medication_logs WHERE id = ? AND checked_by_user_id = ?',
                [entry.logId, entry.userId]
            );
            deleted = res.changes > 0;
            if (deleted && entry.medicationId && entry.prevRemainCount !== null && entry.prevRemainCount !== undefined) {
                await dbRun(
                    db,
                    `UPDATE health_medications
                     SET remain_count = ?, is_active = 1, completed_at = NULL, updated_at = datetime('now', 'localtime')
                     WHERE id = ?`,
                    [entry.prevRemainCount, entry.medicationId]
                );
            }
        } else if (entry.actionType === 'HOSPITAL_VISIT' && entry.id) {
            const res = await dbRun(db, 'DELETE FROM hospital_visits WHERE id = ? AND user_id = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
            if (entry.calendarEventId) {
                await dbRun(portalDb, 'DELETE FROM calendar_events WHERE id = ? AND user_id = ?', [entry.calendarEventId, entry.userId]).catch(() => {});
            }
        } else if (entry.actionType === 'WIKI_PUBLISH' && entry.slug) {
            if (entry.wasMerge && typeof entry.prevContentMd === 'string') {
                const res = await dbRun(
                    wikiDb,
                    `UPDATE wiki_pages SET content_md = ?, title = ?, category = ?, updated_at = datetime('now', 'localtime') WHERE slug = ?`,
                    [entry.prevContentMd, entry.prevTitle || entry.title, entry.prevCategory || '생활', entry.slug]
                );
                deleted = res.changes > 0;
            } else if (!entry.wasMerge) {
                const page = await dbGet(wikiDb, 'SELECT id FROM wiki_pages WHERE slug = ?', [entry.slug]);
                if (page) {
                    await dbRun(wikiDb, 'DELETE FROM wiki_revisions WHERE page_id = ?', [page.id]).catch(() => {});
                    const res = await dbRun(wikiDb, 'DELETE FROM wiki_pages WHERE id = ?', [page.id]);
                    deleted = res.changes > 0;
                }
            }
        } else if (entry.actionType === 'OUTING_WISH' && entry.id) {
            const res = isAdmin(user)
                ? await outingDbRun('DELETE FROM outing_places WHERE id = ?', [entry.id])
                : await outingDbRun('DELETE FROM outing_places WHERE id = ? AND created_by = ?', [entry.id, entry.userId]);
            deleted = res.changes > 0;
        } else if (entry.actionType === 'WIKI_TODO' && entry.id) {
            const res = await requestInternalJson({
                baseUrl: getInternalServiceUrls().wiki,
                path: `/api/wiki/todo/delete/${encodeURIComponent(String(entry.id))}`,
                method: 'POST',
                headers: {
                    'X-User-Role': isAdmin(user) ? 'admin' : 'family',
                    'X-User-Name': encodeURIComponent(user?.nickname || user?.username || '가족')
                },
                timeoutMs: 4000
            });
            deleted = Boolean(res.ok && res.data && res.data.success);
            if (deleted) invalidateWikiCalendarCache();
        } else if (entry.actionType === 'WIKI_DDAY' && entry.id) {
            const res = await requestInternalJson({
                baseUrl: getInternalServiceUrls().wiki,
                path: `/api/wiki/dday/delete/${encodeURIComponent(String(entry.id))}`,
                method: 'POST',
                headers: {
                    'X-User-Role': isAdmin(user) ? 'admin' : 'family',
                    'X-User-Name': encodeURIComponent(user?.nickname || user?.username || '가족')
                },
                timeoutMs: 4000
            });
            deleted = Boolean(res.ok && res.data && res.data.success);
            if (deleted) invalidateWikiCalendarCache();
        }

        recentUndoMap.delete(entry.undoToken);
        if (recentUndoMap.get(`latest:${entry.userId}`)?.undoToken === entry.undoToken) {
            recentUndoMap.delete(`latest:${entry.userId}`);
        }
        if (recentUndoMap.get(`latest_calendar:${entry.userId}`)?.undoToken === entry.undoToken) {
            recentUndoMap.delete(`latest_calendar:${entry.userId}`);
        }
        try { invalidateSummaryCache(); } catch (_) {}

        if (!deleted) {
            return { success: false, message: '이미 삭제되었거나 취소할 수 없는 상태입니다.' };
        }
        return {
            success: true,
            actionType: entry.actionType,
            message: `↩️ 방금 등록한 **${label}** 내역을 안전하게 취소(원복)했어요!`
        };
    } catch (err) {
        console.error('[aiActionUndo] 취소 실행 오류:', err);
        return { success: false, message: '등록 취소 처리 중 오류가 발생했습니다.' };
    }
}

/**
 * 📅 최근 30분 내 등록한 캘린더 일정 ID 조회 (후속 알람 변경용)
 */
function getLatestCalendarAction(userId) {
    if (!userId) return null;
    const key = `latest_calendar:${userId}`;
    const entry = recentUndoMap.get(key);
    if (!entry) return null;
    if (Date.now() - entry.createdAt > UNDO_TTL_MS) {
        recentUndoMap.delete(key);
        return null;
    }
    return {
        id: entry.calendarId,
        label: entry.label || '일정',
        createdAt: entry.createdAt
    };
}

module.exports = {
    recordUndoableAction,
    getLatestCalendarAction,
    isUndoRequestPrompt,
    undoRecentAction
};
