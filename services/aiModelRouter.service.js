/**
 * 🔀 로컬 AI 듀얼 모델 라우터 (aiModelRouter.service.js)
 * - 평상시 대화/브리핑: 경량 대화 모델 (예: Gemma)
 * - 추론·분석이 필요한 질문: 추론 모델 (예: EXAONE 4.0)
 * - Ollama 단일 상주(OLLAMA_MAX_LOADED_MODELS=1) 환경 전제:
 *   대화 모델은 길게 상주, 추론 모델은 짧게 상주시켜 사용 후 대화 모델로 빠르게 복귀
 *
 * .env 설정 키
 *   OLLAMA_CHAT_MODEL       평상시 대화 모델 (미설정 시 OLLAMA_MODEL → exaone4:opt)
 *   OLLAMA_REASONING_MODEL  추론 모델       (미설정 시 대화 모델과 동일 = 단일 모델 모드)
 */

// Ollama 서버 주소 (.env OLLAMA_HOST, 미설정 시 Ollama 기본 주소)
const OLLAMA_HOST = (process.env.OLLAMA_HOST || '').trim() || 'http://localhost:11434';

const LEGACY_MODEL = (process.env.OLLAMA_MODEL || '').trim();
const CHAT_MODEL = (process.env.OLLAMA_CHAT_MODEL || '').trim() || 'gemma4:e2b-it-qat';
const BALANCED_MODEL = (process.env.OLLAMA_BALANCED_MODEL || '').trim() || 'gemma4:e2b-it-qat';
const GEMMA4B_MODEL = (process.env.OLLAMA_GEMMA4B_MODEL || '').trim() || 'gemma4:e4b-it-qat';
const REASONING_MODEL = (process.env.OLLAMA_REASONING_MODEL || '').trim() || LEGACY_MODEL || 'gemma4:e2b-it-qat';

// 상주 시간: 주력 E2B는 24시간 상주, 4B 모델은 2분 후 자동 반납
const CHAT_KEEP_ALIVE = '24h';
const BALANCED_KEEP_ALIVE = '24h';
const GEMMA4B_KEEP_ALIVE = '2m';
const REASONING_KEEP_ALIVE = '24h';

// 컨텍스트 창 기본값: E2B 8192(100% GPU), E4B 3072(4GB VRAM 보호)
const DEFAULT_NUM_CTX = 8192;
const CHAT_NUM_CTX = parseInt(process.env.OLLAMA_CHAT_NUM_CTX || '', 10) || 8192;
const BALANCED_NUM_CTX = parseInt(process.env.OLLAMA_BALANCED_NUM_CTX || '', 10) || 8192;
const GEMMA4B_NUM_CTX = parseInt(process.env.OLLAMA_GEMMA4B_NUM_CTX || '', 10) || 3072;
const REASONING_NUM_CTX = parseInt(process.env.OLLAMA_REASONING_NUM_CTX || '', 10) || 8192;

// 심층 추론(4B 단독 전환)이 꼭 필요한 복합 분석·비교·설계 요청 패턴
const REASONING_REGEX = new RegExp([
    '심층\\s*분석', '비교\\s*분석', '장단점\\s*비교', '장점.*단점',
    '원인\\s*분석', '인과관계', '상관관계', '시나리오',
    '전략\\s*(세워|짜|수립)', '장기\\s*계획', '단계별로\\s*자세히', '깊게\\s*분석',
    '수식\\s*증명', '코드\\s*(리뷰|분석|설계)'
].join('|'), 'i');

// 짧은 인사/잡담은 무조건 상주 경량 대화 모델(gemma3:1b)로 즉시 응답
const SMALLTALK_REGEX = /^(안녕|안녕하세요|하이|ㅎㅇ|고마워|고맙습니다|감사|감사합니다|ㅋㅋ+|ㅎㅎ+|좋아|굿|오케이|ok|네|응|그래|수고했어|잘자)[\s!.~?ㅋㅎ]*$/i;

const LONG_PROMPT_THRESHOLD = 350; // 장문 복합 질문은 심층 추론 모델로

// 관리자 페이지(DB ai_config) 설정 우선, 비어 있으면 .env 값 사용 → 재시작 없이 즉시 반영
const { getAiConfig } = require('./aiConfig.service');
function adminCfg() {
    try { return getAiConfig() || {}; } catch (e) { return {}; }
}
function getChatModel() {
    return adminCfg().chatModel || CHAT_MODEL;
}
function getBalancedModel() {
    return adminCfg().balancedModel || BALANCED_MODEL;
}
function getGemma4bModel() {
    return adminCfg().gemma4bModel || GEMMA4B_MODEL;
}
function getReasoningModel() {
    return adminCfg().reasoningModel || REASONING_MODEL;
}

function isDualMode() {
    return getReasoningModel() !== getChatModel();
}

