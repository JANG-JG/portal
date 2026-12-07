/**
 * ==============================================================================
 * 어린이 학습실 「말하는 종합장」 DB · 단어장 · 쿼터 · 관리자 로그 서비스
 * (studyNotebook.service.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 11] 선별적 로깅
 * ==============================================================================
 */

const {
    dbGet,
    dbAll,
    dbRun,
    getKstDateString,
    getSystemConfig,
    setSystemConfig,
    normalizeChildId
} = require('./studyDb.service');
const {
    splitSyllables,
    parseImageDataUrl,
    buildVisionPrompt,
    normalizeVisionResult,
    callGeminiVision,
    callOllamaVision
} = require('./studyNotebookVision.helper');

const MAX_LOGS_ROLLING = 200;
const MAX_WORDS_PER_CHILD = 120;

let tablesReadyPromise = null;

function ensureNotebookTables() {
    if (tablesReadyPromise) return tablesReadyPromise;
    tablesReadyPromise = (async () => {
        await dbRun(`
            CREATE TABLE IF NOT EXISTS study_notebook_words (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                child_id TEXT NOT NULL,
                lang TEXT NOT NULL DEFAULT 'ko',
                mode TEXT NOT NULL DEFAULT 'write',
                target_word TEXT DEFAULT '',
                recognized_text TEXT NOT NULL,
                emoji TEXT DEFAULT '✏️',
                explanation TEXT DEFAULT '',
                writing_tip TEXT DEFAULT '',
                syllables_json TEXT DEFAULT '[]',
                engine TEXT DEFAULT 'gemini',
                created_at DATETIME DEFAULT (datetime('now', 'localtime'))
            )
        `);
        await dbRun(`
            CREATE TABLE IF NOT EXISTS study_notebook_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                child_id TEXT NOT NULL,
                lang TEXT NOT NULL DEFAULT 'ko',
                mode TEXT NOT NULL DEFAULT 'write',
                engine TEXT NOT NULL DEFAULT 'gemini',
                recognized_text TEXT DEFAULT '',
                readable INTEGER NOT NULL DEFAULT 0,
                fallback_used INTEGER NOT NULL DEFAULT 0,
                latency_ms INTEGER NOT NULL DEFAULT 0,
                error_msg TEXT DEFAULT '',
                created_at DATETIME DEFAULT (datetime('now', 'localtime'))
            )
        `);
        await dbRun('CREATE INDEX IF NOT EXISTS idx_study_nb_words_child ON study_notebook_words (child_id, created_at DESC)').catch(() => {});
        await dbRun('CREATE INDEX IF NOT EXISTS idx_study_nb_logs_date ON study_notebook_logs (created_at DESC)').catch(() => {});
    })().catch((err) => {
        tablesReadyPromise = null;
        throw err;
    });
    return tablesReadyPromise;
}

function normalizeLang(lang) {
    return String(lang || '').trim().toLowerCase().startsWith('en') ? 'en' : 'ko';
}

function normalizeMode(mode) {
    return String(mode || '').trim().toLowerCase() === 'trace' ? 'trace' : 'write';
}

function clampDailyLimit(val) {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n)) return 30;
    return Math.min(200, Math.max(5, n));
}

async function getNotebookConfig() {
    const [enabledRaw, limitRaw] = await Promise.all([
        getSystemConfig('study_notebook_enabled', '1'),
        getSystemConfig('study_notebook_daily_limit', '30')
    ]);
    return {
        enabled: String(enabledRaw) !== '0' && String(enabledRaw).toLowerCase() !== 'false',
        dailyLimit: clampDailyLimit(limitRaw)
    };
}

async function updateNotebookConfig({ enabled, dailyLimit } = {}) {
    if (typeof enabled === 'boolean') {
        await setSystemConfig('study_notebook_enabled', enabled ? '1' : '0');
    }
    if (dailyLimit !== undefined && dailyLimit !== null && dailyLimit !== '') {
        await setSystemConfig('study_notebook_daily_limit', String(clampDailyLimit(dailyLimit)));
    }
    return getNotebookConfig();
}

async function getTodayUsageCount(childId) {
    await ensureNotebookTables();
    const cid = normalizeChildId(childId);
    const today = getKstDateString(0);
    const row = await dbGet(
        `SELECT COUNT(*) AS cnt FROM study_notebook_logs
         WHERE child_id = ? AND date(created_at) = ? AND error_msg = ''`,
        [cid, today]
    );
    return Number(row?.cnt || 0);
}

