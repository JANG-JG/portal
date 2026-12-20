/**
 * 💊📚 JG 포털 AI 비서 - 건강(복약·체온·병원) & 위키 자연어 생성 액션 서비스 (aiHealthWikiActions.service.js)
 * - 약 복용 완료 체크, 아이 체온 기록, 병원 진료·다음 예약(+캘린더 연동), 가족 위키 자연어 발행/병합
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 권한 및 입력 검증 준수
 */

const { db, portalDb } = require('../db');
const { encryptCalendarText } = require('../crypto.service');
const { invalidateSummaryCache } = require('../portalSummary.service');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { createWikiPage, searchWikiContent, getWikiPageDetail, updateWikiPage } = require('../wikiSummary.service');
const { ADMIN_USERS } = require('../../config/constants');

function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin' || (user.username && ADMIN_USERS.has(user.username));
}

function hasBloodAccess(user) {
    return Boolean(user && (isAdminUser(user) || isServiceAllowed(user, 'blood')));
}

function hasWikiAccess(user) {
    return Boolean(user && (isAdminUser(user) || isServiceAllowed(user, 'wiki')));
}

function getKstNow() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    const kst = new Date(utc + (9 * 60 * 60000));
    const y = kst.getFullYear();
    const m = String(kst.getMonth() + 1).padStart(2, '0');
    const d = String(kst.getDate()).padStart(2, '0');
    const hh = String(kst.getHours()).padStart(2, '0');
    const mm = String(kst.getMinutes()).padStart(2, '0');
    return { dateStr: `${y}-${m}-${d}`, timeStr: `${hh}:${mm}`, dateTimeStr: `${y}-${m}-${d} ${hh}:${mm}`, kst };
}

function dbGet(targetDb, sql, params = []) {
    return new Promise((resolve, reject) => {
        targetDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
    });
}

