/**
 * 통합 백업 상태 단일 진실 공급원(SSOT) 서비스
 * portal/services/backupStatus.service.js
 * - 통합 관제 홈, 통합 백업 센터, 보안 자가점검이 동일한 기준으로 최신 백업 상태를 조회합니다.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WORKSPACE_ROOT, PORTAL_DIR, SECONDARY_HOST } = require('../config/constants');

const HOME_DIR = os.homedir();

function getScriptFilePath(filename) {
    const candidates = [
        path.join(HOME_DIR, 'scripts', filename),
        path.join(WORKSPACE_ROOT, 'scripts', filename),
        path.resolve(__dirname, '../../scripts', filename)
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return candidates[0];
}

function getBackupDirCandidates() {
    const raw = [
        path.join(HOME_DIR, 'backups', 'local'),
        path.join(WORKSPACE_ROOT, 'backups', 'local'),
        path.join(WORKSPACE_ROOT, 'backup'),
        path.join(HOME_DIR, 'backups'),
        path.join(PORTAL_DIR, 'backups')
    ];
    return [...new Set(raw.map((d) => path.resolve(d)))];
}

function getExistingBackupDir() {
    const dirs = getBackupDirCandidates();
    for (const d of dirs) {
        if (fs.existsSync(d)) return d;
    }
    return dirs[0];
}

function formatKstDateTime(dateInput) {
    try {
        const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
        if (Number.isNaN(d.getTime())) return null;
        return d.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
    } catch (_) {
        return null;
    }
}

function parseArchiveFilenameDate(filename) {
    const m = String(filename || '').match(/jg_backup_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
    if (!m) return null;
    return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

function parseKstStringToMs(str) {
    if (!str || typeof str !== 'string') return NaN;
    const norm = str.trim().replace(' ', 'T');
    const withTz = /([+-]\d{2}:?\d{2}|Z)$/i.test(norm) ? norm : `${norm}+09:00`;
    return Date.parse(withTz);
}

/**
 * backup.log 마지막 블록에서 특정 아카이브의 무결성 검증 결과 및 DB 대수를 보조 파싱
 */
function parseLatestLogMeta(archiveFilename) {
    if (!archiveFilename) return null;
    try {
        const logPath = getScriptFilePath('backup.log');
        if (!fs.existsSync(logPath)) return null;
        const raw = fs.readFileSync(logPath, 'utf8');
        const idx = raw.lastIndexOf(archiveFilename);
        if (idx === -1) return null;
        const block = raw.slice(idx, idx + 4000);
        const integrityOk = /무결성\s*100%\s*정상|무결성\s*검증\s*완료|PRAGMA\s+integrity_check\s+OK/i.test(block);
        const integrityFail = /무결성\s*(실패|오류|불일치|손상)/i.test(block);
        const secondaryOk = /보조 서버로 백업 파일 전송 성공/i.test(block);
        const secondaryFail = /보조 서버.*실패/i.test(block);
        const dbCountMatch = block.match(/(\d+)대\s*DB/);
        const elapsedMatch = block.match(/총\s*소요시간:\s*(\d+)초/);
        return {
            integrity_verified: integrityFail ? false : (integrityOk ? true : null),
            included_db_count: dbCountMatch ? parseInt(dbCountMatch[1], 10) : null,
            secondary_success: secondaryFail ? false : (secondaryOk ? true : null),
            elapsed_seconds: elapsedMatch ? parseInt(elapsedMatch[1], 10) : null
        };
    } catch (_) {
        return null;
    }
}

