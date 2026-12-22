/**
 * ✨ JG 포털 지식 인박스 - 스크랩 AI 요약·태그·분류 보강 서비스 (clipAiEnricher.service.js)
 * - 낮(실시간): Gemma 4 E2B로 3줄 핵심 요약 + 3~5개 태그 + 카테고리 자동 분류
 * - 새벽(배치): Gemma 4 E4B로 미보강 스크랩에 검색용 유의어 태그 보강 (FTS5 적중률 향상)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 11-3] 선별적 감사 로그
 */

const crypto = require('crypto');
const {
    OLLAMA_HOST,
    getChatModel,
    getGemma4bModel,
    ensureModelSlot,
    restoreResidentModel
} = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const {
    ALLOWED_AI_CATEGORIES,
    ensureUserClipSchema,
    saveUserClipRecord,
    getUserClipById,
    updateClipAiMeta,
    listClipsPendingEnrichment
} = require('../search/userClipStore.service');

const CATEGORY_LIST = Array.from(ALLOWED_AI_CATEGORIES);

function stripThinkAndFence(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^[\s\S]*?<\/think>/i, '')
        .replace(/<think>[\s\S]*$/i, '')
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
}

function safeParseJsonObject(raw) {
    const cleaned = stripThinkAndFence(raw);
    if (!cleaned) return null;
    try {
        return JSON.parse(cleaned);
    } catch (_) {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start >= 0 && end > start) {
            try {
                return JSON.parse(cleaned.slice(start, end + 1));
            } catch (_) {}
        }
    }
    return null;
}