function dbAll(targetDb, sql, params = []) {
    return new Promise((resolve, reject) => {
        targetDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
}

function dbRun(targetDb, sql, params = []) {
    return new Promise((resolve, reject) => {
        targetDb.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

/**
 * 💊 1. 약 복용 완료 체크 파서 & 실행기
 */
function isMedicationCheckCommand(prompt) {
    const text = String(prompt || '').trim();
    if (/(어때|먹었나|먹었니|먹었어\?|남았|확인해\s*줘|알려|조회|언제|며칠)/.test(text)) return false;
    return /(?:아침|점심|저녁|밤|오늘|방금)?\s*(?:혈압)?약\s*(?:을|를)?\s*(?:(?:먹었어|먹었다|먹음|먹었어요|챙겼어|챙겨\s*먹었어|다\s*먹었어)(?:\s*(?:체크|기록|완료)\s*(?:해\s*줘|해줘|해주세요|해|줘)?)?|복용\s*(?:완료|체크|했어|했어요)(?:\s*(?:해\s*줘|해줘|해주세요|해|줘)?)?)[.!]?$/i.test(text);
}

async function prepareMedicationCheckCandidate(prompt, user) {
    if (!hasBloodAccess(user)) {
        return { ok: false, message: '건강 관리 서비스 접근 권한이 없어 약 복용을 기록할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const adminFlag = isAdminUser(user) ? 1 : 0;
    const now = getKstNow();

    const meds = await dbAll(
        db,
        `SELECT * FROM health_medications WHERE is_active = 1 AND (user_id = ? OR share_with_family = 1 OR ? = 1) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, id DESC LIMIT 10`,
        [userId, adminFlag, userId]
    );
    if (!meds.length) {
        return { ok: false, message: '현재 등록되어 있는 복용 중인 약이 없습니다. 건강 관리에서 약을 먼저 등록해 주세요!' };
    }

    const matched = meds.find((m) => prompt.includes(m.med_name) || (m.target_label && prompt.includes(m.target_label))) || meds[0];
    const slotTime = /아침/.test(prompt) ? '08:00' : (/점심/.test(prompt) ? '12:30' : (/저녁|밤/.test(prompt) ? '19:00' : now.timeStr));

    const existing = await dbGet(
        db,
        `SELECT id FROM health_medication_logs WHERE medication_id = ? AND log_date = ? AND slot_time = ?`,
        [matched.id, now.dateStr, slotTime]
    );
    if (existing) {
        return { ok: true, alreadyTaken: true, medName: matched.med_name, slotTime };
    }

    return {
        ok: true,
        alreadyTaken: false,
        medicationId: matched.id,
        medName: matched.med_name,
        targetLabel: matched.target_label || '본인',
        remainCount: matched.remain_count,
        dateStr: now.dateStr,
        slotTime
    };
}

async function executeConfirmedMedicationCheck({ medicationId, slotTime, dateStr }, user) {
    if (!hasBloodAccess(user)) {
        return { success: false, message: '건강 관리 서비스 접근 권한이 없어 약 복용을 기록할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const adminFlag = isAdminUser(user) ? 1 : 0;
    const now = getKstNow();
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : now.dateStr;
    const targetSlot = /^\d{2}:\d{2}$/.test(String(slotTime || '')) ? String(slotTime) : now.timeStr;

    const matched = await dbGet(
        db,
        `SELECT * FROM health_medications WHERE id = ? AND is_active = 1 AND (user_id = ? OR share_with_family = 1 OR ? = 1) LIMIT 1`,
        [Number(medicationId), userId, adminFlag]
    );
    if (!matched) {
        return { success: false, message: '해당 약 정보를 찾을 수 없거나 접근 권한이 없어요.' };
    }

    const existing = await dbGet(
        db,
        `SELECT id FROM health_medication_logs WHERE medication_id = ? AND log_date = ? AND slot_time = ?`,
        [matched.id, targetDate, targetSlot]
    );
    if (existing) {
        return {
            success: true,
            actionType: 'MEDICATION_CHECK',
            message: `✅ **${matched.med_name}** (${targetSlot}) 복용은 오늘 이미 완료로 기록되어 있어요!`
        };
    }

    const ins = await dbRun(
        db,
        `INSERT INTO health_medication_logs (medication_id, user_id, checked_by_user_id, log_date, slot_time, status, taken_at)
         VALUES (?, ?, ?, ?, ?, 'taken', datetime('now', 'localtime'))`,
        [matched.id, matched.user_id, userId, targetDate, targetSlot]
    );

    const prevRemainCount = matched.remain_count;
    let remainMsg = '';
    if (prevRemainCount !== null && prevRemainCount !== undefined) {
        const nextRemain = Math.max(0, Number(prevRemainCount) - 1);
        await dbRun(
            db,
            `UPDATE health_medications SET remain_count = ?, is_active = CASE WHEN med_type = 'course' AND ? = 0 THEN 0 ELSE is_active END, updated_at = datetime('now', 'localtime') WHERE id = ?`,
            [nextRemain, nextRemain, matched.id]
        );
        remainMsg = `\n- **남은 횟수**: ${nextRemain}회`;
    }

    try { invalidateSummaryCache(); } catch (_) {}
    const targetTag = matched.target_label && matched.target_label !== '본인' ? `[${matched.target_label}] ` : '';
    return {
        success: true,
        actionType: 'MEDICATION_CHECK',
        undoMeta: {
            actionType: 'MEDICATION_CHECK',
            logId: ins.lastID,
            medicationId: matched.id,
            prevRemainCount,
            label: `${targetTag}${matched.med_name} 복용 체크`
        },
        message: `💊 **${targetTag}${matched.med_name}** 복용 완료를 기록했어요!\n\n- **복용 날짜**: ${targetDate}\n- **체크 시간**: ${targetSlot}${remainMsg}\n\n👉 [**약 챙겨먹기 바로가기**](/go/blood?path=/dashboard.html#meds)`
    };
}

async function executeMedicationCheckAction(prompt, user) {
    if (!hasBloodAccess(user)) {
        return { success: false, message: '건강 관리 서비스 접근 권한이 없어 약 복용을 기록할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const adminFlag = isAdminUser(user) ? 1 : 0;
    const now = getKstNow();

    const meds = await dbAll(
        db,
        `SELECT * FROM health_medications WHERE is_active = 1 AND (user_id = ? OR share_with_family = 1 OR ? = 1) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, id DESC LIMIT 10`,
        [userId, adminFlag, userId]
    );
    if (!meds.length) {
        return { success: false, message: '현재 등록되어 있는 복용 중인 약이 없습니다. 건강 관리에서 약을 먼저 등록해 주세요!' };
    }

    const matched = meds.find((m) => prompt.includes(m.med_name) || (m.target_label && prompt.includes(m.target_label))) || meds[0];
    const slotTime = /아침/.test(prompt) ? '08:00' : (/점심/.test(prompt) ? '12:30' : (/저녁|밤/.test(prompt) ? '19:00' : now.timeStr));

    const existing = await dbGet(
        db,
        `SELECT id FROM health_medication_logs WHERE medication_id = ? AND log_date = ? AND slot_time = ?`,
        [matched.id, now.dateStr, slotTime]
    );
    if (existing) {
        return {
            success: true,
            actionType: 'MEDICATION_CHECK',
            message: `✅ **${matched.med_name}** (${slotTime}) 복용은 오늘 이미 완료로 기록되어 있어요!`
        };
    }

    const ins = await dbRun(
        db,
        `INSERT INTO health_medication_logs (medication_id, user_id, checked_by_user_id, log_date, slot_time, status, taken_at)
         VALUES (?, ?, ?, ?, ?, 'taken', datetime('now', 'localtime'))`,
        [matched.id, matched.user_id, userId, now.dateStr, slotTime]
    );

    const prevRemainCount = matched.remain_count;
    let remainMsg = '';
    if (prevRemainCount !== null && prevRemainCount !== undefined) {
        const nextRemain = Math.max(0, Number(prevRemainCount) - 1);
        await dbRun(
            db,
            `UPDATE health_medications SET remain_count = ?, is_active = CASE WHEN med_type = 'course' AND ? = 0 THEN 0 ELSE is_active END, updated_at = datetime('now', 'localtime') WHERE id = ?`,
            [nextRemain, nextRemain, matched.id]
        );
        remainMsg = `\n- **남은 횟수**: ${nextRemain}회`;
    }

    try { invalidateSummaryCache(); } catch (_) {}
    const targetTag = matched.target_label && matched.target_label !== '본인' ? `[${matched.target_label}] ` : '';
    return {
        success: true,
        actionType: 'MEDICATION_CHECK',
        undoMeta: {
            actionType: 'MEDICATION_CHECK',
            logId: ins.lastID,
            medicationId: matched.id,
            prevRemainCount,
            label: `${targetTag}${matched.med_name} 복용 체크`
        },
        message: `💊 **${targetTag}${matched.med_name}** 복용 완료를 기록했어요!\n\n- **복용 날짜**: ${now.dateStr}\n- **체크 시간**: ${slotTime}${remainMsg}\n\n👉 [**약 챙겨먹기 바로가기**](/go/blood?path=/dashboard.html#meds)`
    };
}

/**
 * 🌡️ 2. 아이 체온 빠른 기록 파서 & 실행기
 */
function parseFeverAction(prompt) {
    const text = String(prompt || '').trim();
    if (!/(체온|열|미열|고열)/.test(text)) return null;
    if (/(어때|몇\s*도였|알려|조회|확인|기록\s*보여)/.test(text)) return null;
    if (!/(기록|저장|등록|적어|입력|쟀어|나왔어)/.test(text)) return null;

    const m = text.match(/\b(3[4-9]|4[0-2])(?:\.(\d))?\s*(?:도|℃|°c)?/i);
    if (!m) return null;
    const temp = parseFloat(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]);
    if (isNaN(temp) || temp < 34.0 || temp > 42.5) return null;
    return { temp, promptText: text };
}

async function executeFeverAction(parsed, user) {
    if (!hasBloodAccess(user)) {
        return { success: false, message: '건강 관리 서비스 접근 권한이 없어 아이 체온을 기록할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const profiles = await dbAll(db, `SELECT child_label FROM health_child_profiles ORDER BY child_label ASC`);
    const matchedChild = profiles.find((p) => parsed.promptText.includes(p.child_label));
    const childLabel = matchedChild ? matchedChild.child_label : (profiles[0]?.child_label || '첫째');
    const now = getKstNow();

    const ins = await dbRun(
        db,
        `INSERT INTO health_fever_logs (user_id, child_label, fever_temp, drug_subtype, drug_name, logged_by_user_id, taken_at, memo)
         VALUES (?, ?, ?, 'temp_only', '', ?, ?, 'AI 대화 기록')`,
        [userId, childLabel, parsed.temp, userId, now.dateTimeStr]
    );
    try { invalidateSummaryCache(); } catch (_) {}

    const statusBadge = parsed.temp >= 38.0 ? '발열 주의 🔥' : (parsed.temp >= 37.5 ? '미열 🌡️' : '정상 체온 🟢');
    return {
        success: true,
        actionType: 'FEVER_LOG',
        undoMeta: { actionType: 'FEVER_LOG', id: ins.lastID, label: `${childLabel} 체온 ${parsed.temp}°C` },
        message: `🌡️ **${childLabel}** 아이 체온을 기록했어요!\n\n- **측정 체온**: **${parsed.temp}°C** (${statusBadge})\n- **측정 시각**: ${now.dateTimeStr}\n\n👉 [**아이 해열·체온 바로가기**](/go/blood?path=/dashboard.html#fever)`
    };
}

/**
 * 🏥 3. 병원 진료·다음 예약일 등록 (+ 포털 캘린더 자동 연동)
 */
function parseHospitalAction(prompt, parseKoreanDateTimeFn) {
    const text = String(prompt || '').trim();
    if (!/(병원|의원|클리닉|소아과|치과|내과|안과|이비인후과|피부과|정형외과|진료|외래)/.test(text)) return null;
    if (/(어때|알려|조회|확인|추천|찾아|어디)/.test(text) && !/(등록|추가|저장|기록|예약)/.test(text)) return null;
    if (!/(예약|진료|방문)\s*(?:일|날짜)?.*?(등록|추가|저장|기록|잡아)|(?:병원|의원|소아과|치과|내과|안과|이비인후과).*?(?:예약|진료)\s*(등록|추가|저장|기록)/i.test(text)) {
        return null;
    }

    const dt = parseKoreanDateTimeFn(text);
    if (!dt.dateFound) return null;

    const hospMatch = text.match(/([가-힣a-zA-Z0-9]+(?:병원|의원|소아과|치과|내과|안과|이비인후과|피부과|정형외과|클리닉))/);
    const hospitalName = hospMatch ? hospMatch[1] : '병원 진료';
    const isFamilyShared = /(아이|첫째|둘째|아기|아들|딸|소아과|가족\s*공유|공유)/.test(text) ? 1 : 0;
    const targetLabel = /(아이|첫째|둘째|아기|소아과)/.test(text) ? '아이' : '본인';

    return {
        hospitalName,
        nextVisitDate: dt.dateStr,
        eventTime: dt.eventTime || '',
        isAllDay: dt.isAllDay,
        isFamilyShared,
        targetLabel
    };
}

async function executeHospitalAction(parsed, user) {
    if (!hasBloodAccess(user)) {
        return { success: false, message: '건강 관리 서비스 접근 권한이 없어 병원 예약을 기록할 수 없어요.' };
    }
    const userId = user.username || 'admin';
    const today = getKstNow().dateStr;

    const hospIns = await dbRun(
        db,
        `INSERT INTO hospital_visits (user_id, visit_date, hospital_name, department, memo, next_visit_date, target_label, share_with_family)
         VALUES (?, ?, ?, '', 'AI 대화로 등록된 다음 예약', ?, ?, ?)`,
        [userId, today, parsed.hospitalName, parsed.nextVisitDate, parsed.targetLabel, parsed.isFamilyShared]
    );

    const calTitle = `${parsed.hospitalName} 예약${parsed.targetLabel !== '본인' ? ` (${parsed.targetLabel})` : ''}`;
    const encTitle = encryptCalendarText(calTitle, userId, parsed.isFamilyShared);
    const encMemo = encryptCalendarText('건강 관리 병원 예약 자동 연동', userId, parsed.isFamilyShared);
    const calIns = await dbRun(
        portalDb,
        `INSERT INTO calendar_events (user_id, title, event_date, event_time, category, color, memo, is_all_day, is_family, notify_timing, notify_repeat)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '1hour_before', 1)`,
        [
            userId,
            encTitle,
            parsed.nextVisitDate,
            parsed.eventTime,
            parsed.isFamilyShared ? '가족' : '중요',
            parsed.isFamilyShared ? '#ec4899' : '#ef4444',
            encMemo,
            parsed.isAllDay ? 1 : 0,
            parsed.isFamilyShared
        ]
    );

    try { invalidateSummaryCache(); } catch (_) {}
    const shareBadge = parsed.isFamilyShared ? '가족 공유 👨‍👩‍👧‍👦' : '개인 비공개 🔒';
    return {
        success: true,
        actionType: 'HOSPITAL_VISIT',
        undoMeta: {
            actionType: 'HOSPITAL_VISIT',
            id: hospIns.lastID,
            calendarEventId: calIns.lastID,
            label: `${parsed.hospitalName} (${parsed.nextVisitDate}) 예약`
        },
        message: `🏥 **${parsed.hospitalName}** 다음 진료 예약을 등록하고 포털 캘린더에도 함께 추가했어요!\n\n- **예약 날짜**: ${parsed.nextVisitDate}${parsed.eventTime ? ` ${parsed.eventTime}` : ''}\n- **대상 / 공개**: ${parsed.targetLabel} (${shareBadge})\n\n👉 [**병원 일정 바로가기**](/go/blood?path=/dashboard.html#hospital) · [**캘린더 보기**](/calendar)`
    };
}

/**
 * 📚 4. 자연어 가족 위키 작성·병합 실행기 (웹 스트리밍·텔레그램 공통)
 */
async function tryExecuteWikiAction({ prompt, history = [], user, userName }) {
    const cleanPrompt = String(prompt || '').trim();
    const hasPastParticiple = /(저장된|등록된|작성된|기록된|올려진|남겨진|적혀\s*있는|적힌)/.test(cleanPrompt);
    const hasQueryOrRead = /(찾아|검색|조회|알려\s*(줘|주세요|줄래|주라|달라)|보여\s*(줘|주세요|줄래|달라)|뭐\s*있|무엇이|어떤|요약|정리\s*(해|해줘|해\s*주세요|부탁|해달라|해\s*달라)|안\s*될까|왜\s*안|확인|추천)/i.test(cleanPrompt);
    const WIKI_INTENT_REGEX = /(위키|wiki)\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i;
    const isPureWriteCommand = /(위키|wiki).*?(저장|등록|작성|기록|추가|올려|남겨|발행)\s*(해줘|해라|해주세요|부탁|바람|하기)$/i.test(cleanPrompt)
        && !hasPastParticiple && !/(찾아|검색|조회|요약|정리|안\s*될까|왜\s*안|추천|알려)/.test(cleanPrompt);
    const isReferentialWrite = /(이거|이\s*내용|방금\s*내용|위\s*내용|앞의\s*내용).*위키\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i.test(cleanPrompt);

    const isWikiIntent = !hasPastParticiple && (!hasQueryOrRead ? (WIKI_INTENT_REGEX.test(cleanPrompt) || isReferentialWrite) : isPureWriteCommand);
    if (!isWikiIntent) return null;

    if (!hasWikiAccess(user)) {
        return { handled: true, success: false, actionType: 'WIKI_PUBLISH', message: '🔒 가족 위키 작성 권한이 허용되어 있지 않아요.' };
    }

    let targetContent = '';
    let targetTitle = '';
    const stripped = cleanPrompt.replace(WIKI_INTENT_REGEX, '').trim();
    if (stripped.length >= 15 && !isReferentialWrite) {
        targetContent = stripped;
        targetTitle = stripped.split(/[\n,.]/)[0].slice(0, 30).trim();
    } else if (Array.isArray(history) && history.length > 0) {
        const lastAssistant = [...history].reverse().find((h) => h && h.role === 'assistant' && h.content);
        const lastUser = [...history].reverse().find((h) => h && h.role === 'user' && h.content && !WIKI_INTENT_REGEX.test(h.content));
        if (lastAssistant) {
            targetContent = lastAssistant.content;
            if (lastUser) targetTitle = lastUser.content.slice(0, 30);
        }
    }

    if (!targetContent || targetContent.length < 5) {
        return {
            handled: true,
            success: false,
            actionType: 'WIKI_PUBLISH',
            message: '어떤 내용을 가족 위키에 저장할까요? 저장하고 싶은 내용을 말씀하시거나, 대화 답변 직후에 **"방금 내용 위키에 저장해줘"**라고 말씀해 주세요!'
        };
    }

    let candidateDoc = null;
    try {
        const candidates = await searchWikiContent(targetTitle || targetContent.slice(0, 80), 1);
        if (Array.isArray(candidates) && candidates.length > 0 && candidates[0].slug) {
            candidateDoc = await getWikiPageDetail(candidates[0].slug);
        }
    } catch (_) {}

    const { smartMergeOrDraftWiki } = require('../aiAssistant.service');
    const processed = await smartMergeOrDraftWiki({
        newContent: targetContent,
        newTitle: targetTitle,
        candidateDoc,
        userName: userName || '가족'
    });

    if (processed.action === 'merge' && candidateDoc) {
        const updateRes = await updateWikiPage({
            slug: candidateDoc.slug,
            content_md: processed.content_md,
            title: processed.title,
            category: processed.category,
            change_summary: processed.merge_summary || 'AI 대화 자동 보강',
            author: userName || '가족'
        });
        return {
            handled: true,
            success: true,
            actionType: 'WIKI_PUBLISH',
            undoMeta: {
                actionType: 'WIKI_PUBLISH',
                wasMerge: true,
                slug: candidateDoc.slug,
                prevContentMd: candidateDoc.content_md || '',
                prevTitle: candidateDoc.title || processed.title,
                prevCategory: candidateDoc.category || '생활',
                label: `위키 문서 '${processed.title}' 보강`
            },
            message: `📚 가족 위키 문서 **[${processed.category}] ${processed.title}**에 새 내용을 누적 보강했어요!\n\n- **보강 요약**: ${processed.merge_summary || '최신 정보 반영'}\n\n👉 [**위키 문서 바로가기**](${updateRes.view_url || `/wiki/${candidateDoc.slug}`})`
        };
    }

    const saveRes = await createWikiPage({
        category: processed.category || '생활',
        title: processed.title,
        content_md: processed.content_md,
        slug: processed.slug
    });
    const finalSlug = saveRes.slug || processed.slug;
    const finalTitle = saveRes.title || processed.title;
    return {
        handled: true,
        success: true,
        actionType: 'WIKI_PUBLISH',
        undoMeta: {
            actionType: 'WIKI_PUBLISH',
            wasMerge: false,
            slug: finalSlug,
            label: `새 위키 문서 '${finalTitle}'`
        },
        message: `📚 가족 위키 새 문서 **[${saveRes.category || processed.category}] ${finalTitle}**을 발행했어요!\n\n👉 [**위키 문서 바로가기**](${saveRes.view_url || `/wiki/${finalSlug}`})`
    };
}

module.exports = {
    hasBloodAccess,
    hasWikiAccess,
    isMedicationCheckCommand,
    prepareMedicationCheckCandidate,
    executeConfirmedMedicationCheck,
    executeMedicationCheckAction,
    parseFeverAction,
    executeFeverAction,
    parseHospitalAction,
    executeHospitalAction,
    tryExecuteWikiAction
};
