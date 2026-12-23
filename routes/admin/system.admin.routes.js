const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const { resolveDbPath, getDynamicDbMap, getFileSizeStr } = require('../../services/adminDbInspector.service');
const { getAllModules } = require('../../services/moduleRegistry.service');

const { db, newsDb } = require('../../services/db');
const { WORKSPACE_ROOT, SECONDARY_HOST } = require('../../config/constants');
const { sendServerTelegram } = require('../../services/unifiedNotificationScheduler');
const {
    getCurrentCpuPercent,
    getLatestPidCpuMap,
    formatUptime,
    getRealMemoryInfo,
    getRealServerUptime,
    getSecondaryServerStatus,
    getTopMemoryProcesses,
    getCpuTemperature,
    getDiskUsage
} = require('../../services/systemMonitor.service');

// 1. 전체 프로세스(PM2), DB 용량, 시스템 리소스 현황 및 듀얼 서버 모니터링
let adminOverviewCache = null;
let adminOverviewCacheTime = 0;
let isAdminOverviewUpdating = false;

router.get('/overview', async (req, res) => {
    try {
        const now = Date.now();
        const force = req.query.force === '1' || req.query.force === 'true';
        if (!force && adminOverviewCache && (now - adminOverviewCacheTime < 8000 || isAdminOverviewUpdating)) {
            return res.json(adminOverviewCache);
        }
        isAdminOverviewUpdating = true;

        const [tempInfo, diskInfo, secondaryServer, topMemList, realUptime] = await Promise.all([
            getCpuTemperature(),
            getDiskUsage(),
            getSecondaryServerStatus(),
            getTopMemoryProcesses(),
            getRealServerUptime()
        ]);

        const currentCpuPercent = getCurrentCpuPercent();
        const latestPidCpuMap = getLatestPidCpuMap();

        execFile('pm2', ['jlist'], { timeout: 3000, maxBuffer: 1024 * 1024 * 2 }, (err, stdout) => {
            let processes = [];
            if (!err && stdout) {
                try {
                    const list = JSON.parse(stdout);
                    const displayNames = {
                        'portal': '🏠 JG 통합 포털',
                        'blood-pressure-app': '🩸 혈압 관리 서비스',
                        'asset': '💰 내 자산 관리 서비스',
                        'family-album': '📸 가족 앨범 서비스',
                        'news-dashboard': '📰 AI 뉴스 대시보드',
                        'news-scheduler': '⏱️ 모닝 뉴스 스케줄러 데몬',
                        'cloudflared': '🛡️ Cloudflare 보안 터널',
                        'server-watchdog': '🐕 포털 외부 감시 데몬'
                    };
                    const ports = {
                        'portal': '3004',
                        'blood-pressure-app': '3000',
                        'asset': '3003',
                        'family-album': '3005',
                        'news-dashboard': '5050',
                        'news-scheduler': 'Daemon',
                        'cloudflared': 'Tunnel',
                        'server-watchdog': 'Daemon'
                    };
                    processes = list.map(p => {
                        const pidStr = String(p.pid);
                        let cpuVal = '-';
                        if (latestPidCpuMap[pidStr] !== undefined) {
                            cpuVal = `${latestPidCpuMap[pidStr].toFixed(1)}%`;
                        } else if (p.monit && p.monit.cpu > 0) {
                            cpuVal = `${p.monit.cpu}%`;
                        } else if (p.pm2_env?.status === 'online') {
                            cpuVal = '0.0%';
                        }
                        return {
                            name: p.name,
                            displayName: displayNames[p.name] || (`⚙️ ${p.name}`),
                            status: p.pm2_env?.status || 'unknown',
                            pid: p.pid,
                            pm_id: p.pm_id,
                            memory: p.monit ? (p.monit.memory / 1024 / 1024).toFixed(1) + ' MB' : '-',
                            cpu: cpuVal,
                            restarts: p.pm2_env?.restart_time || 0,
                            port: ports[p.name] || '-'
                        };
                    });
                } catch (e) {}
            }

            const dbs = {};
            const dbList = [];
            try {
                const dynMap = getDynamicDbMap();
                Object.values(dynMap).forEach(item => {
                    if (item.isPrimaryForPath) {
                        const sizeStr = getFileSizeStr(item.path);
                        dbs[item.key] = sizeStr;
                        if (item.key === 'blood') dbs.health = sizeStr;
                        if (item.key === 'news') dbs.briefing = sizeStr;
                        dbList.push({
                            key: item.key,
                            name: item.name,
                            size: sizeStr,
                            path: item.path,
                            isRemote: Boolean(item.isRemote),
                            isAutoDiscovered: Boolean(item.isAutoDiscovered),
                            serverName: item.serverName
                        });
                    }
                });
            } catch (e) {
                console.error('[System Admin] 동적 DB 목록 수집 오류:', e.message);
            }

            const memoryInfo = getRealMemoryInfo();
            const uptimeStr = realUptime || formatUptime(os.uptime());

            const responseData = {
                success: true,
                processes,
                dbs,
                dbList,
                topMemoryProcesses: topMemList || [],
                dualServers: {
                    primary: {
                        name: '삼성 갤럭시 노트 9 (메인 앱 서버)',
                        ip: '192.168.50.111:2222',
                        role: '포털, 혈압, 자산, AI 뉴스, Cloudflare 터널',
                        status: 'online',
                        uptime: uptimeStr,
                        cpu: `${currentCpuPercent}%`,
                        mem: memoryInfo.percent
                    },
                    secondary: secondaryServer
                },
                system: {
                    memUsage: memoryInfo.percent,
                    memFree: memoryInfo.free,
                    memTotal: memoryInfo.total,
                    uptimeStr: uptimeStr,
                    cpu: {
                        percent: `${currentCpuPercent}%`,
                        percentNum: currentCpuPercent,
                        temp: tempInfo.temp !== null ? `${tempInfo.temp}°C` : '비인가 (SELinux 격리)',
                        tempStatus: tempInfo.status
                    },
                    memory: memoryInfo,
                    disk: diskInfo
                }
            };

            adminOverviewCache = responseData;
            adminOverviewCacheTime = Date.now();
            isAdminOverviewUpdating = false;
            res.json(responseData);
        });
    } catch (err) {
        isAdminOverviewUpdating = false;
        console.error('관리자 오버뷰 조회 오류:', err);
        res.status(500).json({ success: false, message: '서버 상태 조회 실패' });
    }
});

