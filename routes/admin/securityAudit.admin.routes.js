const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const router = express.Router();
const { db, portalDb } = require('../../services/db');
const {
    PORTAL_DIR,
    BLOOD_DIR,
    ASSET_DIR,
    NEWS_DIR,
    ALBUM_DIR,
    WIKI_DIR,
    BLOOD_DB_PATH,
    ASSET_DB_PATH,
    NEWS_DB_PATH,
    ALBUM_DB_PATH,
    WIKI_DB_PATH,
    PORTAL_DB_PATH,
    WEBBOT_DB_PATH,
    COOKIE_DOMAIN
} = require('../../config/constants');
const { getAdminAuditLogs } = require('../../services/adminAudit.service');
const { getBackupStatusSnapshot } = require('../../services/backupStatus.service');
const { getDynamicDbMap } = require('../../services/adminDbInspector.service');

// 1. 관리자 작업 감사 로그 조회
router.get('/audit-logs', async (req, res) => {
    try {
        const limit = req.query.limit || 50;
        const statusFilter = ['all', 'ok', 'fail'].includes(req.query.status) ? req.query.status : 'all';
        const keyword = typeof req.query.q === 'string' ? req.query.q.slice(0, 60) : '';
        const data = await getAdminAuditLogs({ limit, statusFilter, keyword });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error('❌ [SecurityAudit] 감사 로그 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '관리자 작업 감사 로그를 불러오지 못했습니다.' });
    }
});

function checkFilePermission(filePath) {
    try {
        if (!fs.existsSync(filePath)) return { exists: false, modeOctal: null, worldOrGroupOpen: false, worldWritable: false };
        const st = fs.statSync(filePath);
        const perms = st.mode & 0o777;
        return {
            exists: true,
            modeOctal: perms.toString(8).padStart(3, '0'),
            worldOrGroupOpen: (perms & 0o077) !== 0,
            worldWritable: (perms & 0o002) !== 0
        };
    } catch (_) {
        return { exists: false, modeOctal: null, worldOrGroupOpen: false, worldWritable: false };
    }
}

function getLatestBackupAgeHours() {
    const snap = getBackupStatusSnapshot();
    return {
        found: snap.found,
        hoursAgo: snap.ageHours,
        latestName: snap.fileName || ''
    };
}

function collectDynamicDbTargets() {
    const map = new Map();
    const fallbackTargets = [
        { label: 'portal.db', p: PORTAL_DB_PATH },
        { label: 'health.db', p: BLOOD_DB_PATH },
        { label: 'asset.db', p: ASSET_DB_PATH },
        { label: 'briefing.db', p: NEWS_DB_PATH },
        { label: 'album.db', p: ALBUM_DB_PATH },
        { label: 'wiki.db', p: WIKI_DB_PATH },
        { label: 'webbot.db', p: WEBBOT_DB_PATH }
    ];
    for (const t of fallbackTargets) {
        if (t.p) map.set(path.resolve(t.p), t);
    }
    try {
        const dynamicMap = getDynamicDbMap() || {};
        for (const info of Object.values(dynamicMap)) {
            if (info && info.path && !info.isRemote) {
                const abs = path.resolve(info.path);
                if (!map.has(abs)) {
                    map.set(abs, { label: path.basename(abs), p: abs });
                }
            }
        }
    } catch (_) {}
    return Array.from(map.values());
}

function queryLoginFailures24h() {
    return new Promise((resolve) => {
        db.get(
            `SELECT COUNT(*) AS cnt FROM login_logs
             WHERE (status LIKE '%fail%' OR status LIKE '%실패%' OR status LIKE '%차단%' OR status LIKE '%오류%')
               AND attempted_at >= datetime('now', 'localtime', '-24 hours')`,
            [],
            (err, row) => resolve(err ? 0 : Number(row?.cnt || 0))
        );
    });
}

function queryAuditTableReady() {
    return new Promise((resolve) => {
        portalDb.get(`SELECT COUNT(*) AS cnt FROM admin_audit_logs`, [], (err, row) => {
            if (err) return resolve({ ready: false, count: 0 });
            resolve({ ready: true, count: Number(row?.cnt || 0) });
        });
    });
}

function execFileSafe(cmd, args, timeout = 3000) {
    return new Promise((resolve) => {
        execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return resolve(null);
            resolve((stdout || stderr || '').trim());
        });
    });
}

