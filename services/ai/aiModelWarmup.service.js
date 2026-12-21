/**
 * 🔥 사용 비중 기반 Ollama 자동 VRAM 상주(프리워밍) 서비스 (aiModelWarmup.service.js)
 * - 최근 7일(최근 24시간 가중치 2배) AI 호출 비중을 집계하여 1~2위 모델을 자동 판별
 * - 4GB VRAM 예산(파일 크기 합산 2,950MB 이하) 내에서 1~2개 모델만 선별해 백그라운드 탑재
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { portalDb } = require('../db');
const { getAiConfig } = require('../aiConfig.service');
const { OLLAMA_HOST, getBalancedModel, getChatModel, ensureModelSlot } = require('../aiModelRouter.service');

const WARMUP_INTERVAL_MS = 10 * 60 * 1000; // 10분마다 VRAM 상주 상태 점검
const IDLE_GUARD_SEC = 300; // 최근 5분 이내 4B/비전 모델 사용 중이면 자동 복구 대기 (keep_alive 5m 동기화)
const CO_RESIDENT_MODEL_MAX_MB = 4600; // 상시 프리워밍 상한 (gemma4:e2b-it-qat 디스크 4.3GB / 실 VRAM 1.57GB 단독 상주 허용)
const DUAL_MODELS_MAX_MB = 2950; // 2개 동시 상주 시 파일 크기 합계 상한 (4GB VRAM + q8_0 기준)
const DEFAULT_WARMUP_NUM_CTX = 4096;
const CONFIG_KEY_ENABLED = 'autoWarmupEnabled';

let warmupTimer = null;
let warmupInProgress = false;
let lastWarmupState = {
    lastRunAt: null,
    lastResult: '대기 중',
    skippedReason: null,
    targets: [],
    loadedAfter: []
};

function dbAll(sql, params = []) {
    return new Promise((resolve) => {
        if (!portalDb || typeof portalDb.all !== 'function') return resolve([]);
        portalDb.all(sql, params, (err, rows) => {
            if (err) return resolve([]);
            resolve(Array.isArray(rows) ? rows : []);
        });
    });
}

function dbGet(sql, params = []) {
    return new Promise((resolve) => {
        if (!portalDb || typeof portalDb.get !== 'function') return resolve(null);
        portalDb.get(sql, params, (err, row) => {
            if (err) return resolve(null);
            resolve(row || null);
        });
    });
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        if (!portalDb || typeof portalDb.run !== 'function') return resolve(false);
        portalDb.run(sql, params, (err) => {
            if (err) return reject(err);
            resolve(true);
        });
    });
}

function normalizeModelName(name) {
    return String(name || '').trim().replace(/:latest$/, '');
}

function isSameModel(a, b) {
    const na = normalizeModelName(a);
    const nb = normalizeModelName(b);
    return Boolean(na && nb && na === nb);
}

/**
 * ⚙️ 자동 상주 스케줄러 활성화 여부 조회 (기본값: true)
 */
async function isAutoWarmupEnabled() {
    const row = await dbGet(`SELECT value FROM ai_config WHERE key = ?`, [CONFIG_KEY_ENABLED]);
    if (!row || row.value === undefined || row.value === null || row.value === '') {
        return true;
    }
    return String(row.value).toLowerCase() !== 'false';
}

/**
 * ⚙️ 자동 상주 스케줄러 On/Off 저장
 */
async function setAutoWarmupEnabled(enabled) {
    const val = enabled ? 'true' : 'false';
    await dbRun(
        `INSERT INTO ai_config (key, value, updated_at)
         VALUES (?, ?, datetime('now', 'localtime'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')`,
        [CONFIG_KEY_ENABLED, val]
    );
    return enabled;
}

/**
 * 📊 최근 7일 모델별 호출 비중 집계 (최근 24시간 호출 가중치 2배)
 */
