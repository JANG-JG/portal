/**
 * ==============================================================================
 * 「말하는 종합장」 AI Vision 손글씨 인식 헬퍼 (studyNotebookVision.helper.js)
 * ------------------------------------------------------------------------------
 * - 1순위: Gemini 2.5 Flash Vision (JSON 스키마 응답)
 * - 2순위: 로컬 Ollama 멀티모달(Gemma) 자동 폴백
 * ==============================================================================
 */

const { resolveGeminiApiKey } = require('./geminiWorksheet.service');
const { getSystemConfig } = require('./studyDb.service');
const { BANNED_WORDS } = require('./fallbackBank.data');
const {
    OLLAMA_HOST,
    getBalancedModel,
    getChatModel,
    ensureModelSlot,
    isOllamaCircuitOpen,
    isOllamaFallbackForced
} = require('../aiModelRouter.service');

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

async function resolveGeminiModels() {
    let configured = '';
    try { configured = await getSystemConfig('study_gemini_model', ''); } catch (_) {}
    return [
        process.env.STUDY_NOTEBOOK_GEMINI_MODEL,
        configured,
        process.env.GEMINI_STUDY_MODEL,
        'gemini-3.5-flash-lite',
        'gemini-3.8-flash',
        'gemini-4-hydrogen'
    ].map((m) => String(m || '').trim()).filter((m, idx, arr) => m && arr.indexOf(m) === idx);
}

function containsBannedWord(text) {
    const lower = String(text || '').toLowerCase();
    return BANNED_WORDS.some((w) => w && lower.includes(w));
}

function splitSyllables(text) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    return Array.from(clean).filter((ch) => !/\s/.test(ch)).slice(0, 16);
}

function parseImageDataUrl(imageDataUrl) {
    const raw = String(imageDataUrl || '').trim();
    const match = raw.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
        throw new Error('올바른 그림 형식이 아니에요. 글씨를 다시 써서 눌러 주세요.');
    }
    const mimeType = match[1];
    const base64 = match[2].replace(/\s+/g, '');
    const approxBytes = Math.floor((base64.length * 3) / 4);
    if (approxBytes < 120 || approxBytes > MAX_IMAGE_BYTES) {
        throw new Error('그림 크기가 너무 크거나 비어 있어요. 다시 시도해 주세요.');
    }
    return { mimeType, base64 };
}

function buildVisionPrompt({ lang, mode, targetWord }) {
    const langDesc = lang === 'en'
        ? '영어 단어, 알파벳, 숫자, 또는 짧은 영어 문장(English)'
        : '한글 낱말, 글자, 숫자, 또는 짧은 한국어 문장(Korean)';
    const traceGuide = mode === 'trace' && targetWord
        ? `\n[따라쓰기 연습 모드]\n아이가 따라 쓰려고 한 목표 단어는 "${targetWord}"입니다. 아이가 쓴 획을 보고 목표 단어와 비슷하게 잘 썼는지 따뜻하게 칭찬해 주고, 다음 번에 더 예쁘게 쓸 수 있는 쉬운 글씨 팁 1가지를 알려주세요. 획이 거의 목표 단어와 맞으면 text에 "${targetWord}"를 넣어주세요.`
        : '\n[자유 쓰기 모드]\n아이가 삐뚤삐뚤하게 쓴 어린아이 손글씨라도 최대한 문맥에 맞게 정확히 읽어주세요.';

    return [
        `당신은 유치원생·초등 저학년 아이의 손글씨를 다정하게 읽어주는 한국어 선생님입니다.`,
        `이미지 속 아이가 쓴 ${langDesc}을(를) 인식해 아래 JSON 형식으로만 답하세요.${traceGuide}`,
        `규칙:`,
        `1. 글씨가 거의 없거나 낙서만 있어서 도저히 글자를 읽을 수 없으면 readable: false로 답하고, writingTip에 "글씨를 조금 더 크고 또렷하게 써 볼까요?" 같은 다정한 안내를 적으세요.`,
        `2. readable: true이면:`,
        `   - text: 인식된 단어/숫자/짧은 문장 (최대 24자, 불필요한 따옴표·설명 제외)`,
        `   - emoji: 단어와 어울리는 이모지 1개 (예: 🍎, 🦕, ⭐, 🚗, ✏️)`,
        `   - explanation: 어린아이가 이해하기 쉬운 따뜻한 한국어 한 줄 뜻 설명 (25~50자)`,
        `   - writingTip: 아이의 실제 손글씨 모양을 보고 건네는 따뜻한 칭찬 + 쉬운 글씨 교정 팁 1문장 (30~65자)`,
        `   - syllables: 글자를 한 글자(음절 또는 알파벳)씩 나눈 문자열 배열 (최대 14개, 공백 제외)`,
        `3. 모든 설명(explanation, writingTip)은 반드시 자연스러운 한국어로 작성하고, 부적절한 표현은 절대 포함하지 마세요.`,
        `JSON 스키마: {"readable":true,"text":"","emoji":"","explanation":"","writingTip":"","syllables":[]}`
    ].join('\n');
}