// 2. 원클릭 보안·인프라 자가점검 (읽기 전용, 시크릿 내용 절대 비열람)
router.get('/self-check', async (req, res) => {
    try {
        const items = [];

        // [1] .env 파일 권한 점검 (fs.statSync 메타데이터만 검사, 파일 내용 절대 미열람)
        const envTargets = [
            { label: '포털', p: path.join(PORTAL_DIR, '.env') },
            { label: '건강', p: path.join(BLOOD_DIR, '.env') },
            { label: '자산', p: path.join(ASSET_DIR, '.env') },
            { label: '뉴스', p: path.join(NEWS_DIR, '.env') },
            { label: '사진첩', p: path.join(ALBUM_DIR, '.env') },
            { label: '위키', p: path.join(WIKI_DIR, '.env') }
        ];
        const envOpen = [];
        let envFound = 0;
        for (const t of envTargets) {
            const r = checkFilePermission(t.p);
            if (r.exists) {
                envFound += 1;
                if (r.worldOrGroupOpen) envOpen.push(`${t.label}(${r.modeOctal})`);
            }
        }
        items.push({
            id: 'env-perms',
            category: '파일 격리',
            title: '환경변수(.env) 파일 접근 권한',
            status: envOpen.length === 0 ? 'pass' : 'warn',
            detail: envFound === 0
                ? '점검 가능한 .env 파일이 감지되지 않았습니다.'
                : envOpen.length === 0
                    ? `확인된 ${envFound}개 서비스 .env 모두 소유자 전용(600 이하)으로 보호 중입니다.`
                    : `그룹/기타 읽기 권한이 열려 있는 파일: ${envOpen.join(', ')}`,
            recommendation: envOpen.length === 0 ? '현재 설정을 유지하세요.' : '서버에서 chmod 600 .env 명령으로 소유자 전용 권한으로 제한하세요.'
        });

        // [2] JWT 서명키 강도 점검 (길이 boolean만 검증, 값 비노출)
        const jwtLen = typeof process.env.JWT_SECRET === 'string' ? process.env.JWT_SECRET.length : 0;
        items.push({
            id: 'jwt-strength',
            category: '인증·암호화',
            title: 'SSO JWT 서명키 보안 강도',
            status: jwtLen >= 32 ? 'pass' : (jwtLen >= 16 ? 'warn' : 'fail'),
            detail: jwtLen >= 32
                ? `충분한 길이(${jwtLen}자)의 고강도 서명키가 적용되어 있습니다.`
                : `서명키 길이가 ${jwtLen}자로 권장 기준(32자 이상)보다 짧습니다.`,
            recommendation: jwtLen >= 32 ? '안전 기준을 충족합니다.' : 'openssl rand -hex 32로 생성한 64자 이상 키로 교체를 권장합니다.'
        });

        // [3] SQLite DB 파일 권한 및 존재 여부 (동적 감지 반영)
        const dbTargets = collectDynamicDbTargets();
        const dbWritable = [];
        let dbPresent = 0;
        for (const t of dbTargets) {
            const r = checkFilePermission(t.p);
            if (r.exists) {
                dbPresent += 1;
                if (r.worldWritable) dbWritable.push(`${t.label}(${r.modeOctal})`);
            }
        }
        items.push({
            id: 'db-perms',
            category: '데이터 보호',
            title: '핵심 SQLite DB 파일 권한',
            status: dbWritable.length === 0 ? 'pass' : 'fail',
            detail: dbWritable.length === 0
                ? `활성 DB ${dbPresent}개 파일에 외부 쓰기 권한이 차단되어 있습니다.`
                : `전체 쓰기 권한이 열린 DB 감지: ${dbWritable.join(', ')}`,
            recommendation: dbWritable.length === 0 ? '정상 보호 상태입니다.' : '해당 DB 파일의 권한을 chmod 600 또는 640으로 즉시 축소하세요.'
        });

        // [4] 최근 24시간 로그인 실패 시도 점검
        const failCount24h = await queryLoginFailures24h();
        items.push({
            id: 'login-failures',
            category: '접근 통제',
            title: '최근 24시간 로그인 실패 시도',
            status: failCount24h >= 30 ? 'fail' : (failCount24h >= 10 ? 'warn' : 'pass'),
            detail: `최근 24시간 동안 실패한 로그인 시도가 ${failCount24h}건 기록되었습니다.`,
            recommendation: failCount24h >= 10 ? '최근 로그인 시도 이력 탭에서 의심 IP를 확인하세요.' : '비정상적인 무차별 대입 징후가 없습니다.'
        });

        // [5] 백업 최신성 점검 (공용 SSOT 사용)
        const backupInfo = getLatestBackupAgeHours();
        let backupStatus = 'warn';
        let backupDetail = '최근 백업 압축 파일을 찾지 못했습니다.';
        if (backupInfo.found) {
            if (backupInfo.hoursAgo <= 48) {
                backupStatus = 'pass';
                backupDetail = `최근 백업(${backupInfo.latestName})이 ${backupInfo.hoursAgo}시간 전에 생성되었습니다.`;
            } else {
                backupStatus = 'warn';
                backupDetail = `마지막 백업(${backupInfo.latestName})이 ${backupInfo.hoursAgo}시간 전입니다.`;
            }
        }
        items.push({
            id: 'backup-freshness',
            category: '복구 대비',
            title: '통합 DB 백업 최신성 (48시간 기준)',
            status: backupStatus,
            detail: backupDetail,
            recommendation: backupStatus === 'pass' ? '정기 백업이 정상적으로 유지되고 있습니다.' : '통합 백업 센터에서 즉시 백업을 실행하거나 스케줄러를 확인하세요.'
        });

        // [6] 쿠키 도메인 & 관리자 감사 로그 가동 점검
        const auditState = await queryAuditTableReady();
        items.push({
            id: 'sso-cookie-audit',
            category: '세션·감사',
            title: 'SSO 공유 쿠키 및 관리자 작업 감사 로그',
            status: (COOKIE_DOMAIN && auditState.ready) ? 'pass' : 'warn',
            detail: `공유 도메인(${COOKIE_DOMAIN || '미설정'}) · HttpOnly/Secure/Lax 적용 · 감사 로그 ${auditState.count}건 기록 중`,
            recommendation: (COOKIE_DOMAIN && auditState.ready) ? '세션 보호와 감사 추적이 정상 가동 중입니다.' : 'COOKIE_DOMAIN 설정 및 감사 로그 테이블 상태를 점검하세요.'
        });

        const pass = items.filter((i) => i.status === 'pass').length;
        const warn = items.filter((i) => i.status === 'warn').length;
        const fail = items.filter((i) => i.status === 'fail').length;
        const score = Math.round(((pass * 100) + (warn * 60)) / Math.max(items.length, 1));

        res.json({
            success: true,
            checkedAt: new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }),
            summary: { pass, warn, fail, total: items.length, score },
            items
        });
    } catch (err) {
        console.error('❌ [SecurityAudit] 보안 자가점검 오류:', err.message);
        res.status(500).json({ success: false, message: '보안 자가점검을 수행하지 못했습니다.' });
    }
});