async function getModelUsageStats(days = 7) {
    const safeDays = Math.max(1, Math.min(30, parseInt(days, 10) || 7));
    const rows = await dbAll(
        `SELECT model,
                COUNT(*) AS totalCount,
                SUM(CASE WHEN created_at >= datetime('now', 'localtime', '-1 day') THEN 2 ELSE 1 END) AS weightedScore,
                MAX(created_at) AS lastUsedAt
         FROM ai_audit_logs
         WHERE model IS NOT NULL AND TRIM(model) != ''
           AND created_at >= datetime('now', 'localtime', ?)
         GROUP BY model
         ORDER BY weightedScore DESC, totalCount DESC`,
        [`-${safeDays} days`]
    );

    const recentRow = await dbGet(
        `SELECT model,
                CAST((julianday('now', 'localtime') - julianday(created_at)) * 86400 AS INTEGER) AS agoSec
         FROM ai_audit_logs
         WHERE model IS NOT NULL AND TRIM(model) != ''
         ORDER BY id DESC LIMIT 1`
    );

    const totalScore = rows.reduce((acc, r) => acc + (Number(r.weightedScore) || 0), 0);
    const totalCalls = rows.reduce((acc, r) => acc + (Number(r.totalCount) || 0), 0);

    const ranking = rows.map(r => {
        const score = Number(r.weightedScore) || 0;
        const count = Number(r.totalCount) || 0;
        return {
            model: r.model,
            count,
            score,
            sharePercent: totalScore > 0 ? Math.round((score / totalScore) * 100) : 0,
            lastUsedAt: r.lastUsedAt || null
        };
    });

    return {
        days: safeDays,
        totalCalls,
        ranking,
        lastUsedModel: recentRow ? recentRow.model : null,
        lastUsedAgoSec: recentRow && recentRow.agoSec !== null ? Math.max(0, Number(recentRow.agoSec)) : null
    };
}

/**
 * 🌐 Ollama 설치 모델(/api/tags) 및 현재 적재 모델(/api/ps) 조회
 */
async function fetchOllamaInventory() {
    const [tagsRes, psRes] = await Promise.all([
        fetch(new URL('/api/tags', OLLAMA_HOST), { signal: AbortSignal.timeout(4000) }),
        fetch(new URL('/api/ps', OLLAMA_HOST), { signal: AbortSignal.timeout(4000) })
    ]);

    if (!tagsRes.ok || !psRes.ok) {
        throw new Error(`Ollama 상태 조회 실패 (tags=${tagsRes.status}, ps=${psRes.status})`);
    }

    const tagsJson = await tagsRes.json();
    const psJson = await psRes.json();

    const installed = (tagsJson.models || []).map(m => ({
        name: m.name || m.model,
        sizeMb: Math.round((Number(m.size) || 0) / (1024 * 1024))
    })).filter(m => m.name);

    const loaded = (psJson.models || []).map(m => ({
        name: m.name || m.model,
        sizeMb: Math.round((Number(m.size) || 0) / (1024 * 1024)),
        vramMb: Math.round((Number(m.size_vram || m.size) || 0) / (1024 * 1024))
    })).filter(m => m.name);

    return { installed, loaded };
}

/**
 * 🎯 4GB VRAM 예산 기반 최적 상주 대상 모델(1~2개) 선별
 */
function selectWarmupTargets(installedModels, usageStats) {
    const findInstalled = (name) => installedModels.find(m => isSameModel(m.name, name));

    // 사용량 순위 + 기본 설정 모델(균형, 빠른 대화)을 후보로 통합
    const candidateNames = [];
    const pushCandidate = (name) => {
        if (!name) return;
        if (!candidateNames.some(c => isSameModel(c, name))) {
            candidateNames.push(name);
        }
    };

    pushCandidate(getChatModel());
    (usageStats.ranking || []).forEach(r => pushCandidate(r.model));
    pushCandidate(getBalancedModel());

    const candidates = candidateNames
        .map(name => findInstalled(name))
        .filter(Boolean)
        .filter(m => m.sizeMb > 0 && m.sizeMb <= CO_RESIDENT_MODEL_MAX_MB);

    if (candidates.length === 0) return [];

    const targets = [candidates[0]];
    const isExclusiveModel = (name) => /gemma4|qwen3/i.test(String(name || ''));
    // 1위 + 2위 파일 크기 합계가 2,950MB 이하일 때만 2개 동시 상주 (단, gemma4/qwen3는 단독 상주)
    if (!isExclusiveModel(targets[0].name)) {
        for (let i = 1; i < candidates.length; i++) {
            const second = candidates[i];
            if (isExclusiveModel(second.name)) continue;
            if (targets[0].sizeMb + second.sizeMb <= DUAL_MODELS_MAX_MB) {
                targets.push(second);
                break;
            }
        }
    }

    return targets;
}

