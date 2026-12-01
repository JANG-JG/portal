/**
 * 통합 관제 홈 (한눈 요약 & 이상징후 브리핑) API
 * 마운트 경로: /api/admin/overview-briefing
 */
const express = require('express');
const router = express.Router();
const os = require('os');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');
const { db, portalDb, newsDb, albumDb } = require('../../services/db');
const { getActiveNotice } = require('../../services/noticeConfig.service');

function dbGetSafe(conn, sql, params = []) {
    return new Promise((resolve) => {
        if (!conn || typeof conn.get !== 'function') return resolve(null);
        try {
            conn.get(sql, params, (err, row) => {
                if (err) return resolve(null);
                resolve(row || null);
            });
        } catch (e) {
            resolve(null);
        }
    });
}

function getPm2Summary() {
    return new Promise((resolve) => {
        execFile('pm2', ['jlist'], { timeout: 4000, maxBuffer: 1024 * 1024 * 2 }, (err, stdout) => {
            if (err || !stdout) {
                return resolve({ available: false, total: 0, online: 0, offlineNames: [], tunnelOnline: false });
            }
            try {
                const list = JSON.parse(stdout);
                if (!Array.isArray(list)) {
                    return resolve({ available: false, total: 0, online: 0, offlineNames: [], tunnelOnline: false });
                }
                const offlineNames = [];
                let online = 0;
                let tunnelOnline = false;
                for (const p of list) {
                    const name = p && p.name ? String(p.name) : 'unknown';
                    const status = p && p.pm2_env ? p.pm2_env.status : 'unknown';
                    if (status === 'online') {
                        online += 1;
                        if (name.toLowerCase().includes('cloudflared')) tunnelOnline = true;
                    } else {
                        offlineNames.push(name);
                    }
                }
                resolve({ available: true, total: list.length, online, offlineNames, tunnelOnline });
            } catch (e) {
                resolve({ available: false, total: 0, online: 0, offlineNames: [], tunnelOnline: false });
            }
        });
    });
}

function getDiskUsagePercent() {
    return new Promise((resolve) => {
        execFile('df', ['-k', '/'], { timeout: 3000 }, (err, stdout) => {
            if (err || !stdout) return resolve(null);
            const lines = stdout.trim().split('\n');
            if (lines.length < 2) return resolve(null);
            const parts = lines[1].trim().split(/\s+/);
            const pctStr = parts[4] || '';
            const pct = parseInt(pctStr.replace('%', ''), 10);
            resolve(Number.isNaN(pct) ? null : pct);
        });
    });
}

function checkSecondaryReachable() {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            try { socket.destroy(); } catch (e) {}
            resolve(ok);
        };
        socket.setTimeout(1800);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error', () => done(false));
        try {
            socket.connect(5060, '192.168.50.75');
        } catch (e) {
            done(false);
        }
    });
}

function getLatestBackupInfo() {
    const candidates = [
        path.join(os.homedir(), 'backups'),
        path.join(__dirname, '..', '..', 'backups')
    ];
    let latestMs = 0;
    let latestName = '';
    for (const dir of candidates) {
        try {
            if (!fs.existsSync(dir)) continue;
            const entries = fs.readdirSync(dir);
            for (const name of entries) {
                if (!/\.(zip|tar\.gz|tgz|db|sqlite)$/i.test(name)) continue;
                const full = path.join(dir, name);
                const st = fs.statSync(full);
                if (st.isFile() && st.mtimeMs > latestMs) {
                    latestMs = st.mtimeMs;
                    latestName = name;
                }
            }
        } catch (e) {}
    }
    if (!latestMs) {
        return { found: false, ageHours: null, latestAt: null, fileName: null };
    }
    const ageHours = Math.round(((Date.now() - latestMs) / (1000 * 60 * 60)) * 10) / 10;
    const latestAt = new Date(latestMs).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
    return { found: true, ageHours, latestAt, fileName: latestName };
}

