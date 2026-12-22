/**
 * 🖥️ HP17 Ollama 실시간 상태 조회·워밍업·언로드·즉시 폴백 제어 서비스 (ollamaControl.service.js)
 * - 신뢰된 설정 호스트(OLLAMA_HOST)만 호출 (SSRF 방지)
 * - 사용자 입력 모델명·상주시간 엄격한 화이트리스트 검증
 */

const {
    OLLAMA_HOST,
    getChatModel,
    getBalancedModel,
    getGemma4bModel,
    getReasoningModel,
    isOllamaFallbackForced,
    isOllamaCircuitOpen,
    markOllamaOnline,
    ensureModelSlot
} = require('../aiModelRouter.service');
const { updateAiConfig } = require('../aiConfig.service');

const MODEL_NAME_RE = /^[A-Za-z0-9._:/-]{1,100}$/;
const ALLOWED_KEEP_ALIVE = new Set(['5m', '15m', '30m', '1h', '24h']);

function createHttpError(statusCode, message, code = 'OLLAMA_CONTROL_ERROR') {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

function bytesToMb(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round((n / (1024 * 1024)) * 10) / 10;
}

function validateModelName(model) {
    if (typeof model !== 'string') {
        throw createHttpError(400, '모델 이름을 확인해 주세요.', 'INVALID_MODEL');
    }
    const clean = model.trim();
    if (!MODEL_NAME_RE.test(clean)) {
        throw createHttpError(400, '올바르지 않은 모델 이름 형식입니다.', 'INVALID_MODEL');
    }
    return clean;
}

function validateKeepAlive(keepAlive) {
    if (keepAlive === undefined || keepAlive === null || keepAlive === '') return '15m';
    const clean = String(keepAlive).trim();
    if (!ALLOWED_KEEP_ALIVE.has(clean)) {
        throw createHttpError(400, '상주 시간은 5m, 15m, 30m, 1h, 24h 중 하나여야 합니다.', 'INVALID_KEEP_ALIVE');
    }
    return clean;
}

function formatHostDisplay(host) {
    try {
        const u = new URL(host);
        return `${u.hostname}${u.port ? `:${u.port}` : ''}`;
    } catch (_) {
        return '설정 미확인';
    }
}

async function getLiveOllamaStatus() {
    const forceFallback = isOllamaFallbackForced();
    const circuitOpen = isOllamaCircuitOpen();
    const configuredModels = {
        chat: getChatModel(),
        balanced: getBalancedModel(),
        gemma4b: getGemma4bModel(),
        reasoning: getReasoningModel()
    };
    const hostLabel = formatHostDisplay(OLLAMA_HOST);
    const checkedAt = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });

    if (!OLLAMA_HOST || typeof fetch !== 'function') {
        return {
            online: false,
            hostLabel,
            latencyMs: null,
            forceFallback,
            circuitOpen,
            configuredModels,
            loadedModels: [],
            installedModels: [],
            totalVramMb: 0,
            checkedAt,
            errorMessage: 'Ollama 서버 주소가 설정되지 않았습니다.'
        };
    }

    const startMs = Date.now();
    try {
        const [psRes, tagsRes] = await Promise.all([
            fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(3500) }),
            fetch(new URL('/api/tags', OLLAMA_HOST), { signal: AbortSignal.timeout(3500) })
        ]);
        const latencyMs = Math.max(1, Date.now() - startMs);

        if (!psRes.ok || !tagsRes.ok) {
            return {
                online: false,
                hostLabel,
                latencyMs,
                forceFallback,
                circuitOpen,
                configuredModels,
                loadedModels: [],
                installedModels: [],
                totalVramMb: 0,
                checkedAt,
                errorMessage: `응답 오류 (상태 ${psRes.status}/${tagsRes.status})`
            };
        }

        const [psJson, tagsJson] = await Promise.all([psRes.json(), tagsRes.json()]);
        markOllamaOnline();

        const loadedRaw = Array.isArray(psJson && psJson.models) ? psJson.models : [];
        const loadedNames = new Set();
        let totalVramMb = 0;

        const loadedModels = loadedRaw.map((m) => {
            const name = String(m.name || m.model || '').trim();
            if (name) loadedNames.add(name);
            const sizeMb = bytesToMb(m.size);
            const vramMb = bytesToMb(m.size_vram);
            totalVramMb += vramMb;
            const vramPercent = sizeMb > 0 ? Math.min(100, Math.round((vramMb / sizeMb) * 100)) : 0;
            return {
                name,
                sizeMb,
                vramMb,
                vramPercent,
                expiresAt: typeof m.expires_at === 'string' ? m.expires_at : null,
                parameterSize: m.details && m.details.parameter_size ? String(m.details.parameter_size) : '',
                quantization: m.details && m.details.quantization_level ? String(m.details.quantization_level) : ''
            };
        });

        const installedRaw = Array.isArray(tagsJson && tagsJson.models) ? tagsJson.models : [];
        const installedModels = installedRaw.map((m) => {
            const name = String(m.name || m.model || '').trim();
            return {
                name,
                sizeMb: bytesToMb(m.size),
                parameterSize: m.details && m.details.parameter_size ? String(m.details.parameter_size) : '',
                quantization: m.details && m.details.quantization_level ? String(m.details.quantization_level) : '',
                modifiedAt: typeof m.modified_at === 'string' ? m.modified_at : null,
                isLoaded: loadedNames.has(name)
            };
        });

        return {
            online: true,
            hostLabel,
            latencyMs,
            forceFallback,
            circuitOpen: isOllamaFallbackForced(),
            configuredModels,
            loadedModels,
            installedModels,
            totalVramMb: Math.round(totalVramMb * 10) / 10,
            checkedAt,
            errorMessage: null
        };
    } catch (_) {
        return {
            online: false,
            hostLabel,
            latencyMs: null,
            forceFallback,
            circuitOpen,
            configuredModels,
            loadedModels: [],
            installedModels: [],
            totalVramMb: 0,
            checkedAt,
            errorMessage: 'HP17 Ollama 서버에 연결할 수 없습니다 (꺼짐 또는 절전 상태).'
        };
    }
}

