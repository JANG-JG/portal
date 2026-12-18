/**
 * 로컬 Ollama 백그라운드 자동화 제어·로그 통합 서비스 (ollamaOps.service.js)
 * - 노트 9 ops_config.json ON/OFF 관리 (0600 atomic write)
 * - 노트 9(ops_log.jsonl) + HP17(ops_log_hp17.jsonl) 최근 이력 병합 조회
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { WORKSPACE_ROOT } = require('../../config/constants');

const CONFIG_FILENAME = 'ops_config.json';
const NOTE9_LOG_FILENAME = 'ops_log.jsonl';
const HP17_LOG_FILENAME = 'ops_log_hp17.jsonl';
const MAX_LINES_PER_FILE = 200;
const OK_STATUSES = new Set(['ok', 'sent', 'sent_ok']);
const IGNORED_STATUSES = new Set(['disabled', 'empty_input']);

/**
 * ollama_ops 런타임 디렉터리 경로를 탐색합니다.
 * @returns {string}
 */
function getOllamaOpsDir() {
    const candidates = [
        path.join(os.homedir(), 'scripts', 'ollama_ops'),
        path.join(WORKSPACE_ROOT, 'scripts', 'ollama_ops'),
        path.resolve(__dirname, '../../../scripts/ollama_ops')
    ];
    for (const dir of candidates) {
        if (fs.existsSync(dir)) return dir;
    }
    return candidates[0];
}

function parseEnvEnabledState() {
    const raw = (process.env.OLLAMA_AUTO_ENABLED || '').trim();
    if (!raw) {
        return { envOverride: false, envEnabled: null };
    }
    const disabled = ['0', 'false', 'no', 'off'].includes(raw.toLowerCase());
    return { envOverride: true, envEnabled: !disabled };
}

/**
 * 로컬 Ollama 자동화 ON/OFF 설정을 읽습니다.
 * @param {string} [opsDir]
 * @returns {object}
 */
function loadOpsConfig(opsDir = getOllamaOpsDir()) {
    const cfgPath = path.join(opsDir, CONFIG_FILENAME);
    const { envOverride, envEnabled } = parseEnvEnabledState();
    let enabled = true;
    let updatedAt = null;
    let updatedBy = null;
    let source = 'default';

    try {
        if (fs.existsSync(cfgPath)) {
            const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.enabled === 'boolean') {
                    enabled = parsed.enabled;
                    source = 'file';
                }
                if (typeof parsed.updated_at === 'string' && parsed.updated_at.trim()) {
                    updatedAt = parsed.updated_at.trim();
                }
                if (typeof parsed.updated_by === 'string' && parsed.updated_by.trim()) {
                    updatedBy = parsed.updated_by.trim();
                }
            }
        }
    } catch (_) {
        // 손상된 설정 파일은 기본값(켜짐)으로 폴백합니다.
    }

    return {
        enabled,
        updated_at: updatedAt,
        updated_by: updatedBy,
        source,
        envOverride,
        envEnabled
    };
}

/**
 * 로컬 Ollama 자동화 ON/OFF 설정을 0600 권한으로 원자적 저장합니다.
 * @param {{ enabled: boolean }} payload
 * @param {string} [updatedBy]
 * @param {string} [opsDir]
 * @returns {object}
 */
function saveOpsConfig(payload, updatedBy = 'admin', opsDir = getOllamaOpsDir()) {
    if (!payload || typeof payload.enabled !== 'boolean') {
        throw new TypeError('enabled 값은 boolean이어야 합니다.');
    }

    const cfgPath = path.join(opsDir, CONFIG_FILENAME);
    const tmpPath = `${cfgPath}.tmp`;
    const record = {
        enabled: payload.enabled,
        updated_at: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }),
        updated_by: String(updatedBy || 'admin').slice(0, 60)
    };

    fs.mkdirSync(opsDir, { recursive: true });
    try {
        fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
        fs.renameSync(tmpPath, cfgPath);
        try {
            fs.chmodSync(cfgPath, 0o600);
        } catch (_) {}
    } catch (err) {
        try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch (_) {}
        throw err;
    }

    return loadOpsConfig(opsDir);
}

function readJsonlFile(filePath, sourceName) {
    if (!fs.existsSync(filePath)) return [];
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const lines = raw.split(/\r?\n/).filter((ln) => ln.trim()).slice(-MAX_LINES_PER_FILE);
        const out = [];
        lines.forEach((line, idx) => {
            try {
                const parsed = JSON.parse(line);
                if (!parsed || typeof parsed !== 'object') return;
                const duration = Number(parsed.duration_ms);
                out.push({
                    ts: typeof parsed.ts === 'string' ? parsed.ts.slice(0, 32) : '',
                    source: sourceName,
                    job: typeof parsed.job === 'string' ? parsed.job.slice(0, 48) : '',
                    status: typeof parsed.status === 'string' ? parsed.status.slice(0, 32) : '',
                    model: typeof parsed.model === 'string' ? parsed.model.slice(0, 64) : '',
                    duration_ms: Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : 0,
                    detail: typeof parsed.detail === 'string' ? parsed.detail.slice(0, 300) : '',
                    _idx: idx
                });
            } catch (_) {
                // 손상된 단일 JSONL 행은 건너뜁니다.
            }
        });
        return out;
    } catch (_) {
        return [];
    }
}

function classifyStatus(status) {
    if (OK_STATUSES.has(status)) return 'ok';
    if (IGNORED_STATUSES.has(status)) return 'ignored';
    return 'fail';
}

/**
 * 노트 9과 HP17의 자동화 실행 로그를 병합·정렬·필터링해 반환합니다.
 * @param {{ limit?: number, source?: string, status?: string }} [options]
 * @param {string} [opsDir]
 * @returns {{ logs: Array<object>, summary: object }}
 */
function readOpsLogs({ limit = 50, source = 'all', status = 'all' } = {}, opsDir = getOllamaOpsDir()) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const note9Entries = readJsonlFile(path.join(opsDir, NOTE9_LOG_FILENAME), 'note9');
    const hp17Entries = readJsonlFile(path.join(opsDir, HP17_LOG_FILENAME), 'hp17');

    const merged = [...note9Entries, ...hp17Entries].sort((a, b) => {
        if (b.ts !== a.ts) return b.ts.localeCompare(a.ts);
        return b._idx - a._idx;
    });

    let okCount = 0;
    let failCount = 0;
    for (const item of merged) {
        const cls = classifyStatus(item.status);
        if (cls === 'ok') okCount += 1;
        else if (cls === 'fail') failCount += 1;
    }

    const summary = {
        total: merged.length,
        note9Count: note9Entries.length,
        hp17Count: hp17Entries.length,
        okCount,
        failCount,
        lastTs: merged.length > 0 && merged[0].ts ? merged[0].ts : null
    };

    const filtered = merged
        .filter((item) => source === 'all' || item.source === source)
        .filter((item) => status === 'all' || classifyStatus(item.status) === status)
        .slice(0, safeLimit)
        .map(({ _idx, ...clean }) => clean);

    return { logs: filtered, summary };
}

module.exports = {
    getOllamaOpsDir,
    loadOpsConfig,
    saveOpsConfig,
    readOpsLogs
};