function normalizeTags(rawTags, existingTags = [], maxCount = 6) {
    const seen = new Set();
    const out = [];
    const combined = [...(Array.isArray(rawTags) ? rawTags : []), ...(Array.isArray(existingTags) ? existingTags : [])];
    for (const item of combined) {
        const t = String(item || '')
            .replace(/^#+/, '')
            .replace(/["'<>]/g, '')
            .trim()
            .slice(0, 20);
        if (!t || t.length < 2) continue;
        const key = t.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(t);
        if (out.length >= maxCount) break;
    }
    return out;
}

function normalizeCategory(rawCat) {
    const c = String(rawCat || '').trim();
    if (ALLOWED_AI_CATEGORIES.has(c)) return c;
    if (/개발|코딩|ai|it|프로그래밍|서버|컴퓨터/i.test(c)) return 'IT/개발';
    if (/재테크|경제|주식|금융|세금|절세|부동산|투자/i.test(c)) return '재테크/경제';
    if (/건강|혈압|병원|약|운동|의학/i.test(c)) return '건강';
    if (/요리|레시피|맛집|음식|식단/i.test(c)) return '요리/레시피';
    if (/육아|아이|교육|학습|학교/i.test(c)) return '육아/교육';
    if (/여행|나들이|캠핑|숙소|관광/i.test(c)) return '여행';
    if (/생활|가전|청소|정리|꿀팁|쇼핑/i.test(c)) return '생활';
    return '기타';
}

function buildFallbackMeta({ title = '', snippet = '', bodyText = '' }) {
    const src = String(snippet || bodyText || title || '').replace(/\s+/g, ' ').trim();
    const fallbackSummary = src ? src.slice(0, 180) + (src.length > 180 ? '...' : '') : String(title || '').slice(0, 120);
    return {
        aiSummary: fallbackSummary,
        aiTags: [],
        aiCategory: '기타'
    };
}

async function callOllamaJson(model, prompt, { numCtx = 8192, timeoutMs = 35000, keepAlive = '24h' } = {}) {
    const slot = await ensureModelSlot(model);
    if (slot && (slot.offline || slot.forcedFallback)) throw new Error('OLLAMA_OFFLINE');
    const url = new URL('/api/generate', OLLAMA_HOST).toString();
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            prompt,
            stream: false,
            format: 'json',
            think: false,
            keep_alive: keepAlive,
            options: {
                num_ctx: numCtx,
                temperature: 0.2,
                num_predict: 320
            }
        }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
        throw new Error(`OLLAMA_HTTP_${res.status}`);
    }
    const data = await res.json();
    return safeParseJsonObject(data.response || '');
}

/**
 * ⚡ 실시간 스크랩 AI 요약·태그·분류 (Gemma 4 E2B)
 */
async function enrichClipWithE2B(userId, clipId, { user = null } = {}) {
    await ensureUserClipSchema();
    const clip = await getUserClipById(userId, clipId);
    if (!clip) return null;

    const model = getChatModel();
    const startedAt = Date.now();
    const contentSource = [
        `제목: ${clip.title || ''}`,
        clip.site_name ? `출처: ${clip.site_name}` : '',
        clip.snippet ? `요약문: ${clip.snippet}` : '',
        clip.body_text ? `본문: ${clip.body_text.slice(0, 2200)}` : ''
    ].filter(Boolean).join('\n');

    const prompt = [
        '당신은 한국어 개인 지식 스크랩 정리 비서입니다.',
        '아래 문서 내용을 읽고 반드시 다음 JSON 객체 형식만 출력하세요.',
        `허용 카테고리: ${CATEGORY_LIST.join(', ')}`,
        '{"summary": "핵심 내용 2~3문장 한국어 요약 (줄바꿈 없이 간결하게, 220자 이내)", "tags": ["핵심태그1", "핵심태그2", "핵심태그3", "핵심태그4"], "category": "허용 카테고리 중 정확히 1개"}',
        '',
        contentSource
    ].join('\n');

    try {
        const parsed = await callOllamaJson(model, prompt, {
            numCtx: 8192,
            timeoutMs: 32000,
            keepAlive: '24h'
        });
        if (!parsed || !parsed.summary) {
            throw new Error('INVALID_JSON_OUTPUT');
        }
        const updated = await updateClipAiMeta(userId, clipId, {
            aiSummary: String(parsed.summary).trim().slice(0, 500),
            aiTags: normalizeTags(parsed.tags, clip.ai_tags, 5),
            aiCategory: normalizeCategory(parsed.category),
            enrichedAt: 1
        });
        recordAiAuditLog({
            user: user || { username: userId, role: userId === 'admin' ? 'admin' : 'family' },
            requestType: 'clip_enrich_e2b',
            routedMode: 'fast',
            model,
            toolsUsed: ['clip_enrich'],
            prompt: clip.title || clip.url,
            durationMs: Date.now() - startedAt,
            status: 'SUCCESS'
        });
        return updated;
    } catch (err) {
        const fb = buildFallbackMeta(clip);
        recordAiAuditLog({
            user: user || { username: userId, role: userId === 'admin' ? 'admin' : 'family' },
            requestType: 'clip_enrich_e2b',
            routedMode: 'fast',
            model,
            toolsUsed: ['clip_enrich'],
            prompt: clip.title || clip.url,
            durationMs: Date.now() - startedAt,
            status: `FALLBACK:${err.message || 'ERR'}`
        });
        if (!clip.ai_summary) {
            return updateClipAiMeta(userId, clipId, {
                aiSummary: fb.aiSummary,
                aiTags: clip.ai_tags,
                aiCategory: clip.ai_category || '기타',
                enrichedAt: 0
            });
        }
        return clip;
    }
}

/**
 * 🌙 새벽 배치: 미보강 스크랩 Gemma 4 E4B 유의어 태그 및 요약 정밀 보강
 */
async function runNightlyClipEnrichment(maxItems = 10) {
    await ensureUserClipSchema();
    const pending = await listClipsPendingEnrichment(maxItems);
    if (!pending.length) {
        return { processed: 0, succeeded: 0, message: '보강할 신규 스크랩이 없습니다.' };
    }

    const model = getGemma4bModel();
    const fallbackModel = getChatModel();
    let succeeded = 0;
    let attemptedE4b = false;
    const batchStart = Date.now();

    try {
        for (const clip of pending) {
            const prompt = [
                '당신은 한국어 검색 색인 전문가입니다.',
                '사용자가 나중에 일상적인 표현으로 검색해도 이 스크랩을 찾을 수 있도록, 핵심 3줄 요약과 검색용 유의어·연관 키워드 태그(최대 7개), 카테고리를 JSON으로만 출력하세요.',
                `허용 카테고리: ${CATEGORY_LIST.join(', ')}`,
                '{"summary": "핵심 내용 2~3문장 요약", "tags": ["핵심키워드", "유의어1", "연관어2"], "category": "허용 카테고리 중 1개"}',
                '',
                `제목: ${clip.title || ''}`,
                clip.ai_summary ? `기존 요약: ${clip.ai_summary}` : '',
                clip.ai_tags.length ? `기존 태그: ${clip.ai_tags.join(', ')}` : '',
                `본문: ${(clip.body_text || clip.snippet || '').slice(0, 2400)}`
            ].filter(Boolean).join('\n');

            let parsed = null;
            try {
                attemptedE4b = true;
                parsed = await callOllamaJson(model, prompt, {
                    numCtx: 3072,
                    timeoutMs: 120000,
                    keepAlive: '2m'
                });
            } catch (err) {
                if (err.message === 'OLLAMA_OFFLINE') {
                    console.warn(`⚠️ [NightlyClipEnrich] Ollama 오프라인 — 배치 중단 (clip#${clip.id})`);
                    break;
                }
                console.warn(`⚠️ [NightlyClipEnrich] clip#${clip.id} E4B 실패(${err.message}) → E2B 폴백 시도`);
                try {
                    parsed = await callOllamaJson(fallbackModel, prompt, {
                        numCtx: 8192,
                        timeoutMs: 45000,
                        keepAlive: '24h'
                    });
                } catch (fbErr) {
                    console.warn(`⚠️ [NightlyClipEnrich] clip#${clip.id} 보강 건너뜀:`, fbErr.message);
                }
            }
            if (parsed && (parsed.summary || Array.isArray(parsed.tags))) {
                await updateClipAiMeta(clip.user_id, clip.id, {
                    aiSummary: parsed.summary ? String(parsed.summary).trim().slice(0, 500) : clip.ai_summary,
                    aiTags: normalizeTags(parsed.tags, clip.ai_tags, 7),
                    aiCategory: normalizeCategory(parsed.category || clip.ai_category),
                    enrichedAt: 2
                });
                succeeded += 1;
            }
        }
    } finally {
        if (attemptedE4b) {
            await restoreResidentModel(model);
        }
    }

    recordAiAuditLog({
        user: { username: 'admin', role: 'admin' },
        requestType: 'clip_enrich_nightly_e4b',
        routedMode: 'gemma4b',
        model,
        toolsUsed: ['nightly_clip_enrich'],
        prompt: `야간 스크랩 유의어 보강 (${succeeded}/${pending.length}건)`,
        durationMs: Date.now() - batchStart,
        status: succeeded > 0 ? 'SUCCESS' : 'PARTIAL'
    });

    return {
        processed: pending.length,
        succeeded,
        message: `스크랩 E4B 태그 보강 완료 (${succeeded}/${pending.length}건)`
    };
}

/**
 * 📝 텍스트/메모 빠른 스크랩 저장 + E2B 자동 요약·태그
 */
async function saveQuickNoteClip(userId, { title = '', content = '', syncAi = false, user = null } = {}) {
    await ensureUserClipSchema();
    const cleanContent = String(content || '').trim();
    if (!cleanContent) {
        return { success: false, message: '저장할 메모 내용이 비어 있습니다.' };
    }
    const cleanTitle = String(title || '').trim().slice(0, 120)
        || cleanContent.split(/\r?\n/)[0].replace(/\s+/g, ' ').trim().slice(0, 60)
        || '빠른 메모 스크랩';

    const noteHash = crypto.createHash('sha1').update(`note:${userId}:${Date.now()}:${cleanContent.slice(0, 200)}`).digest('hex');
    const noteUrl = `note://${noteHash.slice(0, 16)}`;

    const saved = await saveUserClipRecord(userId, noteHash, {
        url: noteUrl,
        title: cleanTitle,
        snippet: cleanContent.replace(/\s+/g, ' ').slice(0, 320),
        bodyText: cleanContent.slice(0, 4000),
        thumbnailUrl: null,
        siteName: '내 메모 스크랩',
        category: 'note',
        sourceType: 'note'
    });
    if (!saved) {
        return { success: false, message: '메모 스크랩 저장에 실패했습니다.' };
    }

    if (syncAi) {
        const enriched = await enrichClipWithE2B(userId, saved.id, { user });
        return { success: true, clip: enriched || saved };
    }
    enrichClipWithE2B(userId, saved.id, { user }).catch(() => {});
    return { success: true, clip: saved };
}

module.exports = {
    enrichClipWithE2B,
    runNightlyClipEnrichment,
    saveQuickNoteClip
};
