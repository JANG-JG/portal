/**
 * 💬 텔레그램 나들이·맛집 퀵-드롭 저장 및 주말 추천 명령 핸들러 (telegramOuting.service.js)
 * - /나들이, /맛집, /장소 [링크 또는 메모] -> AI/카카오 자동 정리 후 outing.db 즉시 저장
 * - 일반 채팅에 네이버·카카오맵 링크만 던져도 자동 감지하여 위시리스트 저장
 * - /주말추천 -> 날씨 + 가족 일정 기반 이번 주말 후보 3곳 회신
 */
const { parseOutingInput } = require('../outing/outingParser.service');
const { dbRun, writeOutingLog } = require('../outing/outingDb.service');
const { getOrCreateWeekendRecommendation } = require('../outing/outingRecommender.service');

const MAP_URL_PATTERN = /https?:\/\/(?:naver\.me|map\.naver\.com|m\.place\.naver\.com|place\.map\.kakao\.com|map\.kakao\.com|kko\.to)\/[^\s<>"']+/i;

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getIndoorLabel(v) {
    if (v === 'indoor') return '🏠 실내';
    if (v === 'outdoor') return '☀️ 야외';
    return '🌤️ 실내외';
}

async function saveParsedOutingFromTelegram(rawInput, username) {
    const parsed = await parseOutingInput(rawInput, username);
    const name = String(parsed.name || '').trim().slice(0, 80);
    if (!name) {
        throw new Error('장소 이름을 추출하지 못했어요.');
    }

    const result = await dbRun(
        `INSERT INTO outing_places
         (name, category, status, region, address, lat, lng, indoor_outdoor, tags_json, source_url, ai_summary, memo, estimated_cost, ai_enriched, created_by)
         VALUES (?, ?, 'wishlist', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
            name,
            parsed.category || '나들이',
            parsed.region || '',
            parsed.address || '',
            Number.isFinite(parsed.lat) ? parsed.lat : null,
            Number.isFinite(parsed.lng) ? parsed.lng : null,
            parsed.indoor_outdoor || 'both',
            JSON.stringify(Array.isArray(parsed.tags) ? parsed.tags : []),
            parsed.source_url || '',
            parsed.ai_summary || '',
            parsed.memo || '',
            parsed.ai_enriched ? 1 : 0,
            username
        ]
    );

    writeOutingLog('telegram_save', parsed.ai_mode === 'hp17_llm' ? 'ok' : 'fallback', username, `#${result.lastID} ${name}`);

    const tagsText = Array.isArray(parsed.tags) && parsed.tags.length > 0
        ? `• 태그: ${escapeHtml(parsed.tags.join(', '))}`
        : '';
    const modeNote = parsed.ai_mode === 'hp17_llm' ? '✨ AI 정리 완료' : '⚡ 빠른 자동 정리';
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');

    return [
        `🗺️ <b>나들이·맛집 위시리스트에 저장했어요!</b> (#${result.lastID})`,
        `• 장소: <b>${escapeHtml(name)}</b>`,
        `• 분류: ${escapeHtml(parsed.category || '나들이')} · ${getIndoorLabel(parsed.indoor_outdoor)}`,
        parsed.region ? `• 지역: ${escapeHtml(parsed.region)}` : '',
        parsed.address ? `• 주소: ${escapeHtml(parsed.address)}` : '',
        tagsText,
        parsed.ai_summary ? `• 요약: ${escapeHtml(parsed.ai_summary)}` : '',
        `• 방식: ${modeNote}`,
        '',
        `👉 <a href="${baseUrl}/outing">우리 가족 나들이·맛집에서 보기</a>`
    ].filter(Boolean).join('\n');
}

async function handleOutingSaveCommand(argText, authUser) {
    const clean = String(argText || '').trim();
    if (!clean) {
        return [
            '🗺️ <b>나들이·맛집 빠른 저장</b>',
            '네이버·카카오맵 링크나 장소 메모를 함께 보내주세요!',
            '예: <code>/맛집 계룡 산골칼국수 주차 편함</code>',
            '예: <code>/나들이 https://naver.me/...</code>'
        ].join('\n');
    }
    const username = authUser?.portalUsername || 'upt0731';
    return saveParsedOutingFromTelegram(clean, username);
}

async function handleWeekendRecommendCommand(authUser) {
    const username = authUser?.portalUsername || 'upt0731';
    const rec = await getOrCreateWeekendRecommendation({ actor: username, currentUserId: username });
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');

    const sat = rec.weather?.sat;
    const sun = rec.weather?.sun;
    const weatherParts = [];
    if (sat) weatherParts.push(`토 ${sat.icon}${sat.condition}(${sat.min}~${sat.max})`);
    if (sun) weatherParts.push(`일 ${sun.icon}${sun.condition}(${sun.min}~${sun.max})`);

    const lines = [
        `🌤️ <b>이번 주말 나들이·맛집 추천</b> (${escapeHtml(rec.weekend_sat)} ~ ${escapeHtml(rec.weekend_sun)})`,
        weatherParts.length ? `• 날씨: ${escapeHtml(weatherParts.join(' / '))}` : '',
        rec.calendar?.freeDays?.length ? `• 여유 요일: ${escapeHtml(rec.calendar.freeDays.join(', '))}` : '',
        '',
        escapeHtml(rec.ai_briefing || ''),
        ''
    ];

    if (rec.candidates && rec.candidates.length > 0) {
        rec.candidates.forEach((c, idx) => {
            lines.push(`${idx + 1}. <b>${escapeHtml(c.name)}</b> (${escapeHtml(c.category)} · ${getIndoorLabel(c.indoor_outdoor)}${c.region ? ` · ${escapeHtml(c.region)}` : ''})`);
        });
    } else {
        lines.push('등록된 장소가 아직 없어요. <code>/나들이 장소명</code>으로 먼저 담아보세요!');
    }

    lines.push('', `👉 <a href="${baseUrl}/outing">가족 투표 &amp; 캘린더 등록 열기</a>`);
    return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
}

/**
 * 슬래시(/) 없는 일반 메시지에 네이버·카카오맵 링크가 포함되면 자동 저장
 */
async function tryAutoDetectOutingUrl(text, portalUser) {
    const clean = String(text || '').trim();
    if (!MAP_URL_PATTERN.test(clean)) return { handled: false };
    try {
        const username = portalUser?.username || 'upt0731';
        const replyHtml = await saveParsedOutingFromTelegram(clean, username);
        return { handled: true, text: replyHtml };
    } catch (err) {
        return {
            handled: true,
            text: `⚠️ 지도 링크를 정리하는 중 문제가 생겼어요. <code>/나들이 장소명</code>으로 다시 시도해 주세요.`
        };
    }
}

module.exports = {
    handleOutingSaveCommand,
    handleWeekendRecommendCommand,
    tryAutoDetectOutingUrl
};