function extractJsonObject(rawText) {
    const str = String(rawText || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!str) return null;
    try {
        return JSON.parse(str);
    } catch (_) {
        const fenced = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced && fenced[1]) {
            try { return JSON.parse(fenced[1].trim()); } catch (__) {}
        }
        const first = str.indexOf('{');
        const last = str.lastIndexOf('}');
        if (first >= 0 && last > first) {
            try { return JSON.parse(str.slice(first, last + 1)); } catch (__) {}
        }
    }
    return null;
}

function normalizeVisionResult(parsed, { lang, mode, targetWord }) {
    if (!parsed || typeof parsed !== 'object') return null;
    const readable = Boolean(parsed.readable);
    const text = String(parsed.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 30);

    if (!readable || !text) {
        return {
            readable: false,
            text: '',
            emoji: '🤔',
            explanation: '',
            writingTip: String(parsed.writingTip || '글씨를 조금 더 크고 또렷하게 써 볼까요?').trim().slice(0, 100),
            syllables: []
        };
    }

    if (containsBannedWord(text) || containsBannedWord(parsed.explanation) || containsBannedWord(parsed.writingTip)) {
        return {
            readable: false,
            text: '',
            emoji: '🌷',
            explanation: '',
            writingTip: '예쁘고 고운 말로 다시 써 볼까요?',
            syllables: []
        };
    }

    const rawEmoji = String(parsed.emoji || '✨').trim();
    const emoji = Array.from(rawEmoji).slice(0, 2).join('') || '✨';
    const explanation = String(parsed.explanation || '').trim().slice(0, 120)
        || (lang === 'en' ? `"${text}" 멋진 영어 단어예요!` : `"${text}" 정말 멋진 말이에요!`);
    const writingTip = String(parsed.writingTip || '').trim().slice(0, 120)
        || (mode === 'trace' && targetWord
            ? `"${targetWord}"을(를) 차근차근 잘 따라 썼어요! 정말 멋져요!`
            : '글씨를 씩씩하게 잘 썼어요! 다음에도 천천히 또박또박 써 보아요.');

    const aiSyllables = Array.isArray(parsed.syllables)
        ? parsed.syllables.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 16)
        : [];

    return {
        readable: true,
        text,
        emoji,
        explanation,
        writingTip,
        syllables: aiSyllables.length ? aiSyllables : splitSyllables(text)
    };
}

async function callGeminiWithInlineData({ mimeType, base64, prompt, temperature = 0.2, maxOutputTokens = 450 }) {
    const apiKey = resolveGeminiApiKey();
    if (!apiKey) throw new Error('GEMINI_API_KEY_MISSING');
    const models = await resolveGeminiModels();
    let lastErr = new Error('GEMINI_NO_MODELS');

    for (const modelName of models) {
        const generationConfig = {
            temperature,
            maxOutputTokens,
            responseMimeType: 'application/json'
        };
        if (modelName.startsWith('gemini-4')) {
            generationConfig.thinkingConfig = { thinkingLevel: 'low' };
        }
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
                    generationConfig
                }),
                signal: AbortSignal.timeout(15000)
            });
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                lastErr = new Error(`GEMINI_HTTP_${res.status}(${modelName}):${errText.slice(0, 60)}`);
                continue;
            }
            const data = await res.json();
            const rawText = data?.candidates?.[0]?.content?.parts
                ?.filter((p) => !p.thought && typeof p.text === 'string')
                .map((p) => p.text)
                .join('') || '';
            const parsed = extractJsonObject(rawText);
            if (!parsed) {
                lastErr = new Error(`GEMINI_JSON_PARSE_FAIL(${modelName})`);
                continue;
            }
            return parsed;
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr;
}

