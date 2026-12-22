/**
 * ==============================================================================
 * 텔레그램 만능 인박스 — 사진 3대 신규 루트 실행/카드 서비스
 * (telegramVisionInbox.service.js)
 * ------------------------------------------------------------------------------
 * - prescription : 처방전·약봉투 -> health_medications 1탭 등록
 * - bp_monitor   : 혈압계 액정   -> records 1탭 혈압 기록 저장
 * - family_photo : 일상 사진     -> 반드시 [📸 가족 사진첩에 올리기] 확인 후 원본 업로드
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 12] 권한·범위·서명 검증
 * ==============================================================================
 */

const crypto = require('crypto');
const http = require('http');
const { db } = require('../db');
const { hasBloodPermission } = require('../ai/aiDataFetchersExtra.service');
const { downloadTelegramFileBuffer, editTelegramMessage, answerCallbackQuery } = require('./telegramTransport.service');
const { getTelegramInboxConfig } = require('./telegramInboxConfig.service');

const ALBUM_INTERNAL_PORT = parseInt(process.env.ALBUM_PORT || '3005', 10);
const DEFAULT_SLOTS = {
    1: ['08:00'],
    2: ['08:00', '18:30'],
    3: ['08:00', '12:30', '18:30'],
    4: ['08:00', '12:30', '18:30', '22:00']
};

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getKstNowDateTime() {
    const parts = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(new Date());
    const m = {};
    parts.forEach((p) => { m[p.type] = p.value; });
    const hh = Number(m.hour);
    const timing = hh < 11 ? 'morning' : (hh < 17 ? 'afternoon' : 'evening');
    return { dateTime: `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}`, date: `${m.year}-${m.month}-${m.day}`, timing };
}

function getExpectedAlbumInternalSecret() {
    const explicit = String(process.env.INTERNAL_API_SECRET || '').trim();
    if (explicit) return explicit;
    const jwtSecret = String(process.env.JWT_SECRET || '').trim();
    if (!jwtSecret) throw new Error('INTERNAL_SECRET_MISSING');
    return crypto
        .createHmac('sha256', jwtSecret)
        .update('jg-internal-telegram-album-v1')
        .digest('hex');
}

function postJsonToAlbumInternal(payload) {
    return new Promise((resolve, reject) => {
        const secret = getExpectedAlbumInternalSecret();
        const body = JSON.stringify(payload);
        const req = http.request({
            hostname: '127.0.0.1',
            port: ALBUM_INTERNAL_PORT,
            path: '/api/internal/telegram/upload',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
                'X-Internal-Secret': secret
            },
            timeout: 20000
        }, (res) => {
            let raw = '';
            res.on('data', (chunk) => { raw += chunk; });
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(raw);
                    if (res.statusCode >= 200 && res.statusCode < 300 && parsed.success) {
                        resolve(parsed);
                    } else {
                        reject(new Error(parsed.message || `ALBUM_HTTP_${res.statusCode}`));
                    }
                } catch (_) {
                    reject(new Error(`ALBUM_INVALID_RESPONSE_${res.statusCode}`));
                }
            });
        });
        req.on('timeout', () => { req.destroy(new Error('ALBUM_UPLOAD_TIMEOUT')); });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function isInboxDocType(docType) {
    return docType === 'prescription' || docType === 'bp_monitor' || docType === 'family_photo';
}

function sanitizeInboxExtraFields(parsed = {}) {
    const rawRx = parsed.prescription && typeof parsed.prescription === 'object' ? parsed.prescription : null;
    const prescription = rawRx ? {
        targetLabel: String(rawRx.targetLabel || '').trim().slice(0, 20) || '본인',
        hospitalName: String(rawRx.hospitalName || '').trim().slice(0, 40) || null,
        prescriptionDays: Number.isFinite(Number(rawRx.prescriptionDays)) && Number(rawRx.prescriptionDays) > 0
            ? Math.min(180, Math.round(Number(rawRx.prescriptionDays)))
            : null,
        drugs: Array.isArray(rawRx.drugs) ? rawRx.drugs.slice(0, 6).map((d) => ({
            name: String((d && d.name) || '').trim().slice(0, 60),
            dosageNote: String((d && d.dosageNote) || '').trim().slice(0, 60),
            timesPerDay: Math.min(4, Math.max(1, parseInt(d && d.timesPerDay, 10) || 3))
        })).filter((d) => d.name) : []
    } : null;
    const rawBp = parsed.bp && typeof parsed.bp === 'object' ? parsed.bp : null;
    const toIntOrNull = (v, min, max) => {
        const n = Number(v);
        return (Number.isFinite(n) && n >= min && n <= max) ? Math.round(n) : null;
    };
    const bp = rawBp ? {
        systolic: toIntOrNull(rawBp.systolic, 60, 260),
        diastolic: toIntOrNull(rawBp.diastolic, 30, 180),
        pulse: toIntOrNull(rawBp.pulse, 30, 220)
    } : null;
    return { prescription, bp };
}