/**
 * 🎯 요청 모델의 메모리 적재 상태 확인 및 4GB VRAM 충돌 방지
 * - 이미 메모리에 올라와 있는지 확인(isAlreadyLoaded)하여 신규 로딩 시 안내 문구 제공
 * - gemma4 / qwen3 등 중형 모델 전환 시 다른 상주 모델이 남아 있으면 Ollama 2슬롯 스케줄러 대기가 발생하므로
 *   대상 외 모델을 keep_alive: 0으로 즉시 언로드해 VRAM 자리를 확보
 */
// 🛡️ [AUD-11] Ollama 오프라인 회로 차단기 (HP 17 절전/종료 시 워커 블로킹 방지)
const OLLAMA_OFFLINE_COOLDOWN_MS = 20 * 1000;
let ollamaOfflineUntil = 0;
let restoreResidentTimer = null;

function isEmbedModelName(name) {
    return /embed|bge-m3|paraphrase-multilingual/i.test(String(name || ''));
}

function isModelNameMatch(name, target) {
    if (!name || !target) return false;
    if (name === target) return true;
    const normName = name.replace(/:latest$/, '');
    const normTarget = target.replace(/:latest$/, '');
    return normName === normTarget || normName.startsWith(normTarget + ':') || normTarget.startsWith(normName + ':');
}

async function waitUntilModelsUnloaded(models, maxWaitMs = 6000) {
    const targets = (models || []).filter((m) => m && !isEmbedModelName(m));
    if (targets.length === 0 || typeof fetch !== 'function') return;
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        try {
            const psRes = await fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(2500) });
            if (!psRes.ok) break;
            const loaded = ((await psRes.json()).models || []).map((m) => m.name || m.model).filter(Boolean);
            const stillLoaded = targets.some((t) => loaded.some((l) => isModelNameMatch(l, t)));
            if (!stillLoaded) return;
        } catch (_) {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
    }
}

async function restoreResidentModel(usedModel = '', { delayMs = 0 } = {}) {
    const cleanUsed = String(usedModel || '').trim();
    const resident = getChatModel() || 'gemma4:e2b-it-qat';
    if (!cleanUsed || isModelNameMatch(cleanUsed, resident) || /e2b/i.test(cleanUsed)) return;
    if (isOllamaFallbackForced() || isOllamaCircuitOpen() || typeof fetch !== 'function') return;

    const runRestore = async () => {
        restoreResidentTimer = null;
        if (isOllamaFallbackForced() || isOllamaCircuitOpen()) return;
        try {
            const psRes = await fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(3500) });
            if (!psRes.ok) return;
            markOllamaOnline();
            const loaded = ((await psRes.json()).models || []).map((m) => m.name || m.model).filter(Boolean);
            const hasUsed = loaded.some((name) => isModelNameMatch(name, cleanUsed));
            if (hasUsed) {
                await fetch(new URL('/api/generate', OLLAMA_HOST), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model: cleanUsed, prompt: '', keep_alive: 0 }),
                    signal: AbortSignal.timeout(8000)
                }).catch(() => {});
                await waitUntilModelsUnloaded([cleanUsed], 6000);
            }
            const psAfter = await fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(3500) });
            const loadedAfter = psAfter.ok
                ? ((await psAfter.json()).models || []).map((m) => m.name || m.model).filter(Boolean)
                : [];
            if (!loadedAfter.some((name) => isModelNameMatch(name, resident))) {
                await fetch(new URL('/api/generate', OLLAMA_HOST), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model: resident, prompt: '', keep_alive: '24h', options: { num_ctx: 8192 } }),
                    signal: AbortSignal.timeout(30000)
                });
            }
        } catch (e) {
            console.warn('[AI 라우터] 상주 E2B 복귀 실패(무시):', e.message);
        }
    };

    if (delayMs > 0) {
        if (restoreResidentTimer) clearTimeout(restoreResidentTimer);
        restoreResidentTimer = setTimeout(() => { void runRestore(); }, delayMs);
        if (typeof restoreResidentTimer.unref === 'function') restoreResidentTimer.unref();
        return;
    }
    await runRestore();
}

function isOllamaFallbackForced() {
    return Boolean(adminCfg().ollamaForceFallback);
}

function isOllamaCircuitOpen() {
    return isOllamaFallbackForced() || Date.now() < ollamaOfflineUntil;
}

function markOllamaOffline(reason = '') {
    ollamaOfflineUntil = Date.now() + OLLAMA_OFFLINE_COOLDOWN_MS;
    if (reason) {
        console.warn(`[AI 라우터] Ollama 회로 차단기 작동 (20초): ${reason}`);
    }
}

function markOllamaOnline() {
    ollamaOfflineUntil = 0;
}

