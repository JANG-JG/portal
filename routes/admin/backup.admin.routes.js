const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { SECONDARY_HOST } = require('../../config/constants');
const { getSecondaryServerStatus } = require('../../services/systemMonitor.service');
const {
    getScriptFilePath,
    getExistingBackupDir,
    getBackupStatusSnapshot
} = require('../../services/backupStatus.service');

// 백업 중복 실행 방지 잠금 플래그
let isBackupRunning = false;
let backupProcessStartTime = null;

/**
 * 💾 [통합 백업 센터 관리자 API]
 * 1. 백업 상태 및 최근 백업 아카이브 목록 조회
 * GET /api/admin/backup/status
 */
router.get('/status', async (req, res) => {
    try {
        const snapshot = getBackupStatusSnapshot();
        const statusData = snapshot.status;

        // 보조 스토리지(HP 노트북) 온라인 상태
        let secondaryStatus = { online: false, host: SECONDARY_HOST };
        try {
            secondaryStatus = await getSecondaryServerStatus();
        } catch (e) {}

        res.json({
            success: true,
            is_running: isBackupRunning,
            running_since: backupProcessStartTime,
            status: statusData,
            secondary_server: {
                host: statusData?.secondary_host || SECONDARY_HOST,
                port: statusData?.secondary_port || Number(process.env.SECONDARY_PORT || 22),
                online: !!secondaryStatus.online,
                external_ssd: secondaryStatus.externalSsd || null
            },
            archives: snapshot.archives.slice(0, 10),
            total_archives: snapshot.total_archives
        });
    } catch (err) {
        console.error('백업 상태 조회 실패:', err);
        res.status(500).json({ success: false, message: '백업 상태 조회 실패' });
    }
});

/**
 * 2. 전체 백업 즉시 실행 트리거
 * POST /api/admin/backup/run
 */
router.post('/run', (req, res) => {
    if (isBackupRunning) {
        return res.status(409).json({
            success: false,
            message: '이미 백업 작업이 실행 중입니다. 잠시 후 다시 확인해 주세요.',
            running_since: backupProcessStartTime
        });
    }

    const scriptPath = getScriptFilePath('backup-to-secondary.sh');
    if (!fs.existsSync(scriptPath)) {
        console.error('[backup.admin] 백업 스크립트를 찾을 수 없습니다:', scriptPath);
        return res.status(500).json({
            success: false,
            message: '백업 스크립트를 찾을 수 없습니다.'
        });
    }

    isBackupRunning = true;
    backupProcessStartTime = new Date();

    const child = spawn('bash', [scriptPath], {
        detached: true,
        stdio: 'ignore'
    });

    child.on('exit', (code) => {
        isBackupRunning = false;
        backupProcessStartTime = null;
        console.log(`[BACKUP] 백업 작업 종료 (코드: ${code})`);
    });

    child.on('error', (err) => {
        isBackupRunning = false;
        backupProcessStartTime = null;
        console.error('[BACKUP] 백업 프로세스 실행 오류:', err);
    });

    child.unref();

    res.json({
        success: true,
        message: '🚀 전체 데이터베이스 및 로그 백업 작업이 백그라운드에서 시작되었습니다.',
        started_at: backupProcessStartTime
    });
});

/**
 * 3. 최근 백업 실행 로그 조회
 * GET /api/admin/backup/logs
 */
router.get('/logs', (req, res) => {
    const logFilePath = getScriptFilePath('backup.log');
    if (!fs.existsSync(logFilePath)) {
        return res.json({
            success: true,
            logs: '아직 기록된 백업 로그가 없습니다.'
        });
    }

    try {
        const content = fs.readFileSync(logFilePath, 'utf8');
        const lines = content.split('\n');
        const recentLines = lines.slice(-100).join('\n');
        res.json({
            success: true,
            logs: recentLines
        });
    } catch (e) {
        res.status(500).json({ success: false, message: '로그 파일 읽기 실패' });
    }
});

/**
 * 4. 백업 아카이브 직접 다운로드
 * GET /api/admin/backup/download/:filename
 */
router.get('/download/:filename', (req, res) => {
    const filename = path.basename(req.params.filename);
    const backupDir = getExistingBackupDir();
    const targetFile = path.join(backupDir, filename);

    if (!fs.existsSync(targetFile)) {
        return res.status(404).json({ success: false, message: '요청한 백업 파일을 찾을 수 없습니다.' });
    }

    res.download(targetFile, filename, (err) => {
        if (err && !res.headersSent) {
            res.status(500).json({ success: false, message: '파일 다운로드 처리 실패' });
        }
    });
});

module.exports = router;