async function warmupOllamaModel(model, keepAlive = '') {
    const cleanModel = validateModelName(model);
    const isE2b = /e2b/i.test(cleanModel);
    const isE4b = /e4b/i.test(cleanModel);
    const defaultKeepAlive = isE2b ? '24h' : '15m';
    const cleanKeepAlive = validateKeepAlive(keepAlive || defaultKeepAlive);
    const numCtx = isE2b ? 8192 : (isE4b ? 3072 : 4096);
    const startMs = Date.now();
    await ensureModelSlot(cleanModel).catch(() => {});
    const res = await fetch(new URL('/api/generate', OLLAMA_HOST), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cleanModel, prompt: '', keep_alive: cleanKeepAlive, options: { num_ctx: numCtx } }),
        signal: AbortSignal.timeout(90000)
    });
    if (!res.ok) {
        throw createHttpError(502, `모델 워밍업에 실패했습니다 (응답 코드 ${res.status}).`, 'WARMUP_FAILED');
    }
    return { model: cleanModel, keepAlive: cleanKeepAlive, numCtx, durationMs: Date.now() - startMs };
}

async function unloadOllamaModel(model) {
    const cleanModel = validateModelName(model);
    const res = await fetch(new URL('/api/generate', OLLAMA_HOST), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cleanModel, prompt: '', keep_alive: 0 }),
        signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
        throw createHttpError(502, `모델 메모리 해제에 실패했습니다 (응답 코드 ${res.status}).`, 'UNLOAD_FAILED');
    }
    return { model: cleanModel, unloaded: true };
}

async function setForceFallbackMode(enabled) {
    const next = Boolean(enabled);
    await updateAiConfig({ ollamaForceFallback: next });
    return { forceFallback: next };
}

module.exports = {
    validateModelName,
    validateKeepAlive,
    getLiveOllamaStatus,
    warmupOllamaModel,
    unloadOllamaModel,
    setForceFallbackMode
};