function resolveWarmupNumCtx(modelName) {
    try {
        const cfg = getAiConfig() || {};
        if (isSameModel(modelName, getChatModel())) {
            const c = parseInt(cfg.chatNumCtx, 10);
            if (!isNaN(c) && c >= 2048) return c;
        }
        if (isSameModel(modelName, getBalancedModel())) {
            const b = parseInt(cfg.balancedNumCtx, 10);
            if (!isNaN(b) && b >= 2048) return b;
        }
    } catch (_) {}
    if (/gemma4|gemma3:1b/i.test(String(modelName || ''))) return 8192;
    if (/gemma3:4b/i.test(String(modelName || ''))) return 2048;
    return DEFAULT_WARMUP_NUM_CTX;
}

/**
 * 🔥 단일 모델 빈 프롬프트 워밍업 (토큰 생성 없이 VRAM 적재, 실호출과 동일한 num_ctx 지정)
 */
async function warmSingleModel(modelName) {
    await ensureModelSlot(modelName);
    const numCtx = resolveWarmupNumCtx(modelName);
    const res = await fetch(new URL('/api/generate', OLLAMA_HOST), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: modelName,
            prompt: '',
            stream: false,
            keep_alive: '24h',
            options: { num_ctx: numCtx }
        }),
        signal: AbortSignal.timeout(90000)
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`워밍업 실패 (${modelName}, HTTP ${res.status}): ${errText.slice(0, 80)}`);
    }
    return true;
}

/**
 * 🚀 사용 비중 기반 자동 상주 실행
 */