function buildInboxCardHtml(result) {
    if (result.docType === 'prescription') {
        const rx = result.prescription || {};
        const drugs = Array.isArray(rx.drugs) ? rx.drugs : [];
        const lines = [
            '💊 <b>처방전·약봉투 분석 완료</b>',
            `• <b>제목</b>: ${escapeHtml(result.title)}`
        ];
        if (rx.targetLabel) lines.push(`• <b>대상</b>: ${escapeHtml(rx.targetLabel)}`);
        if (rx.hospitalName) lines.push(`• <b>병원/약국</b>: ${escapeHtml(rx.hospitalName)}`);
        if (rx.prescriptionDays) lines.push(`• <b>처방 일수</b>: ${Number(rx.prescriptionDays)}일분`);
        if (drugs.length > 0) {
            lines.push(`• <b>추출된 약 (${drugs.length}종)</b>:`);
            drugs.forEach((d) => {
                const extra = [d.timesPerDay ? `1일 ${d.timesPerDay}회` : '', d.dosageNote || ''].filter(Boolean).join(' · ');
                lines.push(`  - ${escapeHtml(d.name)}${extra ? ` (${escapeHtml(extra)})` : ''}`);
            });
        } else if (result.summary) {
            lines.push(`• <b>요약</b>: ${escapeHtml(result.summary)}`);
        }
        lines.push('\n👇 확인 후 버튼을 누르면 약 챙겨먹기에 바로 등록됩니다!');
        return lines.join('\n');
    }

    if (result.docType === 'bp_monitor') {
        const bp = result.bp || {};
        const lines = [
            '🩸 <b>혈압계 액정 분석 완료</b>',
            `• <b>수축기(최고)</b>: <b>${bp.systolic ? `${bp.systolic} mmHg` : '미인식'}</b>`,
            `• <b>이완기(최저)</b>: <b>${bp.diastolic ? `${bp.diastolic} mmHg` : '미인식'}</b>`,
            `• <b>맥박</b>: ${bp.pulse ? `${bp.pulse} bpm` : '미기록'}`
        ];
        if (result.summary) lines.push(`• <b>참고</b>: ${escapeHtml(result.summary)}`);
        lines.push('\n👇 수치가 맞는지 확인하고 저장 버튼을 눌러 주세요!');
        return lines.join('\n');
    }

    // family_photo: 절대 자동 업로드하지 않고 사용자 확인 버튼 제공
    const lines = [
        '📸 <b>가족·일상 사진으로 확인했어요</b>',
        `• <b>추천 제목</b>: ${escapeHtml(result.title)}`
    ];
    if (result.summary) lines.push(`• <b>한줄 설명</b>: ${escapeHtml(result.summary)}`);
    lines.push('\n👇 사진은 <b>자동으로 올라가지 않아요.</b> 올리시려면 아래 버튼을 눌러 주세요!');
    return lines.join('\n');
}

function buildInboxReplyMarkup(draftToken, result, inboxCfg = {}) {
    const rows = [];
    if (result.docType === 'prescription') {
        const hasDrugs = Boolean(result.prescription && Array.isArray(result.prescription.drugs) && result.prescription.drugs.length > 0);
        if (inboxCfg.prescription !== false && hasDrugs) {
            rows.push([{ text: '💊 약 챙겨먹기에 등록', callback_data: `cb:vision:rx_save:${draftToken}` }]);
        }
        rows.push([{ text: '📝 메모로 저장', callback_data: `cb:vision:memo:${draftToken}` }]);
    } else if (result.docType === 'bp_monitor') {
        const bp = result.bp || {};
        if (inboxCfg.bp_monitor !== false && bp.systolic && bp.diastolic) {
            rows.push([{ text: `🩸 혈압 저장 (${bp.systolic}/${bp.diastolic})`, callback_data: `cb:vision:bp_save:${draftToken}` }]);
        }
        rows.push([{ text: '📝 메모로 저장', callback_data: `cb:vision:memo:${draftToken}` }]);
    } else if (result.docType === 'family_photo') {
        if (inboxCfg.family_photo !== false) {
            rows.push([{ text: '📸 가족 사진첩에 올리기', callback_data: `cb:vision:album_save:${draftToken}` }]);
        }
        rows.push([{ text: '📝 메모로 저장', callback_data: `cb:vision:memo:${draftToken}` }]);
    }
    rows.push([{ text: '❌ 닫기', callback_data: `cb:vision:cancel:${draftToken}` }]);
    return { inline_keyboard: rows };
}

