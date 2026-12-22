const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const cryptoService = require('./crypto.service');

const CONFIG_PATH = path.join(__dirname, '../config/kindergarten.json');
const PYTHON_PATH = path.join(__dirname, '../venv/bin/python3');
const CRAWLER_PATH = path.join(__dirname, '../scripts/kindergarten_crawler.py');

// 로컬 환경 판별: /mnt/hdd_ext4 또는 /mnt/hdd 가 직접 연결된 PC인지, 아니면 원격 메인 서버(노트9)인지 자동 감지
const isLocalWorker = process.env.IS_KINDERGARTEN_LOCAL_AGENT === 'true' || fs.existsSync('/mnt/hdd_ext4') || fs.existsSync('/mnt/hdd');

function getAgentUrl() {
    const cfg = loadConfig();
    const raw = process.env.KINDERGARTEN_AGENT_URL || cfg.AGENT_URL || 'http://localhost:5055';
    try {
        const u = new URL(raw);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
            return raw.replace(/\/+$/, '');
        }
    } catch (e) {}
    return 'http://localhost:5055';
}

function getAgentHeaders(extra = {}) {
    const headers = { ...extra };
    if (process.env.KINDERGARTEN_AGENT_SECRET) {
        headers['X-Agent-Secret'] = process.env.KINDERGARTEN_AGENT_SECRET;
    }
    return headers;
}

// 싱글톤 상태 객체 (로컬 워커용)
const state = {
    isRunning: false,
    process: null,
    pid: null,
    startedAt: null,
    logs: [],
    maxLogs: 200,
    lastResult: null
};
let lastNotifiedExecutedAt = null;
const RECENT_NOTIFY_WINDOW_MS = 6 * 60 * 60 * 1000;

function parseExecutedAtKstMs(executedAtStr) {
    if (!executedAtStr || typeof executedAtStr !== 'string') return null;
    const m = executedAtStr.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/);
    if (!m) return null;
    const ms = Date.parse(`${m[1]}T${m[2]}+09:00`);
    return Number.isFinite(ms) ? ms : null;
}

function formatBoardDownloadSummary(report) {
    if (!report || typeof report !== 'object') return '';
    const entries = Object.entries(report)
        .filter(([, item]) => item && Number(item.downloaded) > 0)
        .sort((a, b) => Number(b[1].downloaded) - Number(a[1].downloaded));
    if (entries.length === 0) return '';
    const top = entries.slice(0, 3).map(([name, item]) => `${String(name).slice(0, 24)} ${Number(item.downloaded)}장`);
    const rest = entries.length - top.length;
    return rest > 0 ? `${top.join(', ')} 외 ${rest}곳` : top.join(', ');
}

function buildKindergartenNotificationPayload(result) {
    const total = Math.max(0, Number(result && result.total_downloaded) || 0);
    const boardSummary = formatBoardDownloadSummary(result && result.report);
    const executedAt = String((result && result.executed_at) || '').trim();
    return {
        service_key: 'album',
        event_type: 'album.kindergarten_synced',
        recipient_id: 'role:all',
        title: '🎒 유치원 새 사진 저장 완료',
        body: `외장하드에 새 사진 ${total}장이 저장되었어요.${boardSummary ? ` (${boardSummary})` : ''}`,
        action_url: 'https://j-jg.cc/kindergarten',
        dedup_key: `kindergarten_synced:${executedAt}`
    };
}

async function notifyKindergartenSynced(result, { requireRecent = false } = {}) {
    if (!result || result.success !== true) return false;
    const total = Number(result.total_downloaded) || 0;
    const executedAt = String(result.executed_at || '').trim();
    if (total <= 0 || !executedAt) return false;

    if (requireRecent) {
        const execMs = parseExecutedAtKstMs(executedAt);
        if (execMs === null || Math.abs(Date.now() - execMs) > RECENT_NOTIFY_WINDOW_MS) {
            return false;
        }
    }

    const cfg = loadConfig();
    if (lastNotifiedExecutedAt === executedAt || cfg.LAST_NOTIFIED_EXECUTED_AT === executedAt) {
        return false;
    }

    lastNotifiedExecutedAt = executedAt;
    cfg.LAST_NOTIFIED_EXECUTED_AT = executedAt;
    cfg.LAST_RUN = result;
    updateConfig(cfg);

    const payload = buildKindergartenNotificationPayload(result);

    if (isLocalWorker && process.env.IS_KINDERGARTEN_LOCAL_AGENT === 'true') {
        const secret = process.env.INTERNAL_API_SECRET || '';
        if (!secret) return false;
        const baseUrl = (process.env.KINDERGARTEN_NOTIFY_PORTAL_URL || 'http://192.168.50.111:3004').replace(/\/+$/, '');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
            await fetch(`${baseUrl}/api/push/events`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': secret },
                body: JSON.stringify(payload),
                signal: controller.signal
            });
            return true;
        } catch (err) {
            console.warn('[유치원서비스] 포털 알림 전달 실패:', err && err.message ? err.message : err);
            return false;
        } finally { clearTimeout(timer); }
    }
    try {
        const { publishNotificationEvent } = require('./notification/hub.service');
        await publishNotificationEvent(payload);
        return true;
    } catch (err) {
        console.warn('[유치원서비스] 통합 알림 허브 발송 실패:', err && err.message ? err.message : err);
        return false;
    }
}

