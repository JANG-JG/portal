/**
 * 관리자 텔레그램 테스트·로그 조회·DB 백업 다운로드 서브 라우터 (systemBackup.admin.routes.js)
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { resolveDbPath } = require('../../services/adminDbInspector.service');
const { getAllModules } = require('../../services/moduleRegistry.service');
const { db, newsDb } = require('../../services/db');
const { sendServerTelegram } = require('../../services/unifiedNotificationScheduler');

function createSystemBackupRouter({ formatDateKst }) {
    const router = express.Router();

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

    return router;
}

module.exports = createSystemBackupRouter;