async function recordRecognitionLog({
    childId, lang, mode, engine, recognizedText = '',
    readable = false, fallbackUsed = false, latencyMs = 0, errorMsg = ''
}) {
    try {
        await ensureNotebookTables();
        await dbRun(
            `INSERT INTO study_notebook_logs
             (child_id, lang, mode, engine, recognized_text, readable, fallback_used, latency_ms, error_msg)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                normalizeChildId(childId), normalizeLang(lang), normalizeMode(mode),
                String(engine || 'gemini').slice(0, 32), String(recognizedText || '').slice(0, 40),
                readable ? 1 : 0, fallbackUsed ? 1 : 0,
                Math.max(0, Math.round(Number(latencyMs) || 0)), String(errorMsg || '').slice(0, 120)
            ]
        );
        await dbRun(
            `DELETE FROM study_notebook_logs
             WHERE id NOT IN (SELECT id FROM study_notebook_logs ORDER BY id DESC LIMIT ?)`,
            [MAX_LOGS_ROLLING]
        ).catch(() => {});
    } catch (e) {
        console.warn('말하는 종합장 로그 기록 생략:', e?.message || e);
    }
}

async function saveNotebookWord({ childId, lang, mode, targetWord = '', result, engine = 'gemini' }) {
    await ensureNotebookTables();
    const cid = normalizeChildId(childId);
    const ins = await dbRun(
        `INSERT INTO study_notebook_words
         (child_id, lang, mode, target_word, recognized_text, emoji, explanation, writing_tip, syllables_json, engine)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            cid, normalizeLang(lang), normalizeMode(mode),
            String(targetWord || '').slice(0, 30), String(result.text || '').slice(0, 30),
            String(result.emoji || '✨').slice(0, 8), String(result.explanation || '').slice(0, 140),
            String(result.writingTip || '').slice(0, 140),
            JSON.stringify(Array.isArray(result.syllables) ? result.syllables : []),
            String(engine || 'gemini').slice(0, 32)
        ]
    );
    await dbRun(
        `DELETE FROM study_notebook_words
         WHERE child_id = ? AND id NOT IN (
             SELECT id FROM study_notebook_words WHERE child_id = ? ORDER BY id DESC LIMIT ?
         )`,
        [cid, cid, MAX_WORDS_PER_CHILD]
    ).catch(() => {});

    return {
        id: ins.lastID,
        childId: cid,
        lang: normalizeLang(lang),
        mode: normalizeMode(mode),
        targetWord: String(targetWord || '').slice(0, 30),
        text: result.text,
        emoji: result.emoji,
        explanation: result.explanation,
        writingTip: result.writingTip,
        syllables: result.syllables,
        engine
    };
}

async function listNotebookWords(childId, limit = 30) {
    await ensureNotebookTables();
    const cid = normalizeChildId(childId);
    const lim = Math.min(60, Math.max(1, parseInt(limit, 10) || 30));
    const rows = await dbAll(
        `SELECT id, child_id, lang, mode, target_word, recognized_text, emoji,
                explanation, writing_tip, syllables_json, engine, created_at
         FROM study_notebook_words WHERE child_id = ? ORDER BY id DESC LIMIT ?`,
        [cid, lim]
    );
    return rows.map((r) => {
        let syllables = [];
        try { syllables = JSON.parse(r.syllables_json || '[]'); } catch (_) {}
        return {
            id: r.id, childId: r.child_id, lang: r.lang, mode: r.mode,
            targetWord: r.target_word || '', text: r.recognized_text, emoji: r.emoji || '✏️',
            explanation: r.explanation || '', writingTip: r.writing_tip || '',
            syllables: Array.isArray(syllables) && syllables.length ? syllables : splitSyllables(r.recognized_text),
            engine: r.engine || 'gemini', createdAt: r.created_at
        };
    });
}

async function deleteNotebookWord(childId, wordId) {
    await ensureNotebookTables();
    const cid = normalizeChildId(childId);
    const id = parseInt(wordId, 10);
    if (!Number.isFinite(id) || id <= 0) return false;
    const res = await dbRun('DELETE FROM study_notebook_words WHERE id = ? AND child_id = ?', [id, cid]);
    return Number(res?.changes || 0) > 0;
}