// 설정 로드
function loadConfig() {
    try {
        if (!fs.existsSync(CONFIG_PATH)) {
            const defaultConfig = {
                HDD_BASE_PATH: '/mnt/hdd_ext4',
                ROOT_URL: 'https://www.bonbu.kr/',
                USER_ID_ENC: '',
                USER_PW_ENC: '',
                TARGET_BOARDS: {
                    '소망반_16번게시판': 'https://www.bonbu.kr/main/sub.html?boardID=www16',
                    '열매반_17번게시판': 'https://www.bonbu.kr/main/sub.html?boardID=www17'
                },
                LAST_RUN: null
            };
            fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig, null, 2), 'utf8');
            return defaultConfig;
        }
        const data = fs.readFileSync(CONFIG_PATH, 'utf8');
        return JSON.parse(data);
    } catch (err) {
        console.error('[유치원서비스] 설정 파일 로드 실패:', err);
        return {
            HDD_BASE_PATH: '/mnt/hdd_ext4',
            ROOT_URL: 'https://www.bonbu.kr/',
            USER_ID_ENC: '',
            USER_PW_ENC: '',
            TARGET_BOARDS: {},
            LAST_RUN: null
        };
    }
}

// 설정 저장
function updateConfig(newConfig) {
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(newConfig, null, 2), 'utf8');
        return true;
    } catch (err) {
        console.error('[유치원서비스] 설정 파일 저장 실패:', err);
        return false;
    }
}

// 공개용 설정 (비밀번호 마스킹)
function getPublicConfig() {
    const cfg = loadConfig();
    let maskedId = '';
    let hasPw = false;

    if (cfg.USER_ID_ENC) {
        try {
            const plainId = cryptoService.decryptMemoText(cfg.USER_ID_ENC, 'system');
            if (plainId === '🔒 [암호화된 메모]') {
                maskedId = '복호화 실패(재입력 필요)';
            } else if (plainId && plainId.length > 2) {
                maskedId = plainId.slice(0, 2) + '*'.repeat(plainId.length - 2);
            } else if (plainId) {
                maskedId = plainId[0] + '*';
            }
        } catch (e) {
            maskedId = '설정됨';
        }
    }

    if (cfg.USER_PW_ENC) {
        hasPw = true;
    }

    return {
        hddBasePath: cfg.HDD_BASE_PATH || '/mnt/hdd_ext4',
        rootUrl: cfg.ROOT_URL || 'https://www.bonbu.kr/',
        userIdMasked: maskedId,
        hasUserId: Boolean(cfg.USER_ID_ENC),
        hasUserPw: hasPw,
        targetBoards: cfg.TARGET_BOARDS || {},
        lastRun: cfg.LAST_RUN || null,
        isLocalWorker
    };
}

// 사용자 설정 저장 (아이디/비번 암호화)
async function saveCredentialsAndSettings({ userId, userPw, targetBoards, hddBasePath }) {
    const cfg = loadConfig();

    if (userId !== undefined && userId.trim() !== '') {
        cfg.USER_ID_ENC = cryptoService.encryptMemoText(userId.trim(), 'system');
    }
    if (userPw !== undefined && userPw.trim() !== '') {
        cfg.USER_PW_ENC = cryptoService.encryptMemoText(userPw.trim(), 'system');
    }
    if (targetBoards && typeof targetBoards === 'object') {
        cfg.TARGET_BOARDS = targetBoards;
    }
    if (hddBasePath && typeof hddBasePath === 'string' && hddBasePath.trim()) {
        cfg.HDD_BASE_PATH = hddBasePath.trim();
    }

    const ok = updateConfig(cfg);

    // 원격 서버(노트9)에서 실행된 경우 로컬 PC 에이전트에도 동기화 전달 시도
    if (!isLocalWorker) {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 3000);
            await fetch(`${getAgentUrl()}/config`, {
                method: 'POST',
                headers: getAgentHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ userId, userPw, targetBoards, hddBasePath }),
                signal: controller.signal
            }).catch(() => {});
            clearTimeout(timeout);
        } catch (e) {}
    }

    return { success: ok, config: getPublicConfig() };
}