async function runAutoWarmup({ force = false } = {}) {
    if (warmupInProgress) {
        return { skipped: true, reason: '이미 워밍업 작업이 진행 중입니다.', state: lastWarmupState };
    }

    const enabled = await isAutoWarmupEnabled();
    if (!enabled && !force) {
        lastWarmupState = {
            ...lastWarmupState,
            lastRunAt: new Date().toISOString(),
            lastResult: '비활성화됨',
            skippedReason: '관리자 설정에서 자동 상주가 꺼져 있습니다.'
        };
        return { skipped: true, reason: lastWarmupState.skippedReason, state: lastWarmupState };
    }

    warmupInProgress = true;
    try {
        const [usageStats, inventory] = await Promise.all([
            getModelUsageStats(7),
            fetchOllamaInventory()
        ]);

        const targets = selectWarmupTargets(inventory.installed, usageStats);
        if (targets.length === 0) {
            lastWarmupState = {
                lastRunAt: new Date().toISOString(),
                lastResult: '대상 없음',
                skippedReason: '4GB VRAM 예산 내 적재 가능한 설치 모델이 없습니다.',
                targets: [],
                loadedAfter: inventory.loaded
            };
            return { skipped: true, reason: lastWarmupState.skippedReason, state: lastWarmupState };
        }

        // 외부 서비스(family-album 등)의 비전/온디맨드 모델이 적재 중이면 분석 도중 축출하지 않도록 보류
        const activeExternalModel = inventory.loaded.find(
            l => !targets.some(t => isSameModel(t.name, l.name)) && /(?:qwen3-vl|moondream|llava|vision|e4b)/i.test(String(l.name || ''))
        );
        if (!force && activeExternalModel) {
            const reason = `비전/온디맨드 모델(${activeExternalModel.name}) 적재 중으로 자동 상주 보류`;
            lastWarmupState = {
                lastRunAt: new Date().toISOString(),
                lastResult: '유휴 대기',
                skippedReason: reason,
                targets,
                loadedAfter: inventory.loaded
            };
            return { skipped: true, reason, state: lastWarmupState };
        }

        // 최근 3분 이내 다른 모델(예: 사진 분석 moondream, 4B 모델) 사용 중이면 자동 교체 보류
        const isRecentlyActive = usageStats.lastUsedAgoSec !== null && usageStats.lastUsedAgoSec < IDLE_GUARD_SEC;
        const hasNonTargetLoaded = inventory.loaded.some(
            l => !targets.some(t => isSameModel(t.name, l.name))
        );
        if (!force && isRecentlyActive && hasNonTargetLoaded) {
            const reason = `최근 ${usageStats.lastUsedAgoSec}초 전 모델(${usageStats.lastUsedModel}) 사용으로 유휴 전환 대기 중`;
            lastWarmupState = {
                lastRunAt: new Date().toISOString(),
                lastResult: '유휴 대기',
                skippedReason: reason,
                targets,
                loadedAfter: inventory.loaded
            };
            return { skipped: true, reason, state: lastWarmupState };
        }

        const missingTargets = targets.filter(
            t => !inventory.loaded.some(l => isSameModel(l.name, t.name))
        );

        if (missingTargets.length === 0) {
            lastWarmupState = {
                lastRunAt: new Date().toISOString(),
                lastResult: '이미 최적 상주 중',
                skippedReason: null,
                targets,
                loadedAfter: inventory.loaded
            };
            return { skipped: false, warmed: [], state: lastWarmupState };
        }

        const warmed = [];
        for (const t of missingTargets) {
            console.log(`🔥 [aiModelWarmup] 사용 비중 기반 자동 탑재 시작: ${t.name} (${t.sizeMb}MB)`);
            await warmSingleModel(t.name);
            warmed.push(t.name);
        }

        const afterInventory = await fetchOllamaInventory().catch(() => inventory);
        lastWarmupState = {
            lastRunAt: new Date().toISOString(),
            lastResult: `탑재 완료 (${warmed.join(', ')})`,
            skippedReason: null,
            targets,
            loadedAfter: afterInventory.loaded
        };
        console.log(`✅ [aiModelWarmup] 자동 상주 완료: ${warmed.join(', ')}`);
        return { skipped: false, warmed, state: lastWarmupState };
    } catch (err) {
        console.warn('⚠️ [aiModelWarmup] 자동 상주 점검 실패:', err.message);
        lastWarmupState = {
            ...lastWarmupState,
            lastRunAt: new Date().toISOString(),
            lastResult: `오류: ${err.message}`,
            skippedReason: err.message
        };
        return { skipped: true, error: err.message, state: lastWarmupState };
    } finally {
        warmupInProgress = false;
    }
}

/**
 * 📋 관리자 페이지용 종합 상태 조회
 */
async function getWarmupDashboardStatus() {
    const [enabled, usageStats, inventory] = await Promise.all([
        isAutoWarmupEnabled(),
        getModelUsageStats(7),
        fetchOllamaInventory().catch(() => ({ installed: [], loaded: [] }))
    ]);
    const targets = selectWarmupTargets(inventory.installed, usageStats);

    return {
        enabled,
        inProgress: warmupInProgress,
        vramBudgetDesc: `상시 공존 후보 ${CO_RESIDENT_MODEL_MAX_MB}MB 이하 / 2개 동시 ${DUAL_MODELS_MAX_MB}MB 이하 (4B 모델은 5분 온디맨드)`,
        usageStats,
        recommendedTargets: targets,
        loadedModels: inventory.loaded,
        lastState: lastWarmupState
    };
}

/**
 * ⏰ 포털 서버 기동 시 자동 상주 스케줄러 등록
 */
function initAiModelWarmupScheduler() {
    if (warmupTimer) return;
    // 서버 기동 15초 후 첫 점검 실행
    setTimeout(() => {
        runAutoWarmup({ force: false }).catch(() => {});
    }, 15000);

    warmupTimer = setInterval(() => {
        runAutoWarmup({ force: false }).catch(() => {});
    }, WARMUP_INTERVAL_MS);

    console.log('🔥 [aiModelWarmup] 사용 비중 기반 자동 VRAM 상주 스케줄러 가동 (10분 주기)');
}

module.exports = {
    isAutoWarmupEnabled,
    setAutoWarmupEnabled,
    getModelUsageStats,
    selectWarmupTargets,
    runAutoWarmup,
    getWarmupDashboardStatus,
    initAiModelWarmupScheduler
};