// 1-2. 보조 서버(HP 노트북) 즉시 실시간 핑 테스트 API
router.get('/secondary/ping', async (req, res) => {
    try {
        const secondary = await getSecondaryServerStatus(true);
        res.json({ success: true, secondary });
    } catch (e) {
        res.status(500).json({ success: false, message: '보조 서버 핑 테스트 실패: ' + e.message });
    }
});

// 1-3. 보조 서버(HP 노트북) 즉시 핫 백업 전송 수동 트리거 API
let isManualBackupRunning = false;
router.post('/secondary/backup-now', (req, res) => {
    if (isManualBackupRunning) {
        return res.status(429).json({ success: false, message: '이미 백업 작업이 진행 중입니다. 잠시 후 다시 시도해주세요.' });
    }

    let scriptPath = path.resolve(WORKSPACE_ROOT, 'scripts', 'backup-to-secondary.sh');
    if (!fs.existsSync(scriptPath)) {
        const altPath = path.join(os.homedir(), 'scripts', 'backup-to-secondary.sh');
        if (fs.existsSync(altPath)) scriptPath = altPath;
    }

    if (!fs.existsSync(scriptPath)) {
        return res.status(404).json({ success: false, message: '백업 스크립트를 찾을 수 없습니다: ' + scriptPath });
    }

    isManualBackupRunning = true;
    console.log('[Admin] 수동 보조 서버 백업 작업 시작:', scriptPath);

    execFile('bash', [scriptPath], { timeout: 120000 }, (error, stdout, stderr) => {
        isManualBackupRunning = false;
        if (error) {
            console.error('[Admin] 수동 백업 실패:', error, stderr);
            return res.status(500).json({
                success: false,
                message: '백업 실행 중 오류가 발생했습니다: ' + (error.message || stderr),
                details: stderr || stdout
            });
        }

        console.log('[Admin] 수동 백업 완료');
        res.json({
            success: true,
            message: '✅ 보조 서버(HP 노트북)로의 핫 백업 및 Rsync 전송이 성공적으로 완료되었습니다!',
            output: (stdout || '').split('\n').filter(Boolean).slice(-6).join('\n')
        });
    });
});