// 복호화된 크레덴셜 로드
function getDecryptedCredentials() {
    const cfg = loadConfig();
    let id = '';
    let pw = '';
    let decryptError = false;

    if (cfg.USER_ID_ENC) {
        id = cryptoService.decryptMemoText(cfg.USER_ID_ENC, 'system');
        if (id === '🔒 [암호화된 메모]') decryptError = true;
    }
    if (cfg.USER_PW_ENC) {
        pw = cryptoService.decryptMemoText(cfg.USER_PW_ENC, 'system');
        if (pw === '🔒 [암호화된 메모]') decryptError = true;
    }
    return { id, pw, decryptError, cfg };
}

// 로그 추가
function appendLog(line) {
    const cleanLine = line.trim();
    if (!cleanLine) return;
    const entry = {
        time: new Date().toLocaleTimeString('ko-KR', { hour12: false }),
        text: cleanLine
    };
    state.logs.push(entry);
    if (state.logs.length > state.maxLogs) {
        state.logs.shift();
    }
}

// 크롤러 실행
async function startCrawler() {
    // 1. 원격 서버(노트9)인 경우: 로컬 PC 에이전트로 스마트 위임
    if (!isLocalWorker) {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(`${getAgentUrl()}/run`, {
                method: 'POST',
                headers: getAgentHeaders({ 'Content-Type': 'application/json' }),
                signal: controller.signal
            });
            clearTimeout(timeout);
            return await res.json();
        } catch (err) {
            return {
                success: false,
                message: '로컬 PC(HP 노트북)가 오프라인 상태이거나 에이전트가 꺼져 있습니다. PC 전원을 켜주세요.'
            };
        }
    }

    // 2. 로컬 PC인 경우: 직접 크롤러 프로세스 구동
    if (state.isRunning) {
        return { success: false, message: '이미 사진 수집이 실행 중입니다.' };
    }

    const { id, pw, decryptError, cfg } = getDecryptedCredentials();

    if (decryptError) {
        return { success: false, message: '유치원 계정 복호화에 실패했습니다. 설정에서 아이디와 비밀번호를 다시 저장해주세요.' };
    }

    if (!id || !pw) {
        return { success: false, message: '유치원 로그인 아이디와 비밀번호를 먼저 설정해주세요.' };
    }

    if (!fs.existsSync(PYTHON_PATH)) {
        return { success: false, message: `파이썬 실행 환경을 찾을 수 없습니다: ${PYTHON_PATH}` };
    }

    if (!fs.existsSync(CRAWLER_PATH)) {
        return { success: false, message: `크롤러 스크립트를 찾을 수 없습니다: ${CRAWLER_PATH}` };
    }

    state.isRunning = true;
    state.startedAt = new Date().toISOString();
    state.logs = [];
    appendLog('[시스템] 유치원 사진 자동 수집 프로세스를 시작합니다.');

    const env = {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        BONBU_USER_ID: id,
        BONBU_USER_PW: pw,
        BONBU_HDD_BASE_PATH: cfg.HDD_BASE_PATH || '/mnt/hdd_ext4',
        BONBU_ROOT_URL: cfg.ROOT_URL || 'https://www.bonbu.kr/',
        BONBU_TARGET_BOARDS: JSON.stringify(cfg.TARGET_BOARDS || {})
    };

    try {
        const child = spawn(PYTHON_PATH, [CRAWLER_PATH], { env });
        state.process = child;
        state.pid = child.pid;

        let jsonBuffer = '';
        let isJsonSection = false;

        child.stdout.on('data', (data) => {
            const text = data.toString('utf8');
            const lines = text.split('\n');

            for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line) continue;

                if (line === '--- JSON_RESULT_START ---') {
                    isJsonSection = true;
                    jsonBuffer = '';
                    continue;
                }
                if (line === '--- JSON_RESULT_END ---') {
                    isJsonSection = false;
                    try {
                        state.lastResult = JSON.parse(jsonBuffer);
                        cfg.LAST_RUN = state.lastResult;
                        updateConfig(cfg);
                        notifyKindergartenSynced(state.lastResult, { requireRecent: false })
                            .catch((e) => console.warn('[유치원서비스] 완료 알림 발송 실패:', e.message));
                    } catch (e) {
                        console.error('[유치원서비스] JSON 파싱 오류:', e);
                    }
                    continue;
                }

                if (isJsonSection) {
                    jsonBuffer += line;
                } else {
                    appendLog(line);
                }
            }
        });

        child.stderr.on('data', (data) => {
            const text = data.toString('utf8');
            appendLog(`[오류/경고] ${text}`);
        });

        child.on('close', (code) => {
            state.isRunning = false;
            state.process = null;
            state.pid = null;
            const endMsg = code === 0 ? '정상 완결되었습니다.' : `종료 코드(${code})로 마감되었습니다.`;
            appendLog(`[시스템] 수집 프로세스가 ${endMsg}`);
        });

        child.on('error', (err) => {
            state.isRunning = false;
            state.process = null;
            state.pid = null;
            appendLog(`[시스템 오류] 프로세스 실행 실패: ${err.message}`);
        });

        return { success: true, message: '수집 프로세스가 백그라운드에서 시작되었습니다.' };
    } catch (err) {
        state.isRunning = false;
        return { success: false, message: `프로세스 기동 중 예외: ${err.message}` };
    }
}