function addDaysKst(dateStr, days) {
    const d = new Date(`${dateStr}T12:00:00+09:00`);
    d.setUTCDate(d.getUTCDate() + days);
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d);
}

async function handleInboxVisionCallback({ token, cbQuery, action, draftToken, draft, userCtx, visionDraftStore }) {
    const chatId = String(cbQuery.message?.chat?.id || '');
    const msgId = cbQuery.message?.message_id;
    const inboxCfg = await getTelegramInboxConfig();
    const r = draft.result;

    if (action === 'rx_save') {
        if (inboxCfg.prescription === false) {
            await answerCallbackQuery(token, cbQuery.id, '⚙️ 관리자 설정에서 처방전 등록 기능이 꺼져 있어요.', true);
            return { status: 'denied', detail: 'rx_disabled' };
        }
        if (!hasBloodPermission(userCtx.user)) {
            await answerCallbackQuery(token, cbQuery.id, '🔒 건강 관리 권한이 있는 계정만 등록할 수 있어요.', true);
            return { status: 'denied', detail: 'rx_no_blood_perm' };
        }
        const rx = r.prescription || {};
        const drugs = Array.isArray(rx.drugs) ? rx.drugs.slice(0, 6) : [];
        if (!drugs.length) {
            await answerCallbackQuery(token, cbQuery.id, '등록할 약 이름이 추출되지 않았어요.', true);
            return { status: 'ignored', detail: 'rx_empty_drugs' };
        }

        const now = getKstNowDateTime();
        const days = rx.prescriptionDays ? Math.min(180, Math.max(1, parseInt(rx.prescriptionDays, 10))) : null;
        const endDate = days ? addDaysKst(now.date, Math.max(0, days - 1)) : null;
        const targetLabel = String(rx.targetLabel || '본인').trim().slice(0, 20) || '본인';
        const userId = userCtx.user?.username || 'admin';
        const insertedNames = [];

        for (const d of drugs) {
            const medName = String(d.name || '').trim().slice(0, 60);
            if (!medName) continue;
            const timesPerDay = Math.min(4, Math.max(1, parseInt(d.timesPerDay, 10) || 3));
            const slotsJson = JSON.stringify(DEFAULT_SLOTS[timesPerDay] || DEFAULT_SLOTS[3]);
            const totalDoses = days ? days * timesPerDay : null;
            const note = [d.dosageNote || '', rx.hospitalName || ''].filter(Boolean).join(' · ').slice(0, 120);

            await dbRun(
                `INSERT INTO health_medications
                 (user_id, target_label, med_name, dosage_note, med_type, schedule_mode, weekday_times, weekend_times, start_date, end_date, remain_count, prescription_days, total_doses, share_with_family, is_active)
                 VALUES (?, ?, ?, ?, ?, 'fixed', ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
                [
                    userId, targetLabel, medName, note, days ? 'course' : 'daily',
                    slotsJson, slotsJson, days ? now.date : null, endDate,
                    totalDoses, days, totalDoses
                ]
            );
            insertedNames.push(medName);
        }

        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, `💊 약 ${insertedNames.length}종을 등록했어요!`);
        const html = [
            `💊 <b>약 챙겨먹기에 ${insertedNames.length}종을 등록했어요!</b>`,
            `• <b>대상</b>: ${escapeHtml(targetLabel)}${days ? ` · ${days}일분` : ''}`,
            ...insertedNames.map((n) => `  - ${escapeHtml(n)}`),
            '',
            '👉 <a href="https://j-jg.cc/go/blood?path=/dashboard.html%23meds">약 챙겨먹기에서 확인하기</a>'
        ].join('\n');
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, html);
        return { status: 'ok', detail: `vision_rx_save:${insertedNames.length}` };
    }

    if (action === 'bp_save') {
        if (inboxCfg.bp_monitor === false) {
            await answerCallbackQuery(token, cbQuery.id, '⚙️ 관리자 설정에서 혈압 저장 기능이 꺼져 있어요.', true);
            return { status: 'denied', detail: 'bp_disabled' };
        }
        if (!hasBloodPermission(userCtx.user)) {
            await answerCallbackQuery(token, cbQuery.id, '🔒 건강 관리 권한이 있는 계정만 저장할 수 있어요.', true);
            return { status: 'denied', detail: 'bp_no_blood_perm' };
        }
        const bp = r.bp || {};
        const sys = Number(bp.systolic);
        const dia = Number(bp.diastolic);
        const pulse = bp.pulse ? Number(bp.pulse) : null;
        if (!Number.isFinite(sys) || sys < 60 || sys > 260 || !Number.isFinite(dia) || dia < 30 || dia > 180) {
            await answerCallbackQuery(token, cbQuery.id, '수축기/이완기 혈압 범위가 올바르지 않아요.', true);
            return { status: 'error', detail: 'bp_out_of_range' };
        }
        const safePulse = (pulse && Number.isFinite(pulse) && pulse >= 30 && pulse <= 220) ? Math.round(pulse) : null;
        const now = getKstNowDateTime();
        const userId = userCtx.user?.username || 'admin';

        await dbRun(
            `INSERT INTO records (user_id, systolic, diastolic, pulse, measured_at, timing)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [userId, Math.round(sys), Math.round(dia), safePulse, now.dateTime, now.timing]
        );

        visionDraftStore.delete(draftToken);
        await answerCallbackQuery(token, cbQuery.id, `🩸 혈압 ${Math.round(sys)}/${Math.round(dia)} 저장 완료!`);
        const html = [
            '🩸 <b>혈압 기록을 저장했어요!</b>',
            `• <b>수치</b>: <b>${Math.round(sys)} / ${Math.round(dia)} mmHg</b>${safePulse ? ` (맥박 ${safePulse} bpm)` : ''}`,
            `• <b>측정 시각</b>: ${now.dateTime}`,
            '',
            '👉 <a href="https://j-jg.cc/go/blood?path=/dashboard.html%23bp">혈압 관리 대시보드 보기</a>'
        ].join('\n');
        if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, html);
        return { status: 'ok', detail: `vision_bp_save:${Math.round(sys)}/${Math.round(dia)}` };
    }

    if (action === 'album_save') {
        if (inboxCfg.family_photo === false) {
            await answerCallbackQuery(token, cbQuery.id, '⚙️ 관리자 설정에서 가족 사진첩 업로드가 꺼져 있어요.', true);
            return { status: 'denied', detail: 'album_disabled' };
        }
        const fileId = draft.highResFileId || draft.analysisFileId;
        if (!fileId) {
            await answerCallbackQuery(token, cbQuery.id, '원본 사진 정보를 찾을 수 없어요. 다시 보내 주세요.', true);
            return { status: 'error', detail: 'album_missing_file_id' };
        }
        try {
            const imgBuf = await downloadTelegramFileBuffer(token, fileId);
            const caption = String(draft.caption || r.summary || r.title || '').trim().slice(0, 350);
            const uploaded = await postJsonToAlbumInternal({
                imageBase64: imgBuf.toString('base64'),
                filename: `tg_${Date.now()}.jpg`,
                caption,
                tags: '텔레그램',
                portalUsername: userCtx.user?.username || 'admin',
                uploaderLabel: userCtx.user?.nickname || userCtx.user?.username || '가족'
            });
            visionDraftStore.delete(draftToken);
            await answerCallbackQuery(token, cbQuery.id, '📸 가족 사진첩에 올렸어요!');
            const html = [
                '📸 <b>고화질 원본을 가족 사진첩에 올렸어요!</b>',
                caption ? `• <b>설명</b>: ${escapeHtml(caption)}` : '',
                `• <b>게시물 번호</b>: #${uploaded.photo?.id || '-'}`,
                '',
                '👉 <a href="https://j-jg.cc/go/album">가족 앨범에서 보기</a>'
            ].filter(Boolean).join('\n');
            if (chatId && msgId) await editTelegramMessage(token, chatId, msgId, html);
            return { status: 'ok', detail: `vision_album_save:${uploaded.photo?.id || 'ok'}` };
        } catch (err) {
            console.error('⚠️ [Telegram Inbox] 사진첩 업로드 오류:', err.message);
            await answerCallbackQuery(token, cbQuery.id, '⚠️ 가족 사진첩 업로드에 실패했어요.', true);
            return { status: 'error', detail: String(err.message || 'album_upload_failed').slice(0, 80) };
        }
    }

    return null;
}

module.exports = {
    isInboxDocType,
    sanitizeInboxExtraFields,
    buildInboxCardHtml,
    buildInboxReplyMarkup,
    handleInboxVisionCallback
};