async function recognizeHandwriting({
    childId = 'first', imageDataUrl, lang = 'ko', mode = 'write', targetWord = '', saveToWordbook = true
}) {
    await ensureNotebookTables();
    const cid = normalizeChildId(childId);
    const cleanLang = normalizeLang(lang);
    const cleanMode = normalizeMode(mode);
    const cleanTarget = String(targetWord || '').trim().slice(0, 30);

    const { mimeType, base64 } = parseImageDataUrl(imageDataUrl);
    const prompt = buildVisionPrompt({ lang: cleanLang, mode: cleanMode, targetWord: cleanTarget });

    const startedAt = Date.now();
    let engine = 'gemini';
    let fallbackUsed = false;
    let parsed = null;
    let geminiErr = '';

    try {
        parsed = await callGeminiVision({ mimeType, base64, prompt });
    } catch (err) {
        geminiErr = err?.message || 'gemini_failed';
        fallbackUsed = true;
        engine = 'ollama';
        try {
            parsed = await callOllamaVision({ base64, prompt });
        } catch (ollamaErr) {
            await recordRecognitionLog({
                childId: cid, lang: cleanLang, mode: cleanMode, engine: 'failed',
                readable: false, fallbackUsed: true, latencyMs: Date.now() - startedAt,
                errorMsg: `${geminiErr.slice(0, 50)} | ${String(ollamaErr?.message || 'ollama_failed').slice(0, 50)}`
            });
            throw new Error('지금은 AI 선생님이 잠깐 쉬고 있어요. 잠시 후 다시 눌러 주세요!');
        }
    }

    const latencyMs = Date.now() - startedAt;
    const normalized = normalizeVisionResult(parsed, { lang: cleanLang, mode: cleanMode, targetWord: cleanTarget });
    if (!normalized) {
        await recordRecognitionLog({
            childId: cid, lang: cleanLang, mode: cleanMode, engine,
            readable: false, fallbackUsed, latencyMs, errorMsg: 'empty_normalized_result'
        });
        throw new Error('글씨를 잘 알아보지 못했어요. 조금 더 크고 또렷하게 써 볼까요?');
    }

    await recordRecognitionLog({
        childId: cid, lang: cleanLang, mode: cleanMode, engine,
        recognizedText: normalized.text, readable: normalized.readable, fallbackUsed, latencyMs
    });

    let savedWord = null;
    if (saveToWordbook && normalized.readable && normalized.text) {
        savedWord = await saveNotebookWord({
            childId: cid, lang: cleanLang, mode: cleanMode, targetWord: cleanTarget, result: normalized, engine
        });
    }

    return { ...normalized, lang: cleanLang, mode: cleanMode, targetWord: cleanTarget, engine, fallbackUsed, latencyMs, savedWord };
}

async function getNotebookAdminSummary() {
    await ensureNotebookTables();
    const config = await getNotebookConfig();
    const today = getKstDateString(0);
    const weekAgo = getKstDateString(-6);
    const [todayRow, weekRow, fallbackRow, wordCountRow, recentLogs] = await Promise.all([
        dbGet(`SELECT COUNT(*) AS cnt FROM study_notebook_logs WHERE date(created_at) = ? AND error_msg = ''`, [today]),
        dbGet(`SELECT COUNT(*) AS cnt FROM study_notebook_logs WHERE date(created_at) >= ? AND error_msg = ''`, [weekAgo]),
        dbGet(`SELECT COUNT(*) AS cnt FROM study_notebook_logs WHERE date(created_at) >= ? AND fallback_used = 1`, [weekAgo]),
        dbGet(`SELECT COUNT(*) AS cnt FROM study_notebook_words`),
        dbAll(`SELECT id, child_id, lang, mode, engine, recognized_text, readable, fallback_used, latency_ms, error_msg, created_at FROM study_notebook_logs ORDER BY id DESC LIMIT 30`)
    ]);
    return {
        config,
        stats: {
            todayCount: Number(todayRow?.cnt || 0),
            weekCount: Number(weekRow?.cnt || 0),
            weekFallbackCount: Number(fallbackRow?.cnt || 0),
            totalSavedWords: Number(wordCountRow?.cnt || 0)
        },
        recentLogs: recentLogs.map((r) => ({
            id: r.id, childId: r.child_id, lang: r.lang, mode: r.mode, engine: r.engine,
            recognizedText: r.recognized_text || '', readable: Boolean(r.readable),
            fallbackUsed: Boolean(r.fallback_used), latencyMs: Number(r.latency_ms || 0),
            errorMsg: r.error_msg || '', createdAt: r.created_at
        }))
    };
}

module.exports = {
    ensureNotebookTables, getNotebookConfig, updateNotebookConfig, getTodayUsageCount,
    recognizeHandwriting, listNotebookWords, deleteNotebookWord, getNotebookAdminSummary
};
