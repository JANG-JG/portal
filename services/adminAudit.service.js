const { portalDb } = require('./db');

const SENSITIVE_KEY_RE = /(pass|pwd|pin|secret|token|key|auth|cookie|credential|private|session)/i;
const MAX_AUDIT_ROWS = 1000;
let writeCounter = 0;

function initAdminAuditSchema() {
    portalDb.serialize(() => {
        portalDb.run(`CREATE TABLE IF NOT EXISTS admin_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            admin_user TEXT NOT NULL,
            method TEXT NOT NULL,
            path TEXT NOT NULL,
            action_label TEXT NOT NULL,
            status_code INTEGER DEFAULT 200,
            ip TEXT DEFAULT '',
            detail TEXT DEFAULT '',
            created_at DATETIME DEFAULT (datetime('now', 'localtime'))
        )`);
        portalDb.run(`CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC)`);
    });
}

initAdminAuditSchema();

function resolveActionLabel(method, reqPath) {
    const p = String(reqPath || '').split('?')[0];
    if (p.includes('/change-password')) return '마스터 비밀번호 변경';
    if (p.startsWith('/family')) return method === 'DELETE' ? '가족 계정 삭제' : '가족 계정·권한 변경';
    if (p.startsWith('/notice')) return '가족 한 줄 공지 배너 변경';
    if (p.startsWith('/schedulers')) return '백그라운드 스케줄러 제어';
    if (p.startsWith('/backup/verify')) return '백업 복구 리허설 검증';
    if (p.startsWith('/backup/restore')) return '백업 DB 실운영 복구';
    if (p.startsWith('/backup')) return '통합 백업 실행·설정';
    if (p.startsWith('/db')) return '데이터베이스 관리·쿼리 실행';
    if (p.startsWith('/blood')) return '건강 관리 설정·데이터 변경';
    if (p.startsWith('/asset')) return '자산·금융 관리 변경';
    if (p.startsWith('/news')) return '뉴스·날씨 수집 및 설정 제어';
    if (p.startsWith('/album')) return '가족 사진첩 관리 작업';
    if (p.startsWith('/wiki')) return '가족 위키 관리 작업';
    if (p.startsWith('/study')) return '아이 학습실 설정·관리';
    if (p.startsWith('/ai/ops/warmup')) return 'HP17 Ollama 모델 워밍업';
    if (p.startsWith('/ai/ops/unload')) return 'HP17 Ollama 모델 메모리 해제';
    if (p.startsWith('/ai/ops/fallback')) return 'HP17 Ollama 즉시 폴백 모드 전환';
    if (p.startsWith('/ai/ops')) return '로컬 AI 자동화 설정 변경';
    if (p.startsWith('/ai')) return 'AI 비서 운영 설정 변경';
    if (p.startsWith('/search') || p.includes('webbot')) return '통합 검색·웹봇 설정 변경';
    if (p.startsWith('/push')) return '알림·웹 푸시 제어';
    if (p.includes('server-alert')) return '서버 장애 알림 설정 변경';
    if (p.includes('module') || p.includes('widget') || p.includes('dashboard')) return '서비스·위젯 배치 변경';
    if (p.includes('pm2') || p.includes('restart') || p.includes('reload')) return '서버 프로세스 제어';
    return `관리자 작업 (${method})`;
}

function summarizeSafePayload(body) {
    if (!body || typeof body !== 'object') return '';
    const keys = Object.keys(body).slice(0, 8);
    if (keys.length === 0) return '';
    const parts = [];
    for (const k of keys) {
        if (SENSITIVE_KEY_RE.test(k)) {
            parts.push(`${k}=[보안마스킹]`);
            continue;
        }
        const v = body[k];
        if (v === null || v === undefined) continue;
        if (typeof v === 'boolean' || typeof v === 'number') {
            parts.push(`${k}=${v}`);
        } else if (typeof v === 'string') {
            const trimmed = v.replace(/\s+/g, ' ').trim();
            parts.push(`${k}=${trimmed.length > 36 ? trimmed.slice(0, 36) + '…' : trimmed}`);
        } else if (Array.isArray(v)) {
            parts.push(`${k}=[${v.length}건]`);
        } else {
            parts.push(`${k}={…}`);
        }
    }
    const joined = parts.join(', ');
    return joined.length > 180 ? joined.slice(0, 180) + '…' : joined;
}

function getClientIp(req) {
    const fwd = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '';
    if (fwd) return String(fwd).split(',')[0].trim().slice(0, 64);
    return String(req.ip || (req.socket && req.socket.remoteAddress) || '').slice(0, 64);
}

function pruneOldAuditLogs() {
    portalDb.run(
        `DELETE FROM admin_audit_logs WHERE id NOT IN (
            SELECT id FROM admin_audit_logs ORDER BY id DESC LIMIT ?
        )`,
        [MAX_AUDIT_ROWS],
        () => {}
    );
}

function adminAuditMiddleware(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        return next();
    }

    const reqPath = String(req.path || req.originalUrl || '').split('?')[0].slice(0, 160);
    const adminUser = (req.user && req.user.username) ? String(req.user.username) : 'admin';
    const actionLabel = resolveActionLabel(method, reqPath);
    const ip = getClientIp(req);
    const detail = summarizeSafePayload(req.body);

    res.on('finish', () => {
        const statusCode = Number(res.statusCode || 200);
        portalDb.run(
            `INSERT INTO admin_audit_logs (admin_user, method, path, action_label, status_code, ip, detail)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [adminUser, method, reqPath, actionLabel, statusCode, ip, detail],
            (err) => {
                if (err) {
                    console.warn('⚠️ [AdminAudit] 기록 실패:', err.message);
                    return;
                }
                writeCounter += 1;
                if (writeCounter % 50 === 0) pruneOldAuditLogs();
            }
        );
    });

    next();
}

function dbGet(sql, params = []) {
    return new Promise((resolve) => {
        portalDb.get(sql, params, (err, row) => resolve(err ? null : row));
    });
}

function dbAll(sql, params = []) {
    return new Promise((resolve) => {
        portalDb.all(sql, params, (err, rows) => resolve(err || !Array.isArray(rows) ? [] : rows));
    });
}

async function getAdminAuditLogs({ limit = 50, statusFilter = 'all', keyword = '' } = {}) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 10), 200);
    const where = [];
    const params = [];

    if (statusFilter === 'ok') {
        where.push('status_code < 400');
    } else if (statusFilter === 'fail') {
        where.push('status_code >= 400');
    }

    const trimmedKw = String(keyword || '').trim();
    if (trimmedKw) {
        where.push('(action_label LIKE ? OR path LIKE ? OR admin_user LIKE ? OR detail LIKE ?)');
        const like = `%${trimmedKw}%`;
        params.push(like, like, like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [logs, summaryRow] = await Promise.all([
        dbAll(
            `SELECT id, admin_user, method, path, action_label, status_code, ip, detail, created_at
             FROM admin_audit_logs ${whereSql}
             ORDER BY id DESC LIMIT ?`,
            [...params, safeLimit]
        ),
        dbGet(`
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN date(created_at) = date('now', 'localtime') THEN 1 ELSE 0 END) AS todayCount,
                SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS failCount
            FROM admin_audit_logs
        `)
    ]);

    return {
        logs,
        summary: {
            total: Number(summaryRow?.total || 0),
            todayCount: Number(summaryRow?.todayCount || 0),
            failCount: Number(summaryRow?.failCount || 0)
        }
    };
}

module.exports = {
    adminAuditMiddleware,
    getAdminAuditLogs,
    pruneOldAuditLogs
};