function collectArchives() {
    const seen = new Map();
    for (const dir of getBackupDirCandidates()) {
        try {
            if (!fs.existsSync(dir)) continue;
            const entries = fs.readdirSync(dir);
            for (const name of entries) {
                if (!/\.(tar\.gz|tgz|zip)$/i.test(name)) continue;
                const fullPath = path.join(dir, name);
                const st = fs.statSync(fullPath);
                if (!st.isFile()) continue;
                const prev = seen.get(name);
                if (!prev || st.mtimeMs > prev.mtimeMs) {
                    seen.set(name, {
                        filename: name,
                        fullPath,
                        dir,
                        size_bytes: st.size,
                        size_mb: (st.size / (1024 * 1024)).toFixed(2) + ' MB',
                        mtimeMs: st.mtimeMs,
                        created_at: st.mtime,
                        latestAtKst: formatKstDateTime(st.mtime)
                    });
                }
            }
        } catch (_) {}
    }
    return Array.from(seen.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function getBackupStatusSnapshot() {
    const archives = collectArchives();
    const latest = archives[0] || null;

    let rawStatus = null;
    const statusPath = getScriptFilePath('backup_status.json');
    if (fs.existsSync(statusPath)) {
        try {
            rawStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
        } catch (_) {}
    }

    if (!latest) {
        return {
            found: false,
            ageHours: null,
            latestAt: null,
            fileName: null,
            latest: null,
            archives: [],
            total_archives: 0,
            status: {
                last_backup_date: null,
                archive_name: null,
                archive_size: null,
                integrity_verified: null,
                included_dbs: [],
                included_db_count: null,
                secondary_success: null,
                secondary_host: rawStatus?.secondary_host || SECONDARY_HOST,
                secondary_port: rawStatus?.secondary_port || Number(process.env.SECONDARY_PORT || 22),
                elapsed_seconds: null,
                status: 'missing',
                source: 'none'
            }
        };
    }

    const ageHours = Math.round(((Date.now() - latest.mtimeMs) / 3600000) * 10) / 10;
    const latestAt = latest.latestAtKst || parseArchiveFilenameDate(latest.filename);

    // backup_status.json이 최신 아카이브와 실제로 일치하는지 검증 (오래된 JSON 고착 방지)
    let jsonMatchesLatest = false;
    if (rawStatus && typeof rawStatus === 'object') {
        if (rawStatus.archive_name && rawStatus.archive_name === latest.filename) {
            jsonMatchesLatest = true;
        } else if (rawStatus.last_backup_date) {
            const jsonMs = parseKstStringToMs(rawStatus.last_backup_date);
            if (!Number.isNaN(jsonMs) && Math.abs(jsonMs - latest.mtimeMs) <= 20 * 60 * 1000) {
                jsonMatchesLatest = true;
            }
        }
    }

    const logMeta = jsonMatchesLatest ? null : parseLatestLogMeta(latest.filename);

    const includedDbs = (jsonMatchesLatest && Array.isArray(rawStatus.included_dbs))
        ? rawStatus.included_dbs
        : [];
    const includedDbCount = includedDbs.length > 0
        ? includedDbs.length
        : (logMeta && typeof logMeta.included_db_count === 'number' ? logMeta.included_db_count : null);

    const integrityVerified = jsonMatchesLatest
        ? (typeof rawStatus.integrity_verified === 'boolean' ? rawStatus.integrity_verified : null)
        : (logMeta ? logMeta.integrity_verified : null);

    const secondarySuccess = jsonMatchesLatest
        ? (typeof rawStatus.secondary_success === 'boolean' ? rawStatus.secondary_success : null)
        : (logMeta ? logMeta.secondary_success : null);

    const statusObj = {
        last_backup_date: (jsonMatchesLatest && rawStatus.last_backup_date) ? rawStatus.last_backup_date : latestAt,
        archive_name: latest.filename,
        archive_size: latest.size_mb,
        elapsed_seconds: jsonMatchesLatest ? (rawStatus.elapsed_seconds ?? null) : (logMeta ? logMeta.elapsed_seconds : null),
        secondary_success: secondarySuccess,
        secondary_host: rawStatus?.secondary_host || SECONDARY_HOST,
        secondary_port: rawStatus?.secondary_port || Number(process.env.SECONDARY_PORT || 22),
        integrity_verified: integrityVerified,
        included_dbs: includedDbs,
        included_db_count: includedDbCount,
        status: integrityVerified === false ? 'failed' : (secondarySuccess === false ? 'partial' : 'success'),
        source: jsonMatchesLatest ? 'status_json' : (logMeta ? 'archive+log' : 'archive')
    };

    return {
        found: true,
        ageHours,
        latestAt,
        fileName: latest.filename,
        latest,
        archives: archives.map(({ fullPath, dir, mtimeMs, latestAtKst, ...pub }) => pub),
        total_archives: archives.length,
        status: statusObj
    };
}

module.exports = {
    getScriptFilePath,
    getBackupDirCandidates,
    getExistingBackupDir,
    getBackupStatusSnapshot,
    collectArchives
};