// 현재 상태 및 최근 로그 반환
async function getStatus() {
    // 1. 원격 서버(노트9)인 경우: 로컬 PC 에이전트로부터 상태 조회
    if (!isLocalWorker) {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 3000);
            const res = await fetch(`${getAgentUrl()}/status`, {
                headers: getAgentHeaders(),
                signal: controller.signal
            });
            clearTimeout(timeout);
            const data = await res.json();
            if (data.success) {
                if (data.status && !data.status.isRunning && data.status.lastResult) {
                    notifyKindergartenSynced(data.status.lastResult, { requireRecent: true }).catch(() => {});
                }
                return data.status;
            }
        } catch (e) {
            const cfg = loadConfig();
            return {
                isRunning: false,
                isOffline: true,
                message: '로컬 PC(HP 노트북)가 꺼져 있습니다.',
                logs: [{ time: '--:--', text: '[안내] 로컬 PC가 오프라인 상태입니다.' }],
                lastResult: cfg.LAST_RUN || null
            };
        }
    }

    // 2. 로컬 PC인 경우: 로컬 상태 반환
    const cfg = loadConfig();
    return {
        isRunning: state.isRunning,
        pid: state.pid,
        startedAt: state.startedAt,
        logs: state.logs,
        lastResult: state.lastResult || cfg.LAST_RUN || null
    };
}

// 누적 로그 파일 읽기
async function getCumulativeHistoryLog() {
    if (!isLocalWorker) {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 3000);
            const res = await fetch(`${getAgentUrl()}/history-log`, {
                headers: getAgentHeaders(),
                signal: controller.signal
            });
            clearTimeout(timeout);
            const data = await res.json();
            if (data.success) return data.log;
        } catch (e) {
            return { exists: false, content: '로컬 PC가 오프라인 상태이거나 응답하지 않습니다.' };
        }
    }

    const cfg = loadConfig();
    const basePath = cfg.HDD_BASE_PATH || '/mnt/hdd_ext4';
    const logPath = path.join(basePath, '유치원_사진_다운로드', 'collection_history.log');

    try {
        if (!fs.existsSync(logPath)) {
            return { exists: false, content: '아직 기록된 누적 로그가 없습니다.' };
        }
        const fullContent = fs.readFileSync(logPath, 'utf8');
        const lines = fullContent.split('\n');
        const recent = lines.slice(-60).join('\n');
        return { exists: true, content: recent };
    } catch (err) {
        return { exists: false, content: `로그 파일 읽기 실패: ${err.message}` };
    }
}

module.exports = {
    loadConfig,
    getPublicConfig,
    saveCredentialsAndSettings,
    startCrawler,
    getStatus,
    getCumulativeHistoryLog,
    buildKindergartenNotificationPayload,
    notifyKindergartenSynced
};