// 보조 서버(family-wiki, ssd-https-agent) 및 메인 서버 로컬 PM2 통합 실행 헬퍼
const ALLOWED_LOCAL_PM2_PROCS = new Set([
    'portal',
    'blood-pressure-app',
    'asset',
    'family-album',
    'news-dashboard',
    'news-scheduler',
    'server-watchdog',
    'cloudflared',
    'pm2-logrotate'
]);
const SECONDARY_PM2_PROCS = new Set(['family-wiki', 'ssd-https-agent']);
const SECONDARY_LOG_TARGETS = new Set(['family-wiki', 'ssd-https-agent', 'secondary-all', 'secondary-system']);
const VALID_PM2_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;

function isAllowedPm2Process(name) {
    return Boolean(name && VALID_PM2_NAME_REGEX.test(name) && (ALLOWED_LOCAL_PM2_PROCS.has(name) || SECONDARY_PM2_PROCS.has(name)));
}

function runPm2LocalArgs(pm2Args, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    return execFile('pm2', pm2Args, options, callback);
}

function runRemoteSecondaryShell(remoteCmd, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    const sshUser = process.env.SECONDARY_USER || os.userInfo().username;
    const remoteEnv = 'export PATH=$PATH:$HOME/.npm-global/bin:/usr/local/bin:/usr/bin; [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true;';
    const sshArgs = [
        '-p', '22',
        '-o', 'ConnectTimeout=4',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        `${sshUser}@${SECONDARY_HOST}`,
        `${remoteEnv} ${remoteCmd}`
    ];
    return execFile('ssh', sshArgs, { timeout: 15000, ...options }, callback);
}

function runPm2TargetAction(procName, action, callback) {
    if (SECONDARY_PM2_PROCS.has(procName)) {
        return runRemoteSecondaryShell(`pm2 ${action} ${procName}`, {}, callback);
    }
    return runPm2LocalArgs([action, procName], {}, callback);
}

// 2. PM2 개별 프로세스 제어
router.post('/pm2/action', (req, res) => {
    const { action, processName } = req.body;
    const allowedActions = ['start', 'stop', 'restart'];

    if (!isAllowedPm2Process(processName)) {
        return res.status(400).json({ success: false, message: '올바르지 않거나 허용되지 않은 프로세스 이름입니다.' });
    }
    if (!action || !allowedActions.includes(action)) {
        return res.status(400).json({ success: false, message: '허용되지 않은 제어 명령입니다 (start, stop, restart만 가능).' });
    }

    const actionLabels = {
        'start': '시작',
        'stop': '중지',
        'restart': '재기동'
    };
    const label = actionLabels[action] || action;

    runPm2TargetAction(processName, action, (err) => {
        if (err) {
            console.error(`[PM2 ${action}] ${processName} 실패:`, err.message);
            return res.status(500).json({ success: false, message: `[${processName}] ${label} 처리 중 오류가 발생했습니다.` });
        }
        res.json({ success: true, message: `[${processName}] 프로세스가 정상적으로 ${label}되었습니다.` });
    });
});

// PM2 재기동 호환 API
router.post('/pm2/restart', (req, res) => {
    const { processName } = req.body;
    if (!isAllowedPm2Process(processName)) {
        return res.status(400).json({ success: false, message: '올바르지 않거나 허용되지 않은 프로세스 이름입니다.' });
    }

    runPm2TargetAction(processName, 'restart', (err) => {
        if (err) {
            console.error(`[PM2 restart] ${processName} 실패:`, err.message);
            return res.status(500).json({ success: false, message: `[${processName}] 재기동 처리 중 오류가 발생했습니다.` });
        }
        res.json({ success: true, message: `[${processName}] 프로세스가 정상적으로 재기동되었습니다.` });
    });
});

const kstLogFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
});

function formatDateKst(date = new Date()) {
    return kstLogFormatter.format(date);
}

function normalizeUtcTimestampsToKst(line) {
    if (!line) return line;
    // cloudflared 등 외부 데몬의 RFC3339/ISO-8601 UTC 타임스탬프(예: 2026-11-10T05:05:54Z)를 대한민국 표준시(KST)로 변환
    return line.replace(/\b(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})\b/g, (full) => {
        const parsed = new Date(full);
        if (Number.isNaN(parsed.getTime())) return full;
        return `[${formatDateKst(parsed)}]`;
    });
}