async function ensureModelSlot(targetModel) {
    if (!targetModel || typeof fetch !== 'function') return { isAlreadyLoaded: true };
    if (restoreResidentTimer) {
        clearTimeout(restoreResidentTimer);
        restoreResidentTimer = null;
    }
    if (isOllamaFallbackForced()) {
        return { isAlreadyLoaded: false, offline: true, forcedFallback: true };
    }
    if (isOllamaCircuitOpen()) {
        return { isAlreadyLoaded: false, offline: true };
    }
    try {
        const psRes = await fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(3500) });
        markOllamaOnline();
        const loaded = ((await psRes.json()).models || []).map(m => m.name || m.model).filter(Boolean);
        const isAlreadyLoaded = loaded.some(name => isModelNameMatch(name, targetModel));
        if (!isAlreadyLoaded && loaded.length > 0) {
            const needsExclusiveSlot = (name) => !isEmbedModelName(name) && /gemma4|qwen3|4b|7b|8b/i.test(String(name || ''));
            const others = loaded.filter(name => !isModelNameMatch(name, targetModel) && !isEmbedModelName(name));
            if (others.length > 0 && (needsExclusiveSlot(targetModel) || others.some(needsExclusiveSlot))) {
                for (const other of others) {
                    try {
                        await fetch(new URL('/api/generate', OLLAMA_HOST), {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ model: other, prompt: '', keep_alive: 0 }),
                            signal: AbortSignal.timeout(8000)
                        });
                    } catch (_) {}
                }
                await waitUntilModelsUnloaded(others, 6000);
            }
        }
        return { isAlreadyLoaded };
    } catch (e) {
        markOllamaOffline(e.message);
        console.warn('[AI 라우터] 모델 적재 상태 확인 실패(무시):', e.message);
        return { isAlreadyLoaded: false, offline: true };
    }
}

/**
 * 질문 내용(또는 사용자 선택)에 따라 사용할 모델 선택
 * @param {string} prompt
 * @param {'auto'|'chat'|'balanced'|'gemma4b'|'reasoning'} preference 사용자 선택 (auto: 질문 내용 기반 자동 분기)
 * @returns {{ model: string, mode: 'chat'|'balanced'|'gemma4b'|'reasoning', keepAlive: string, timeoutMs: number, numCtx: number }}
 */
function selectChatModel(prompt = '', preference = 'auto') {
    const text = String(prompt || '').trim();
    const cfg = adminCfg();
    const resolveCtx = (val, fallback) => {
        const parsed = parseInt(val, 10);
        if (!isNaN(parsed) && parsed >= 2048) return parsed;
        return fallback || DEFAULT_NUM_CTX;
    };
    const chat = { model: getChatModel(), mode: 'chat', keepAlive: CHAT_KEEP_ALIVE, timeoutMs: 300000, numCtx: resolveCtx(cfg.chatNumCtx, CHAT_NUM_CTX) };
    const balanced = { model: getBalancedModel(), mode: 'balanced', keepAlive: BALANCED_KEEP_ALIVE, timeoutMs: 360000, numCtx: resolveCtx(cfg.balancedNumCtx, BALANCED_NUM_CTX) };
    const gemma4b = { model: getGemma4bModel(), mode: 'gemma4b', keepAlive: GEMMA4B_KEEP_ALIVE, timeoutMs: 360000, numCtx: resolveCtx(cfg.gemma4bNumCtx, GEMMA4B_NUM_CTX) };
    const reasoning = { model: getReasoningModel(), mode: 'reasoning', keepAlive: REASONING_KEEP_ALIVE, timeoutMs: 420000, numCtx: resolveCtx(cfg.reasoningNumCtx, REASONING_NUM_CTX) };

    if (preference === 'chat') return chat;
    if (preference === 'balanced') return balanced;
    if (preference === 'gemma4b') return gemma4b;
    if (preference === 'reasoning') return reasoning;

    if (SMALLTALK_REGEX.test(text)) {
        return chat;
    }
    if (REASONING_REGEX.test(text) || text.length >= LONG_PROMPT_THRESHOLD) {
        return reasoning;
    }
    // 스마트 자동 모드에서는 상주 모델(qwen2.5:3b) 중심으로 통일해 모델 전환 지연 방지
    return balanced;
}

module.exports = {
    OLLAMA_HOST,
    CHAT_MODEL,
    BALANCED_MODEL,
    GEMMA4B_MODEL,
    REASONING_MODEL,
    CHAT_KEEP_ALIVE,
    BALANCED_KEEP_ALIVE,
    GEMMA4B_KEEP_ALIVE,
    REASONING_KEEP_ALIVE,
    isDualMode,
    selectChatModel,
    getChatModel,
    getBalancedModel,
    getGemma4bModel,
    getReasoningModel,
    ensureModelSlot,
    restoreResidentModel,
    isOllamaFallbackForced,
    isOllamaCircuitOpen,
    markOllamaOffline,
    markOllamaOnline
};
