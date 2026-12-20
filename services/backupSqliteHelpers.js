/**
 * SQLite 백업 아카이브 추출·무결성 검사·온라인 스냅샷 헬퍼 (backupSqliteHelpers.js)
 * - backupRestore.service.js 에서 분리된 순수 저수준 유틸리티 (execFile 고정 인자 전용)
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const ARCHIVE_DB_ENTRY_RE = /^(?:\.\/)?dbs\/([a-z0-9_-]+\.db)$/;

const PY_INSPECT_SCRIPT = [
    'import json, os, sqlite3, sys',
    'from urllib.parse import quote',
    'def inspect_db(p, check_integrity=True):',
    '    if not p or not os.path.isfile(p):',
    '        return {"exists": False, "sizeBytes": 0, "integrity": None, "tables": {}, "totalRows": 0}',
    '    size_bytes = os.path.getsize(p)',
    '    con = None',
    '    try:',
    '        uri = "file:" + quote(p) + "?mode=ro"',
    '        con = sqlite3.connect(uri, uri=True, timeout=5.0)',
    '        integrity = "skipped"',
    '        if check_integrity:',
    '            row = con.execute("PRAGMA integrity_check;").fetchone()',
    '            integrity = str(row[0]) if row else "error"',
    '        tables = {}',
    '        total = 0',
    '        tbl_rows = con.execute("SELECT name FROM sqlite_master WHERE type=\'table\' AND name NOT LIKE \'sqlite_%\' ORDER BY name").fetchall()',
    '        for (tname,) in tbl_rows:',
    '            esc = tname.replace(\'"\', \'""\')',
    '            try:',
    '                cnt = int(con.execute(\'SELECT COUNT(*) FROM "\' + esc + \'"\').fetchone()[0])',
    '            except Exception:',
    '                cnt = -1',
    '            tables[tname] = cnt',
    '            if cnt > 0:',
    '                total += cnt',
    '        return {"exists": True, "sizeBytes": size_bytes, "integrity": integrity, "tables": tables, "totalRows": total}',
    '    except Exception as e:',
    '        return {"exists": True, "sizeBytes": size_bytes, "integrity": "error: " + type(e).__name__, "tables": {}, "totalRows": 0}',
    '    finally:',
    '        if con is not None:',
    '            try: con.close()',
    '            except Exception: pass',
    'payload = json.loads(sys.argv[1])',
    'out = {}',
    'for item in payload:',
    '    out[item["id"]] = inspect_db(item.get("path"), bool(item.get("checkIntegrity", True)))',
    'print(json.dumps(out, ensure_ascii=False))'
].join('\n');

const PY_BACKUP_AND_CHECK_SCRIPT = [
    'import os, sqlite3, sys',
    'src_p, dst_p = sys.argv[1], sys.argv[2]',
    'if not os.path.isfile(src_p):',
    '    print("MISSING_SOURCE")',
    '    sys.exit(2)',
    'dst_dir = os.path.dirname(dst_p)',
    'if dst_dir:',
    '    os.makedirs(dst_dir, mode=0o700, exist_ok=True)',
    'if os.path.exists(dst_p) and sys.argv[3] == "overwrite":',
    '    os.remove(dst_p)',
    'src = sqlite3.connect(src_p, timeout=15.0)',
    'dst = sqlite3.connect(dst_p, timeout=15.0)',
    'try:',
    '    src.backup(dst)',
    '    chk = dst.execute("PRAGMA integrity_check;").fetchone()',
    '    res = str(chk[0]) if chk else "error"',
    '    print(res)',
    '    if res != "ok":',
    '        sys.exit(3)',
    'finally:',
    '    dst.close()',
    '    src.close()',
    'try: os.chmod(dst_p, 0o600)',
    'except Exception: pass'
].join('\n');

const PY_INTEGRITY_ONLY_SCRIPT = [
    'import sqlite3, sys',
    'from urllib.parse import quote',
    'p = sys.argv[1]',
    'con = sqlite3.connect("file:" + quote(p) + "?mode=ro", uri=True, timeout=10.0)',
    'try:',
    '    row = con.execute("PRAGMA integrity_check;").fetchone()',
    '    res = str(row[0]) if row else "error"',
    '    print(res)',
    '    sys.exit(0 if res == "ok" else 1)',
    'finally:',
    '    con.close()'
].join('\n');

function filterSafeArchiveDbEntries(rawLines, onlyArchiveDb = null) {
    const seen = new Set();
    const entries = [];
    for (const rawLine of rawLines) {
        const entry = String(rawLine || '').trim();
        if (!entry || entry.includes('..') || entry.startsWith('/')) continue;
        const m = entry.match(ARCHIVE_DB_ENTRY_RE);
        if (!m) continue;
        const baseName = m[1];
        if (onlyArchiveDb && baseName !== onlyArchiveDb) continue;
        if (seen.has(baseName)) continue;
        seen.add(baseName);
        entries.push({ entry, baseName });
    }
    return entries;
}

function assertInsideDir(baseDir, candidatePath) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(candidatePath));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function extractArchiveDbs(archivePath, tmpDir, onlyArchiveDb = null) {
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const { stdout } = await execFileAsync('tar', ['-tzf', archivePath], {
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024
    });
    const safeItems = filterSafeArchiveDbEntries(stdout.split(/\r?\n/), onlyArchiveDb);
    if (safeItems.length === 0) {
        return { extracted: {} };
    }
    const tarArgs = [
        '-xzf', archivePath, '-C', tmpDir,
        '--no-same-owner', '--no-same-permissions', '--',
        ...safeItems.map((i) => i.entry)
    ];
    await execFileAsync('tar', tarArgs, { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });

    const extracted = {};
    for (const item of safeItems) {
        const candidate = path.resolve(tmpDir, item.entry);
        if (!assertInsideDir(tmpDir, candidate) || !fs.existsSync(candidate)) continue;
        const st = fs.lstatSync(candidate);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        try { fs.chmodSync(candidate, 0o600); } catch (_) {}
        extracted[item.baseName] = candidate;
    }
    return { extracted };
}

async function inspectDbListLocal(items) {
    const { stdout } = await execFileAsync('python3', ['-c', PY_INSPECT_SCRIPT, JSON.stringify(items)], {
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024
    });
    return JSON.parse(stdout.trim() || '{}');
}

function buildSshArgs(port, timeoutSec = 5) {
    return [
        '-p', String(port),
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'BatchMode=yes',
        '-o', `ConnectTimeout=${timeoutSec}`
    ];
}

async function inspectRemoteWikiLive(target) {
    const remoteItems = JSON.stringify([{ id: 'wiki', path: target.remotePath, checkIntegrity: false }]);
    const b64Script = Buffer.from(PY_INSPECT_SCRIPT, 'utf8').toString('base64');
    const b64Payload = Buffer.from(remoteItems, 'utf8').toString('base64');
    const remoteCmd = `python3 -c "import base64,sys; exec(base64.b64decode('${b64Script}').decode('utf-8'))" "$(printf '%s' '${b64Payload}' | base64 -d)"`;
    const sshArgs = [
        ...buildSshArgs(target.remotePort, 5),
        `${target.remoteUser}@${target.remoteHost}`,
        remoteCmd
    ];
    try {
        const { stdout } = await execFileAsync('ssh', sshArgs, { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
        const parsed = JSON.parse(stdout.trim() || '{}');
        return { reachable: true, data: parsed.wiki || null };
    } catch (_) {
        return { reachable: false, data: null };
    }
}

async function checkSqliteIntegrity(dbPath) {
    const { stdout } = await execFileAsync('python3', ['-c', PY_INTEGRITY_ONLY_SCRIPT, dbPath], { timeout: 30000 });
    return stdout.trim();
}

async function createOnlineSnapshot(srcPath, dstPath) {
    const { stdout } = await execFileAsync('python3', ['-c', PY_BACKUP_AND_CHECK_SCRIPT, srcPath, dstPath, 'overwrite'], {
        timeout: 60000
    });
    return stdout.trim();
}

function removeWalFiles(livePath) {
    for (const suffix of ['-wal', '-shm']) {
        const walPath = `${livePath}${suffix}`;
        try { if (fs.existsSync(walPath)) fs.unlinkSync(walPath); } catch (_) {}
    }
}

module.exports = {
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
};