function stripAnsi(str) {
    if (!str) return '';
    return str.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');
}

function cleanPm2Logs(raw, procName) {
    const clean = stripAnsi(raw).trim();
    const lines = clean.split('\n');
    const contentLines = lines.filter(line => {
        const t = line.trim();
        if (!t) return false;
        if (t.startsWith('[TAILING]')) return false;
        if (t.includes('/.pm2/logs/') && t.endsWith('lines:')) return false;
        if (t.includes('connect.session() MemoryStore is not')) return false;
        if (t.includes('designed for a production environment, as it will leak')) return false;
        if (t.includes('memory, and will not scale past a single process.')) return false;
        if (t.startsWith('◇ injected env')) return false;
        return true;
    }).map(normalizeUtcTimestampsToKst);

    if (contentLines.length === 0) {
        if (procName === 'cloudflared') {
            return 'ℹ️ [cloudflared] 최근 기록된 출력·오류 로그가 없습니다. (실제 터널 프로세스 가동 여부는 상단 PM2 상태 카드를 확인하세요.)';
        }
        return `ℹ️ [${procName || 'PM2 전체 서비스'}] 최근 기록된 출력·오류 로그가 없습니다. (프로세스 가동 상태는 상단 PM2 목록에서 확인하세요.)`;
    }
    return contentLines.join('\n');
}

// 2-1. PM2 실시간 서버 콘솔 로그 조회 API
router.get('/pm2/logs', (req, res) => {
    const proc = req.query.process;
    const lines = Math.min(Math.max(parseInt(req.query.lines, 10) || 50, 10), 200);

    const target = (proc && (isAllowedPm2Process(proc) || SECONDARY_LOG_TARGETS.has(proc))) ? proc : '';
    const onLogsResult = (err, stdout, stderr) => {
        if (err && !stdout && !stderr) {
            if (target && SECONDARY_LOG_TARGETS.has(target)) {
                return res.json({
                    success: true,
                    logs: `⚠️ 보조 서버(${SECONDARY_HOST})가 현재 대기 상태이거나 SSH 연결이 지연되어 [${target}] 실시간 로그를 불러오지 못했습니다.\n(보조 서버 전원 및 네트워크 연결 상태를 확인해 주세요.)`
                });
            }
            return res.json({ success: false, logs: '로그를 불러오는 중 오류가 발생했거나 PM2가 준비되지 않았습니다.' });
        }
        const outText = (stdout || '').trim();
        const errText = (stderr || '').trim();
        let combined = '';
        if (outText) combined += outText;
        if (errText) {
            if (combined) combined += '\n\n--- [ 에러 로그 (STDERR) ] ---\n';
            combined += errText;
        }
        res.json({
            success: true,
            logs: target === 'secondary-system'
                ? (stripAnsi(combined).trim() || '보조 서버 시스템 정보를 불러오지 못했습니다.')
                : cleanPm2Logs(combined, target)
        });
    };

    if (target === 'secondary-all') {
        const remoteCmd = `echo "=== [보조 서버 PM2 상태] ===" && pm2 list --no-color 2>/dev/null || true; echo ""; echo "=== [family-wiki 최근 로그] ===" && (pm2 logs family-wiki --lines ${Math.min(lines, 60)} --raw --nostream 2>&1 || tail -n ${Math.min(lines, 60)} $(ls -t ~/.pm2/logs/family-wiki-*.log 2>/dev/null | head -n 2) 2>/dev/null || echo "로그 없음"); echo ""; echo "=== [ssd-https-agent 최근 로그] ===" && (pm2 logs ssd-https-agent --lines ${Math.min(lines, 60)} --raw --nostream 2>&1 || tail -n ${Math.min(lines, 60)} $(ls -t ~/.pm2/logs/ssd-https-agent-*.log 2>/dev/null | head -n 2) 2>/dev/null || echo "로그 없음")`;
        runRemoteSecondaryShell(remoteCmd, { timeout: 15000 }, onLogsResult);
    } else if (target === 'secondary-system') {
        const remoteCmd = [
            'echo "=== [업타임 & 부하] ===" && uptime',
            'echo "" && echo "=== [메모리 & 디스크] ===" && free -h && echo "" && df -h / /media/external_ssd 2>/dev/null',
            'echo "" && echo "=== [네트워크 인터페이스 (enp4s0)] ===" && ip -s link show enp4s0 2>/dev/null || ip -br a',
            'echo "" && echo "=== [상호 감시 워치독 상태] ===" && (cat ~/scripts/.watchdog_state.json 2>/dev/null && echo "" || echo "워치독 상태 파일 없음")',
            'echo "" && echo "=== [최근 PM2 프로세스] ===" && (pm2 list --no-color 2>/dev/null || echo "PM2 조회 불가")'
        ].join(' ; ');
        runRemoteSecondaryShell(remoteCmd, { timeout: 15000 }, onLogsResult);
    } else if (target && SECONDARY_PM2_PROCS.has(target)) {
        const remoteCmd = `pm2 logs ${target} --lines ${lines} --raw --nostream 2>&1 || tail -n ${lines} $(ls -t ~/.pm2/logs/${target}-*.log 2>/dev/null | head -n 2) 2>/dev/null`;
        runRemoteSecondaryShell(remoteCmd, { timeout: 15000 }, onLogsResult);
    } else if (target) {
        runPm2LocalArgs(['logs', target, '--lines', String(lines), '--raw', '--nostream'], { timeout: 15000 }, onLogsResult);
    } else {
        runPm2LocalArgs(['logs', '--lines', String(lines), '--raw', '--nostream'], { timeout: 15000 }, onLogsResult);
    }
});