async function callGeminiVision({ mimeType, base64, prompt }) {
    return callGeminiWithInlineData({ mimeType, base64, prompt, temperature: 0.2, maxOutputTokens: 450 });
}

async function callOllamaVision({ base64, prompt }) {
    if (isOllamaFallbackForced() || isOllamaCircuitOpen()) {
        throw new Error('OLLAMA_UNAVAILABLE');
    }
    const model = (getBalancedModel?.() || getChatModel?.() || process.env.OLLAMA_CHAT_MODEL || 'gemma4:e2b-it-qat').trim();
    const slot = await ensureModelSlot(model);
    if (slot && (slot.offline || slot.forcedFallback)) {
        throw new Error('OLLAMA_UNAVAILABLE');
    }
    const isE2b = /e2b/i.test(model);
    const url = new URL('/api/chat', OLLAMA_HOST).toString();
    const reqBody = {
        model,
        stream: false,
        format: 'json',
        keep_alive: isE2b ? '24h' : '5m',
        options: { temperature: 0.2, num_predict: 380, num_ctx: isE2b ? 8192 : 4096 },
        messages: [{ role: 'user', content: prompt, images: [base64] }]
    };
    if (/gemma4|qwen3/i.test(model)) {
        reqBody.think = false;
    }
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(25000)
    });
    if (!res.ok) throw new Error(`OLLAMA_HTTP_${res.status}(${model})`);
    const data = await res.json();
    const parsed = extractJsonObject(data?.message?.content || '');
    if (!parsed) throw new Error('OLLAMA_JSON_PARSE_FAIL');
    return parsed;
}

function parseAudioDataUrl(audioDataUrl) {
    if (typeof audioDataUrl !== 'string') throw new Error('음성 데이터가 올바르지 않습니다.');
    const trimmed = audioDataUrl.trim();
    const match = trimmed.match(/^data:(audio\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) throw new Error('지원하지 않는 음성 형식입니다.');
    let mimeType = match[1].toLowerCase();
    if (mimeType === 'audio/x-m4a' || mimeType === 'audio/m4a') mimeType = 'audio/mp4';
    const allowed = new Set(['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/mpeg', 'audio/aac']);
    if (!allowed.has(mimeType)) throw new Error('지원하지 않는 음성 형식입니다.');
    const base64 = match[2].replace(/\s+/g, '');
    const approxBytes = Math.floor((base64.length * 3) / 4);
    if (approxBytes < 200) throw new Error('녹음된 목소리가 너무 짧아요. 조금 더 크게 말해 볼까요?');
    if (approxBytes > 1.5 * 1024 * 1024) throw new Error('음성 파일 크기가 너무 큽니다.');
    return { mimeType, base64 };
}

async function callGeminiAudioStt({ audioDataUrl, lang }) {
    const { mimeType, base64 } = parseAudioDataUrl(audioDataUrl);
    const langHint = lang === 'en'
        ? 'The child is trying to say an English word, letter, number, or short phrase. Transcribe in English (letters/words).'
        : '아이가 한글 단어, 글자, 숫자 또는 짧은 문장을 말하고 있습니다. 자연스러운 한국어 맞춤법(또는 숫자)으로 정확히 받아적으세요.';
    const prompt = [
        'You are a warm, accurate speech-to-text assistant for a children\'s speaking sketchbook.',
        langHint,
        'Return ONLY a valid JSON object: {"heard": true|false, "text": "..."}',
        '- Remove trailing punctuation like period or question mark.',
        '- Keep it short (max 20 characters).',
        '- If there is only silence or background noise with no clear speech, return {"heard": false, "text": ""}.'
    ].join('\n');

    const parsed = await callGeminiWithInlineData({
        mimeType,
        base64,
        prompt,
        temperature: 0.1,
        maxOutputTokens: 120
    });
    const text = String(parsed?.text || '').replace(/[\r\n]+/g, ' ').replace(/[.?!,~]+$/g, '').trim().slice(0, 20);
    if (!parsed?.heard || !text) {
        return { heard: false, text: '' };
    }
    if (containsBannedWord(text)) {
        return { heard: false, text: '', blocked: true };
    }
    return { heard: true, text };
}

module.exports = {
    splitSyllables,
    parseImageDataUrl,
    buildVisionPrompt,
    normalizeVisionResult,
    callGeminiVision,
    callOllamaVision,
    callGeminiAudioStt
};
