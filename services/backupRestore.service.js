/**
 * 🛡️ 통합 백업 복구 리허설(Dry-Run) 및 안전 복구 서비스 (backupRestore.service.js)
 * - 모든 명령 실행은 execFile 고정 인자 배열만 사용 (셸 인젝션 원천 차단)
 * - 실운영 복구 전: ① 2차 확인 ID 일치 검증 ② 아카이브 무결성 확인 ③ 운영 DB 사전 스냅샷 필수
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const {
    PORTAL_DB_PATH,
    BLOOD_DB_PATH,
    ASSET_DB_PATH,
    ALBUM_DB_PATH,
    NEWS_DB_PATH,
    WIKI_DB_PATH,
    SECONDARY_HOST
} = require('../config/constants');
const { collectArchives, getExistingBackupDir } = require('./backupStatus.service');
const {
    PY_BACKUP_AND_CHECK_SCRIPT,
    PY_INTEGRITY_ONLY_SCRIPT,
    filterSafeArchiveDbEntries,
    extractArchiveDbs,
    inspectDbListLocal,
    buildSshArgs,
    inspectRemoteWikiLive,
    checkSqliteIntegrity,
    createOnlineSnapshot,
    removeWalFiles
} = require('./backupSqliteHelpers');

const execFileAsync = promisify(execFile);

const ARCHIVE_NAME_RE = /^[A-Za-z0-9._-]+\.(tar\.gz|tgz|tar\.gz\.age)$/;
const MAX_TABLES_IN_REPORT = 30;

function resolveRemoteUser() {
    const envUser = (process.env.SECONDARY_USER || '').trim();
    if (envUser && /^[A-Za-z0-9._-]{1,32}$/.test(envUser)) return envUser;
    try {
        const u = os.userInfo().username;
        if (u && /^[A-Za-z0-9._-]{1,32}$/.test(u)) return u;
    } catch (_) {}
    return 'upt0731';
}

function resolveRemoteHost() {
    const host = (SECONDARY_HOST || '192.168.50.75').trim();
    return /^[A-Za-z0-9.-]{1,100}$/.test(host) ? host : '192.168.50.75';
}

function resolveRemotePort() {
    const p = Number(process.env.SECONDARY_PORT || 22);
    return Number.isInteger(p) && p > 0 && p < 65536 ? String(p) : '22';
}

const REMOTE_USER = resolveRemoteUser();
const REMOTE_HOST = resolveRemoteHost();
const REMOTE_PORT = resolveRemotePort();
const REMOTE_WIKI_DIR = `/home/${REMOTE_USER}/family-wiki`;

const RESTORE_TARGETS = Object.freeze({
    portal: { id: 'portal', label: 'JG 포털', hostLabel: '노트 9', archiveDb: 'portal.db', livePath: PORTAL_DB_PATH, host: 'note9', pm2Name: 'portal', delayedReload: true },
    blood: { id: 'blood', label: '혈압·건강 관리', hostLabel: '노트 9', archiveDb: 'health.db', livePath: BLOOD_DB_PATH, host: 'note9', pm2Name: 'blood-pressure-app', delayedReload: false },
    asset: { id: 'asset', label: '금융·자산 관리', hostLabel: '노트 9', archiveDb: 'asset.db', livePath: ASSET_DB_PATH, host: 'note9', pm2Name: 'asset', delayedReload: false },
    album: { id: 'album', label: '가족 사진첩', hostLabel: '노트 9', archiveDb: 'album.db', livePath: ALBUM_DB_PATH, host: 'note9', pm2Name: 'family-album', delayedReload: false },
    news: { id: 'news', label: '뉴스 대시보드', hostLabel: '노트 9', archiveDb: 'briefing.db', livePath: NEWS_DB_PATH, host: 'note9', pm2Name: 'news-dashboard', delayedReload: false },
    wiki: {
        id: 'wiki', label: '가족 위키', hostLabel: 'HP15 보조서버', archiveDb: 'wiki.db', livePath: WIKI_DB_PATH,
        host: 'hp15', remoteUser: REMOTE_USER, remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT,
        remoteDir: REMOTE_WIKI_DIR, remotePath: `${REMOTE_WIKI_DIR}/wiki.db`, pm2Name: 'family-wiki', delayedReload: false
    }
});

let activeOperation = null;

function createHttpError(statusCode, message, code = 'BACKUP_ERROR') {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

const getKstCompact = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-:]/g, '').replace(' ', '_');
const getKstReadable = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
const getRestoreLockState = () => (activeOperation ? { ...activeOperation } : null);

function listRestoreTargets() {
    return Object.values(RESTORE_TARGETS).map((t) => ({
        id: t.id, label: t.label, host: t.host, hostLabel: t.hostLabel,
        archiveDb: t.archiveDb, pm2Name: t.pm2Name, delayedReload: t.delayedReload
    }));
}

function validateArchiveFilename(filename) {
    if (typeof filename !== 'string') {
        throw createHttpError(400, '백업 파일명을 확인해 주세요.', 'INVALID_FILENAME');
    }
    const clean = filename.trim();
    if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\') || !ARCHIVE_NAME_RE.test(clean)) {
        throw createHttpError(400, '올바르지 않은 백업 파일명 형식입니다.', 'INVALID_FILENAME');
    }
    if (clean.toLowerCase().endsWith('.age')) {
        throw createHttpError(400, '암호화된 백업(.age)은 복호화 키가 보관된 HP17에서만 검증·복구할 수 있습니다.', 'ENCRYPTED_ARCHIVE');
    }
    return clean;
}

function resolveVerifiedArchive(filename) {
    const clean = validateArchiveFilename(filename);
    const match = collectArchives().find((a) => a.filename === clean);
    if (!match) {
        throw createHttpError(404, '요청한 백업 파일을 보관소에서 찾을 수 없습니다.', 'ARCHIVE_NOT_FOUND');
    }
    const resolvedFull = path.resolve(match.dir, match.filename);
    if (resolvedFull !== path.resolve(match.fullPath) || !fs.existsSync(resolvedFull)) {
        throw createHttpError(404, '요청한 백업 파일을 찾을 수 없습니다.', 'ARCHIVE_NOT_FOUND');
    }
    const st = fs.lstatSync(resolvedFull);
    if (!st.isFile()) throw createHttpError(400, '일반 백업 파일이 아닙니다.', 'INVALID_ARCHIVE');
    return { filename: clean, fullPath: resolvedFull, sizeBytes: st.size };
}

function acquireLock(type, detail = '') {
    if (activeOperation) {
        throw createHttpError(409, '다른 백업 검증 또는 복구 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.', 'OPERATION_IN_PROGRESS');
    }
    activeOperation = { type, detail, startedAt: new Date().toISOString() };
}

function mergeTableDiffs(backupInfo, liveInfo, liveAvailable) {
    const bTables = (backupInfo && backupInfo.tables) || {};
    const lTables = (liveAvailable && liveInfo && liveInfo.tables) || {};
    const names = Array.from(new Set([...Object.keys(bTables), ...Object.keys(lTables)]));
    const rows = names.map((name) => {
        const backupRows = Object.prototype.hasOwnProperty.call(bTables, name) ? Number(bTables[name]) : null;
        const liveRows = liveAvailable && Object.prototype.hasOwnProperty.call(lTables, name) ? Number(lTables[name]) : null;
        const delta = (backupRows !== null && liveRows !== null && backupRows >= 0 && liveRows >= 0) ? backupRows - liveRows : null;
        return { name, backupRows, liveRows, delta };
    });
    rows.sort((a, b) => {
        const da = a.delta === null ? -1 : Math.abs(a.delta);
        const db = b.delta === null ? -1 : Math.abs(b.delta);
        return db !== da ? db - da : (b.backupRows || 0) - (a.backupRows || 0);
    });
    return {
        totalTableCount: rows.length,
        changedTableCount: rows.filter((r) => r.delta !== null && r.delta !== 0).length,
        tables: rows.slice(0, MAX_TABLES_IN_REPORT)
    };
}

async function verifyBackupArchive(filename, options = {}) {
    const archive = options._resolvedArchive || resolveVerifiedArchive(filename);
    const targetsMap = options._targetsOverride || RESTORE_TARGETS;
    acquireLock('verify', archive.filename);
    const tmpDir = path.join(os.tmpdir(), `jg_verify_${crypto.randomUUID()}`);
    const startedMs = Date.now();

    try {
        const { extracted } = await extractArchiveDbs(archive.fullPath, tmpDir, null);
        const targetList = Object.values(targetsMap);
        const inspectItems = [];
        for (const t of targetList) {
            inspectItems.push({ id: `backup:${t.id}`, path: extracted[t.archiveDb] || '', checkIntegrity: true });
            if (t.host === 'note9') inspectItems.push({ id: `live:${t.id}`, path: t.livePath, checkIntegrity: false });
        }

        const localResult = await inspectDbListLocal(inspectItems);
        const remoteWiki = (targetsMap.wiki && targetsMap.wiki.host === 'hp15' && !options._skipRemote)
            ? await inspectRemoteWikiLive(targetsMap.wiki)
            : { reachable: false, data: null };

        let okCount = 0; let missingCount = 0; let failedCount = 0;
        const targets = targetList.map((t) => {
            const backupInfo = localResult[`backup:${t.id}`] || { exists: false, sizeBytes: 0, integrity: null, tables: {}, totalRows: 0 };
            const liveInfo = t.host === 'note9' ? localResult[`live:${t.id}`] : remoteWiki.data;
            const liveAvailable = t.host === 'note9'
                ? Boolean(liveInfo && liveInfo.exists)
                : Boolean(remoteWiki.reachable && liveInfo && liveInfo.exists);

            let status = 'missing';
            if (backupInfo.exists) {
                if (backupInfo.integrity === 'ok') { status = 'ok'; okCount += 1; }
                else { status = 'failed'; failedCount += 1; }
            } else {
                missingCount += 1;
            }

            const diff = mergeTableDiffs(backupInfo, liveInfo, liveAvailable);
            const backupTotalRows = Number(backupInfo.totalRows || 0);
            const liveTotalRows = liveAvailable ? Number(liveInfo.totalRows || 0) : null;
            return {
                id: t.id, label: t.label, host: t.host, hostLabel: t.hostLabel, archiveDb: t.archiveDb,
                status, integrity: backupInfo.integrity,
                backupSizeBytes: Number(backupInfo.sizeBytes || 0),
                liveSizeBytes: liveAvailable ? Number(liveInfo.sizeBytes || 0) : null,
                liveAvailable, backupTotalRows, liveTotalRows,
                rowDelta: liveTotalRows !== null ? backupTotalRows - liveTotalRows : null,
                totalTableCount: diff.totalTableCount, changedTableCount: diff.changedTableCount,
                tables: diff.tables, delayedReload: Boolean(t.delayedReload)
            };
        });

        return {
            filename: archive.filename, archiveSizeBytes: archive.sizeBytes,
            verifiedAt: getKstReadable(), elapsedMs: Date.now() - startedMs,
            allIntegrityOk: failedCount === 0 && okCount > 0,
            summary: { totalTargets: targetList.length, okCount, missingCount, failedCount },
            targets
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        activeOperation = null;
    }
}

async function restoreNote9Target(target, extractedDbPath, preRestoreDir, ts) {
    const snapshotPath = path.join(preRestoreDir, `pre_restore_${target.id}_${ts}.db`);
    let snapshotCreated = false;
    if (fs.existsSync(target.livePath)) {
        const snapStatus = await createOnlineSnapshot(target.livePath, snapshotPath);
        if (snapStatus !== 'ok') {
            throw createHttpError(500, '복구 전 운영 DB 사전 스냅샷 생성에 실패해 복구를 중단했습니다.', 'SNAPSHOT_FAILED');
        }
        snapshotCreated = true;
    }

    if (target.delayedReload) {
        const restoreRes = await createOnlineSnapshot(extractedDbPath, target.livePath);
        if (restoreRes !== 'ok') {
            throw createHttpError(500, '포털 DB 온라인 복구 후 무결성 검증에 실패했습니다.', 'RESTORE_VERIFY_FAILED');
        }
        const timer = setTimeout(() => { execFile('pm2', ['reload', target.pm2Name], () => {}); }, 1500);
        if (typeof timer.unref === 'function') timer.unref();
        return { snapshotPath: snapshotCreated ? path.basename(snapshotPath) : null, delayedReload: true, reloaded: false };
    }

    await execFileAsync('pm2', ['stop', target.pm2Name], { timeout: 20000 }).catch(() => {});
    try {
        const tmpLive = `${target.livePath}.restore_tmp`;
        fs.copyFileSync(extractedDbPath, tmpLive);
        fs.chmodSync(tmpLive, 0o600);
        if ((await checkSqliteIntegrity(tmpLive)) !== 'ok') {
            fs.rmSync(tmpLive, { force: true });
            throw createHttpError(500, '복사된 임시 DB 무결성 검증에 실패했습니다.', 'RESTORE_TMP_INVALID');
        }
        removeWalFiles(target.livePath);
        fs.renameSync(tmpLive, target.livePath);
        fs.chmodSync(target.livePath, 0o600);
        if ((await checkSqliteIntegrity(target.livePath)) !== 'ok') {
            throw createHttpError(500, '복구된 운영 DB 무결성 확인에 실패했습니다.', 'RESTORE_FINAL_INVALID');
        }
    } finally {
        await execFileAsync('pm2', ['start', target.pm2Name], { timeout: 25000 }).catch(() => {});
    }
    return { snapshotPath: snapshotCreated ? path.basename(snapshotPath) : null, delayedReload: false, reloaded: true };
}

async function restoreHp15WikiTarget(target, extractedDbPath, preRestoreDir, ts) {
    const sshBase = buildSshArgs(target.remotePort, 6);
    const remoteDest = `${target.remoteUser}@${target.remoteHost}`;
    const incomingPath = `${target.remoteDir}/.wiki_restore_incoming.db`;
    const remoteSnapName = `pre_restore_wiki_${ts}.db`;
    const remoteSnapPath = `${target.remoteDir}/${remoteSnapName}`;

    await execFileAsync('ssh', [...sshBase, remoteDest, 'echo ok'], { timeout: 10000 });
    await execFileAsync('rsync', ['-az', '--chmod=Fu=rw,Fgo=', '-e', `ssh ${sshBase.join(' ')}`, extractedDbPath, `${remoteDest}:${incomingPath}`], { timeout: 60000 });

    const b64Check = Buffer.from(PY_INTEGRITY_ONLY_SCRIPT, 'utf8').toString('base64');
    const b64Snap = Buffer.from(PY_BACKUP_AND_CHECK_SCRIPT, 'utf8').toString('base64');
    const remoteScript = [
        'set -e', 'umask 077',
        `INCOMING='${incomingPath}'`, `LIVE='${target.remotePath}'`, `SNAP='${remoteSnapPath}'`, `DIR='${target.remoteDir}'`,
        `python3 -c "import base64; exec(base64.b64decode('${b64Check}').decode('utf-8'))" "$INCOMING" | grep -qx ok`,
        'if [ -f "$LIVE" ]; then',
        `  python3 -c "import base64; exec(base64.b64decode('${b64Snap}').decode('utf-8'))" "$LIVE" "$SNAP" overwrite | grep -qx ok`,
        'fi',
        'pm2 stop family-wiki >/dev/null 2>&1 || true',
        'rm -f "${LIVE}-wal" "${LIVE}-shm"',
        'mv "$INCOMING" "$LIVE"', 'chmod 600 "$LIVE"',
        `python3 -c "import base64; exec(base64.b64decode('${b64Check}').decode('utf-8'))" "$LIVE" | grep -qx ok`,
        'pm2 restart family-wiki >/dev/null 2>&1 || (cd "$DIR" && pm2 start ecosystem.config.js >/dev/null 2>&1)'
    ].join('\n');
    await execFileAsync('ssh', [...sshBase, remoteDest, remoteScript], { timeout: 60000 });

    const localSnapPath = path.join(preRestoreDir, remoteSnapName);
    await execFileAsync('rsync', ['-az', '--chmod=Fu=rw,Fgo=', '-e', `ssh ${sshBase.join(' ')}`, `${remoteDest}:${remoteSnapPath}`, localSnapPath], { timeout: 30000 }).catch(() => {});
    return { snapshotPath: fs.existsSync(localSnapPath) ? remoteSnapName : `${remoteSnapName} (HP15)`, delayedReload: false, reloaded: true };
}

async function restoreBackupTarget({ filename, targetId, confirmTargetId, actor = 'admin' }) {
    const cleanTargetId = typeof targetId === 'string' ? targetId.trim() : '';
    const target = RESTORE_TARGETS[cleanTargetId];
    if (!target) throw createHttpError(400, '지원하지 않는 복구 대상입니다.', 'INVALID_TARGET');
    if (typeof confirmTargetId !== 'string' || confirmTargetId.trim() !== cleanTargetId) {
        throw createHttpError(400, '복구 확인 대상 ID가 일치하지 않습니다.', 'CONFIRM_MISMATCH');
    }

    const archive = resolveVerifiedArchive(filename);
    acquireLock('restore', `${archive.filename}:${cleanTargetId}`);
    const tmpDir = path.join(os.tmpdir(), `jg_restore_${crypto.randomUUID()}`);
    const ts = getKstCompact();
    const preRestoreDir = path.join(getExistingBackupDir(), 'pre_restore');

    try {
        const { extracted } = await extractArchiveDbs(archive.fullPath, tmpDir, target.archiveDb);
        const extractedDbPath = extracted[target.archiveDb];
        if (!extractedDbPath) throw createHttpError(404, `선택한 백업 파일 안에 ${target.archiveDb}가 없습니다.`, 'DB_NOT_IN_ARCHIVE');
        if ((await checkSqliteIntegrity(extractedDbPath)) !== 'ok') {
            throw createHttpError(400, '아카이브 내부 DB 무결성 검사에 실패하여 복구를 중단했습니다.', 'CORRUPT_ARCHIVE_DB');
        }
        fs.mkdirSync(preRestoreDir, { recursive: true, mode: 0o700 });
        const outcome = target.host === 'hp15'
            ? await restoreHp15WikiTarget(target, extractedDbPath, preRestoreDir, ts)
            : await restoreNote9Target(target, extractedDbPath, preRestoreDir, ts);

        console.log(`[BACKUP_RESTORE] actor=${actor} target=${target.id} archive=${archive.filename} snap=${outcome.snapshotPath || 'none'}`);
        return {
            filename: archive.filename, targetId: target.id, targetLabel: target.label, hostLabel: target.hostLabel,
            restoredAt: getKstReadable(), snapshotFile: outcome.snapshotPath,
            delayedReload: outcome.delayedReload, reloaded: outcome.reloaded
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        activeOperation = null;
    }
}

module.exports = {
    RESTORE_TARGETS,
    listRestoreTargets,
    getRestoreLockState,
    validateArchiveFilename,
    filterSafeArchiveDbEntries,
    verifyBackupArchive,
    restoreBackupTarget
};
