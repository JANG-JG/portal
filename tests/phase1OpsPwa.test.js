'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// 테스트용 JWT_SECRET 보장 (constants.js 로드 가드)
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only';

const {
    validateArchiveFilename,
    filterSafeArchiveDbEntries,
    verifyBackupArchive,
    restoreBackupTarget
} = require('../services/backupRestore.service');
const {
    validateModelName,
    validateKeepAlive
} = require('../services/ai/ollamaControl.service');
const {
    updateAiConfig,
    getAiConfig
} = require('../services/aiConfig.service');
const {
    isOllamaFallbackForced,
    isOllamaCircuitOpen,
    ensureModelSlot
} = require('../services/aiModelRouter.service');
const {
    sanitizeHttpUrl,
    extractFirstHttpUrl,
    parseShareParams,
    detectRecommendation
} = require('../public/js/share-target.js');

test('validateArchiveFilename rejects traversal, invalid extensions, and flags .age', () => {
    assert.equal(validateArchiveFilename('jg_backup_20261220_040000.tar.gz'), 'jg_backup_20261220_040000.tar.gz');
    assert.throws(() => validateArchiveFilename('../etc/passwd.tar.gz'), (err) => err.statusCode === 400);
    assert.throws(() => validateArchiveFilename('sub/jg_backup.tar.gz'), (err) => err.statusCode === 400);
    assert.throws(() => validateArchiveFilename('run.sh'), (err) => err.statusCode === 400);
    assert.throws(() => validateArchiveFilename('jg_backup.tar.gz.age'), (err) => err.statusCode === 400 && err.code === 'ENCRYPTED_ARCHIVE');
});

test('filterSafeArchiveDbEntries blocks traversal/non-db and accepts dbs/*.db', () => {
    const raw = [
        './',
        './backup_info.json',
        './dbs/health.db',
        'dbs/portal.db',
        './dbs/../evil.db',
        '/etc/shadow.db',
        './dbs/script.sh',
        './logs/pm2/app.log'
    ];
    const all = filterSafeArchiveDbEntries(raw);
    assert.deepEqual(all.map((x) => x.baseName), ['health.db', 'portal.db']);

    const onlyHealth = filterSafeArchiveDbEntries(raw, 'health.db');
    assert.deepEqual(onlyHealth.map((x) => x.baseName), ['health.db']);
});

test('restoreBackupTarget rejects unknown targetId and confirmTargetId mismatch', async () => {
    await assert.rejects(
        () => restoreBackupTarget({ filename: 'a.tar.gz', targetId: 'unknown', confirmTargetId: 'unknown' }),
        (err) => err.statusCode === 400 && err.code === 'INVALID_TARGET'
    );
    await assert.rejects(
        () => restoreBackupTarget({ filename: 'a.tar.gz', targetId: 'blood', confirmTargetId: 'portal' }),
        (err) => err.statusCode === 400 && err.code === 'CONFIRM_MISMATCH'
    );
});

test('verifyBackupArchive validates synthetic SQLite archive and diffs live DB', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jg_phase1_test_'));
    try {
        const arcDir = path.join(tmpRoot, 'arc');
        const dbsDir = path.join(arcDir, 'dbs');
        fs.mkdirSync(dbsDir, { recursive: true });
        const backupDb = path.join(dbsDir, 'health.db');
        const liveDb = path.join(tmpRoot, 'live_health.db');

        const pyBuild = [
            'import sqlite3, sys',
            'b, l = sys.argv[1], sys.argv[2]',
            'cb = sqlite3.connect(b); cb.execute("CREATE TABLE logs (id INTEGER PRIMARY KEY, v TEXT)"); cb.executemany("INSERT INTO logs (v) VALUES (?)", [("a",),("b",),("c",)]); cb.commit(); cb.close()',
            'cl = sqlite3.connect(l); cl.execute("CREATE TABLE logs (id INTEGER PRIMARY KEY, v TEXT)"); cl.executemany("INSERT INTO logs (v) VALUES (?)", [("a",),("b",)]); cl.commit(); cl.close()'
        ].join('\n');
        execFileSync('python3', ['-c', pyBuild, backupDb, liveDb]);

        const archivePath = path.join(tmpRoot, 'jg_backup_test.tar.gz');
        execFileSync('tar', ['-czf', archivePath, '-C', arcDir, '.']);

        const report = await verifyBackupArchive('jg_backup_test.tar.gz', {
            _resolvedArchive: { filename: 'jg_backup_test.tar.gz', fullPath: archivePath, sizeBytes: fs.statSync(archivePath).size },
            _skipRemote: true,
            _targetsOverride: {
                blood: { id: 'blood', label: '혈압·건강 관리', host: 'note9', hostLabel: '노트 9', archiveDb: 'health.db', livePath: liveDb, pm2Name: 'blood-pressure-app', delayedReload: false }
            }
        });

        assert.equal(report.allIntegrityOk, true);
        assert.equal(report.summary.okCount, 1);
        const t = report.targets[0];
        assert.equal(t.status, 'ok');
        assert.equal(t.backupTotalRows, 3);
        assert.equal(t.liveTotalRows, 2);
        assert.equal(t.rowDelta, 1);
        assert.equal(t.tables[0].name, 'logs');
        assert.equal(t.tables[0].delta, 1);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('ollamaControl validators reject malformed model names and keepAlive', () => {
    assert.equal(validateModelName('gemma4:e2b-it-qat'), 'gemma4:e2b-it-qat');
    assert.throws(() => validateModelName('bad; rm -rf /'), (err) => err.statusCode === 400);
    assert.equal(validateKeepAlive(undefined), '15m');
    assert.equal(validateKeepAlive('30m'), '30m');
    assert.throws(() => validateKeepAlive('999h'), (err) => err.statusCode === 400);
});

test('ollamaForceFallback short-circuits circuit breaker and ensureModelSlot without network', async () => {
    const prev = Boolean(getAiConfig().ollamaForceFallback);
    await updateAiConfig({ ollamaForceFallback: true });
    try {
        assert.equal(isOllamaFallbackForced(), true);
        assert.equal(isOllamaCircuitOpen(), true);
        const slot = await ensureModelSlot('gemma4:e2b-it-qat');
        assert.deepEqual(slot, { isAlreadyLoaded: false, offline: true, forcedFallback: true });
    } finally {
        await updateAiConfig({ ollamaForceFallback: prev });
    }
});

test('share-target URL sanitizer and recommendation detection work safely', () => {
    assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeHttpUrl('https://naver.me/xyz123'), 'https://naver.me/xyz123');
    assert.equal(extractFirstHttpUrl('여기 좋아요 https://place.map.kakao.com/12345 추천!'), 'https://place.map.kakao.com/12345');

    const parsed = parseShareParams('?title=%EB%A7%9B%EC%A7%91&text=%EC%97%AC%EA%B8%B0+https%3A%2F%2Fnaver.me%2Fabc');
    assert.equal(parsed.url, 'https://naver.me/abc');
    assert.equal(detectRecommendation(parsed.url, parsed.title, parsed.text).dest, 'outing');
    assert.equal(detectRecommendation('https://example.com/article', '기사', '').dest, 'clip');
    assert.equal(detectRecommendation('', '장보기', '우유, 계란').dest, 'memo');
});