// 2-1-1. PM2 로그 비우기 (flush) API
router.post('/pm2/flush', (req, res) => {
    const { processName } = req.body;
    const target = (processName && (isAllowedPm2Process(processName) || SECONDARY_LOG_TARGETS.has(processName))) ? processName : '';
    if (processName && !target) {
        return res.status(400).json({ success: false, message: '올바르지 않거나 허용되지 않은 프로세스 이름입니다.' });
    }
    if (target === 'secondary-system') {
        return res.status(400).json({ success: false, message: '시스템 상태 진단 뷰는 로그 비우기 대상이 아닙니다.' });
    }
    const onFlushDone = (err) => {
        if (err) {
            console.error(`[PM2 flush] ${target || 'all'} 실패:`, err.message);
            return res.status(500).json({ success: false, message: '로그 비우기 처리 중 오류가 발생했습니다.' });
        }
        res.json({ success: true, message: target ? `[${target}] 로그를 깨끗이 비웠습니다.` : '전체 PM2 로그를 깨끗이 비웠습니다.' });
    };
    if (target === 'secondary-all') {
        runRemoteSecondaryShell('pm2 flush', {}, onFlushDone);
    } else if (target && SECONDARY_PM2_PROCS.has(target)) {
        runRemoteSecondaryShell(`pm2 flush ${target}`, {}, onFlushDone);
    } else if (target) {
        runPm2LocalArgs(['flush', target], {}, onFlushDone);
    } else {
        runPm2LocalArgs(['flush'], {}, onFlushDone);
    }
});

// 2-1-2. 서버 오류 텔레그램 연동 테스트 발송 API
router.post('/system/test-telegram', async (req, res) => {
    try {
        const nowKst = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
        const testMsg = `🔔 *[JG Server 텔레그램 경보 연동 테스트]*\n\n• *상태*: IPv4 통신 정상 및 메시지 수신 확인 완료 ✅\n• *발송 시각*: ${nowKst}\n• *발송 모듈*: JG Portal Monitor Daemon\n\n이 메시지가 도착했다면 PM2 프로세스 다운(장애 발생) 및 디스크 용량 경보(90% 초과) 시 관리자 텔레그램으로 즉시 알림이 발송됩니다.`;
        const result = await sendServerTelegram(testMsg);
        if (result.success) {
            res.json({ success: true, message: '서버 알림 텔레그램 봇으로 테스트 메시지가 성공적으로 발송되었습니다.' });
        } else {
            res.status(500).json({ success: false, message: '텔레그램 발송 실패: ' + (result.error || '알 수 없는 오류') });
        }
    } catch (err) {
        console.error('[admin/system] 텔레그램 테스트 발송 예외:', err.message);
        res.status(500).json({ success: false, message: '발송 요청 중 오류가 발생했습니다.' });
    }
});