router.get('/overview-briefing', async (req, res) => {
    try {
        const todayKst = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
        const totalMem = os.totalmem() || 1;
        const usedMemPct = Math.round(((totalMem - os.freemem()) / totalMem) * 100);

        const [
            pm2Info,
            diskPct,
            secondaryOnline,
            usersRow,
            bloodTodayRow,
            bloodTotalRow,
            aiTodayRow,
            aiTotalRow,
            newsTodayRow,
            newsTotalRow,
            albumPostsRow,
            albumImagesRow,
            studyTodayRow,
            studyTotalRow,
            loginFailRow
        ] = await Promise.all([
            getPm2Summary(),
            getDiskUsagePercent(),
            checkSecondaryReachable(),
            dbGetSafe(db, 'SELECT COUNT(*) AS cnt FROM users'),
            dbGetSafe(db, 'SELECT COUNT(*) AS cnt FROM records WHERE systolic IS NOT NULL AND substr(measured_at, 1, 10) = ?', [todayKst]),
            dbGetSafe(db, 'SELECT COUNT(*) AS cnt, MAX(measured_at) AS latest FROM records WHERE systolic IS NOT NULL'),
            dbGetSafe(portalDb, 'SELECT COUNT(*) AS cnt FROM ai_audit_logs WHERE substr(created_at, 1, 10) = ?', [todayKst]),
            dbGetSafe(portalDb, 'SELECT COUNT(*) AS cnt, MAX(created_at) AS latest FROM ai_audit_logs'),
            dbGetSafe(newsDb, 'SELECT COUNT(*) AS cnt FROM news_articles WHERE date = ? OR substr(published_at, 1, 10) = ?', [todayKst, todayKst]),
            dbGetSafe(newsDb, 'SELECT COUNT(*) AS cnt FROM news_articles'),
            dbGetSafe(albumDb, 'SELECT COUNT(*) AS cnt FROM photos'),
            dbGetSafe(albumDb, 'SELECT COUNT(*) AS cnt FROM photo_images'),
            dbGetSafe(portalDb, 'SELECT COUNT(*) AS cnt FROM study_sheets WHERE substr(created_at, 1, 10) = ?', [todayKst]),
            dbGetSafe(portalDb, 'SELECT COUNT(*) AS cnt, MAX(created_at) AS latest FROM study_sheets'),
            dbGetSafe(db, "SELECT COUNT(*) AS cnt FROM login_logs WHERE status != 'SUCCESS' AND substr(attempted_at, 1, 10) = ?", [todayKst])
        ]);

        const backupInfo = getLatestBackupInfo();
        const activeNotice = getActiveNotice();

        const alerts = [];
        if (pm2Info.available && pm2Info.offlineNames.length > 0) {
            alerts.push({
                level: 'error',
                title: `PM2 중지 프로세스 감지 (${pm2Info.offlineNames.length}개)`,
                detail: pm2Info.offlineNames.join(', '),
                targetTab: 'tab-overview',
                targetSub: 'subpane-overview-processes'
            });
        }
        if (pm2Info.available && !pm2Info.tunnelOnline) {
            alerts.push({
                level: 'warn',
                title: '외부 터널(cloudflared) 프로세스 미감지',
                detail: '외부 접속(https://j-jg.cc) 연결 상태를 확인해 주세요.',
                targetTab: 'tab-overview',
                targetSub: 'subpane-overview-processes'
            });
        }
        if (!secondaryOnline) {
            alerts.push({
                level: 'warn',
                title: '보조 서버(HP 노트북 · 위키) 응답 없음',
                detail: '전원 절전 또는 LAN 연결 상태를 확인해 주세요. (192.168.50.75:5060)',
                targetTab: 'tab-overview',
                targetSub: 'subpane-overview-processes'
            });
        }
        if (typeof diskPct === 'number' && diskPct >= 85) {
            alerts.push({
                level: diskPct >= 90 ? 'error' : 'warn',
                title: `주 서버 저장 공간 사용률 주의 (${diskPct}%)`,
                detail: 'PM2 로그 정리 또는 오래된 백업 파일을 점검해 주세요.',
                targetTab: 'tab-backup',
                targetSub: 'subpane-backup-status'
            });
        }
        if (usedMemPct >= 88) {
            alerts.push({
                level: 'warn',
                title: `주 서버 메모리 사용률 높음 (${usedMemPct}%)`,
                detail: '프로세스별 메모리 점유율을 확인해 주세요.',
                targetTab: 'tab-overview',
                targetSub: 'subpane-overview-processes'
            });
        }
        if (backupInfo.found && backupInfo.ageHours > 36) {
            alerts.push({
                level: 'warn',
                title: `최근 DB 백업 경과 (${backupInfo.ageHours}시간 전)`,
                detail: '통합 백업 센터에서 최신 백업을 실행해 주세요.',
                targetTab: 'tab-backup',
                targetSub: 'subpane-backup-status'
            });
        }
        const failCount = loginFailRow ? (loginFailRow.cnt || 0) : 0;
        if (failCount >= 5) {
            alerts.push({
                level: 'warn',
                title: `오늘 로그인 실패 ${failCount}건 감지`,
                detail: '계정 & 보안 탭에서 접속 시도 IP와 내역을 확인해 주세요.',
                targetTab: 'tab-security',
                targetSub: 'subpane-security-logs'
            });
        }

        const albumPosts = albumPostsRow ? (albumPostsRow.cnt || 0) : 0;
        const albumImages = albumImagesRow ? (albumImagesRow.cnt || 0) : 0;

        res.json({
            success: true,
            checkedAt: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }),
            health: {
                primary: {
                    status: (diskPct >= 90 || usedMemPct >= 92 || pm2Info.offlineNames.length > 0) ? 'warn' : 'ok',
                    memPct: usedMemPct,
                    diskPct,
                    pm2Online: pm2Info.online,
                    pm2Total: pm2Info.total,
                    offlineNames: pm2Info.offlineNames
                },
                secondary: {
                    status: secondaryOnline ? 'ok' : 'warn',
                    online: secondaryOnline
                },
                tunnel: {
                    status: (!pm2Info.available || pm2Info.tunnelOnline) ? 'ok' : 'warn',
                    online: pm2Info.tunnelOnline
                },
                backup: {
                    status: !backupInfo.found ? 'warn' : (backupInfo.ageHours <= 36 ? 'ok' : 'warn'),
                    ...backupInfo
                }
            },
            kpis: {
                usersCount: usersRow ? (usersRow.cnt || 0) : 0,
                bloodTodayCount: bloodTodayRow ? (bloodTodayRow.cnt || 0) : 0,
                bloodTotalCount: bloodTotalRow ? (bloodTotalRow.cnt || 0) : 0,
                bloodLatestAt: bloodTotalRow && bloodTotalRow.latest ? String(bloodTotalRow.latest).slice(5, 10) : null,
                aiTodayCount: aiTodayRow ? (aiTodayRow.cnt || 0) : 0,
                aiTotalCount: aiTotalRow ? (aiTotalRow.cnt || 0) : 0,
                aiLatestAt: aiTotalRow && aiTotalRow.latest ? String(aiTotalRow.latest).slice(5, 10) : null,
                newsTodayCount: newsTodayRow ? (newsTodayRow.cnt || 0) : 0,
                newsTotalCount: newsTotalRow ? (newsTotalRow.cnt || 0) : 0,
                albumTotalCount: albumImages > 0 ? albumImages : albumPosts,
                albumPostsCount: albumPosts,
                studyTodayCount: studyTodayRow ? (studyTodayRow.cnt || 0) : 0,
                studyTotalCount: studyTotalRow ? (studyTotalRow.cnt || 0) : 0,
                studyLatestAt: studyTotalRow && studyTotalRow.latest ? String(studyTotalRow.latest).slice(5, 10) : null,
                loginFailToday: failCount
            },
            activeNotice,
            alerts
        });
    } catch (e) {
        console.error('[OverviewBriefing] 조회 오류:', e.message);
        res.status(500).json({ success: false, message: '통합 관제 브리핑 조회에 실패했습니다.' });
    }
});

module.exports = router;