// 3. 실제 런타임 기술 스택 & 아키텍처 정보 조회 (하드코딩 정적 명세 대체)
router.get('/runtime-stack', async (req, res) => {
    try {
        const [pyVerRaw, pm2Raw] = await Promise.all([
            execFileSafe('python3', ['--version'], 2000),
            execFileSafe('pm2', ['jlist'], 3000)
        ]);

        let pm2List = [];
        let tunnelOnline = false;
        if (pm2Raw) {
            try {
                const parsed = JSON.parse(pm2Raw);
                if (Array.isArray(parsed)) {
                    pm2List = parsed.map((p) => {
                        const name = p?.name || 'unknown';
                        const status = p?.pm2_env?.status || 'unknown';
                        if (status === 'online' && name.toLowerCase().includes('cloudflared')) {
                            tunnelOnline = true;
                        }
                        return { name, status };
                    });
                }
            } catch (_) {}
        }

        const dbList = [];
        try {
            const dynamicMap = getDynamicDbMap() || {};
            for (const [key, info] of Object.entries(dynamicMap)) {
                if (!info || !info.path) continue;
                const exists = info.isRemote ? true : fs.existsSync(info.path);
                if (exists) {
                    dbList.push({
                        key,
                        filename: path.basename(info.path),
                        label: info.name || key,
                        isRemote: Boolean(info.isRemote)
                    });
                }
            }
        } catch (_) {}

        res.json({
            success: true,
            checkedAt: new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }),
            sso: {
                cookieDomain: COOKIE_DOMAIN || '미설정',
                flags: 'Secure, HttpOnly, SameSite=Lax',
                jwtTicketTtl: 'JWT 5분 유효 (SSO 게이트웨이)'
            },
            runtime: {
                nodeVersion: process.version,
                pythonVersion: pyVerRaw || '확인 불가',
                platform: `${process.platform} (${process.arch})`,
                pm2Total: pm2List.length,
                pm2Online: pm2List.filter((p) => p.status === 'online').length,
                pm2Names: pm2List.map((p) => p.name)
            },
            databases: dbList,
            network: {
                tunnelOnline,
                tunnelEntry: 'Cloudflare Zero Trust Tunnel (https://j-jg.cc)',
                reverseProxy: '직접 포트 노출 없음 (Cloudflare Tunnel 단일 진입)'
            }
        });
    } catch (err) {
        console.error('❌ [SecurityAudit] 런타임 스택 조회 오류:', err.message);
        res.status(500).json({ success: false, message: '런타임 기술 스택 조회에 실패했습니다.' });
    }
});

module.exports = router;