// 2-2. 보안 로그인 시도 이력 조회 API
router.get('/logs/login', (req, res) => {
    const query = 'SELECT l.id, l.username, u.nickname, u.admin_memo, u.role, l.ip, l.status, l.attempted_at FROM login_logs l LEFT JOIN users u ON l.username = u.username ORDER BY l.attempted_at DESC LIMIT 100';
    db.all(query, [], (err, rows) => {
        if (err) {
            console.error('[admin/system] 로그인 기록 조회 실패:', err.message);
            return res.status(500).json({ success: false, message: '로그인 기록 조회에 실패했습니다.' });
        }
        res.json({ success: true, logs: rows || [] });
    });
});

// 2-3. 뉴스 수집 및 발송 이력 조회 API
router.get('/logs/news', (req, res) => {
    newsDb.all('SELECT id, run_at, status, weather_info, total_collected, saved_count, telegram_sent, details FROM collection_logs ORDER BY id DESC LIMIT 50', [], (err, rows) => {
        if (err) {
            console.error('[admin/system] 뉴스 수집 기록 조회 실패:', err.message);
            return res.status(500).json({ success: false, message: '뉴스 수집 기록 조회에 실패했습니다.' });
        }
        res.json({ success: true, logs: rows || [] });
    });
});

// 3. 전체 DB 일괄 압축 백업 다운로드 (모듈 레지스트리 기반 100% 동적 수집)
router.get('/backup/all', (req, res) => {
    const timestamp = formatDateKst().replace(/[-:\s]/g, '');
    const tmpDir = path.resolve(__dirname, '../../data/.tmp-backups');
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(tmpDir, 0o700); } catch (_) {}
    const tmpZip = path.join(tmpDir, `jg_all_databases_${timestamp}_${require('crypto').randomBytes(8).toString('hex')}.zip`);
    const dbFiles = [];
    const seen = new Set();

    try {
        const mods = getAllModules(true);
        mods.forEach(m => {
            if (m.dbPath) {
                const fullP = resolveDbPath(m.dbPath);
                if (fullP && fs.existsSync(fullP) && !seen.has(fullP)) {
                    seen.add(fullP);
                    dbFiles.push({ path: fullP, arc: `${m.id}_${path.basename(fullP)}` });
                }
            }
        });
    } catch (e) {
        console.error('[백업] 모듈 DB 수집 실패:', e.message);
    }

    const pyScript = [
        'import zipfile, os, json',
        'os.umask(0o077)',
        'zpath = os.environ["BACKUP_ZIP_PATH"]',
        'files = json.loads(os.environ["BACKUP_FILES_JSON"])',
        'with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:',
        '    for item in files:',
        '        p = item.get("path")',
        '        arc = item.get("arc")',
        '        if p and os.path.exists(p):',
        '            zf.write(p, arc)'
    ].join('\n');

    execFile('python3', ['-c', pyScript], {
        env: { ...process.env, BACKUP_ZIP_PATH: tmpZip, BACKUP_FILES_JSON: JSON.stringify(dbFiles) }
    }, (err) => {
        if (err || !fs.existsSync(tmpZip)) {
            try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch (e) {}
            console.error('[일괄 백업 압축 오류]', err);
            return res.status(500).json({ success: false, message: '전체 DB 압축 생성 실패' });
        }
        res.download(tmpZip, `jg_all_databases_${timestamp}.zip`, () => {
            try { fs.unlinkSync(tmpZip); } catch (e) {}
        });
    });
});

// 4. 개별 데이터베이스 백업 다운로드 (모듈 레지스트리 기반 100% 동적 처리)
router.get('/backup/:type', (req, res) => {
    const type = req.params.type;
    const now = formatDateKst().slice(0, 10);
    if (type === 'all') {
        return res.redirect('/api/admin/backup/all');
    }

    try {
        const mods = getAllModules(true);
        // 구 별칭 호환 (health -> blood, briefing -> news)
        const targetId = (type === 'health') ? 'blood' : (type === 'briefing' ? 'news' : type);
        const mod = mods.find(m => m.id === targetId || m.id === type);
        if (mod && mod.dbPath) {
            const fullP = resolveDbPath(mod.dbPath);
            if (fullP && fs.existsSync(fullP)) {
                return res.download(fullP, `${mod.id}_${path.basename(fullP, '.db')}_backup_${now}.db`);
            }
        }
    } catch (e) {
        console.error('[백업] 개별 DB 조회 실패:', e.message);
    }

    res.status(404).send('해당 DB 백업 파일을 찾을 수 없습니다.');
});

module.exports = router;
