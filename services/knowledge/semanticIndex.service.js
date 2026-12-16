/**
 * 🧭 JG 포털 개인 지식 시맨틱 벡터 색인·검색 엔진 (semanticIndex.service.js)
 * - 대상: 개인 암호화 메모(memo), 개인 스크랩함(clip), 가족 위키(wiki)
 * - 보안 원칙:
 *   1) knowledge_embeddings 테이블에는 평문 본문을 절대 저장하지 않음 (해시 + 정규화 벡터 BLOB만 저장)
 *   2) 모든 개인 데이터(memo/clip)는 owner_user_id로 100% 격리, wiki는 hasWiki 권한 확인 후 조회
 *   3) 조회 결과 본문은 원본 테이블에서 실시간 복호화·하이드레이션
 * - [규칙 3] 500줄 이하 모듈화 | [규칙 11-3] 선별적 감사 로그
 */

const crypto = require('crypto');
const http = require('http');
const { portalDb, wikiDb } = require('../db');
const { ADMIN_USERS, WIKI_BASE_URL, INTERNAL_API_SECRET } = require('../../config/constants');
const { isServiceAllowed } = require('../moduleRegistry.service');
const { decryptMemoText } = require('../crypto.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const {
    resolveEmbedModel,
    embedText,
    getCachedEmbedModelName,
    vectorToBlob,
    dotProductBlob,
    stripMarkup
} = require('./semanticEmbeddingClient.service');

const SHARED_OWNER = '__shared__';
let schemaReady = false;
let syncInProgress = false;
const singleDocQueue = new Set();

const dbRun = (sql, params = []) => new Promise((resolve, reject) => {
    if (!portalDb) return reject(new Error('portalDb unavailable'));
    portalDb.run(sql, params, function (err) { return err ? reject(err) : resolve({ changes: this.changes, lastID: this.lastID }); });
});
const dbAll = (sql, params = []) => new Promise((resolve, reject) => {
    if (!portalDb) return resolve([]);
    portalDb.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
});
const dbGet = (sql, params = []) => new Promise((resolve, reject) => {
    if (!portalDb) return resolve(null);
    portalDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
});

async function ensureSemanticSchema() {
    if (schemaReady) return;
    await dbRun(`CREATE TABLE IF NOT EXISTS knowledge_embeddings (
        source_type TEXT NOT NULL, source_id TEXT NOT NULL, owner_user_id TEXT NOT NULL,
        content_hash TEXT NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL,
        vector_blob BLOB NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (source_type, source_id, owner_user_id)
    )`);
    await dbRun(`CREATE INDEX IF NOT EXISTS idx_ke_owner_type ON knowledge_embeddings(owner_user_id, source_type, model)`);
    await dbRun(`CREATE INDEX IF NOT EXISTS idx_ke_updated ON knowledge_embeddings(updated_at DESC)`);
    schemaReady = true;
}

const sha256 = (text) => crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 32);
const safeDecryptMemo = (text, userId) => { try { return decryptMemoText(text, userId) || ''; } catch (_) { return ''; } };

function resolveAccess(user) {
    const userId = user?.username || 'admin';
    const isAdmin = Boolean(user?.role === 'admin' || ADMIN_USERS.has(userId));
    return { userId, isAdmin, ownerIds: isAdmin && userId !== 'admin' ? [userId, 'admin'] : [userId], hasWiki: isAdmin || isServiceAllowed(user, 'wiki') };
}

function fetchWikiPagesFromRemote(timeoutMs = 3000) {
    return new Promise((resolve) => {
        if (!WIKI_BASE_URL) return resolve(null);
        const req = http.get(`${WIKI_BASE_URL}/api/wiki/pages?limit=150`, {
            timeout: timeoutMs,
            headers: INTERNAL_API_SECRET ? { 'X-Internal-Secret': INTERNAL_API_SECRET } : {}
        }, (res) => {
            if (res.statusCode < 200 || res.statusCode >= 300) return resolve(null);
            let raw = '';
            res.on('data', (c) => { raw += c; });
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(raw);
                    const list = Array.isArray(parsed) ? parsed : (parsed.pages || parsed.items || null);
                    resolve(Array.isArray(list) ? list : null);
                } catch (_) {
                    resolve(null);
                }
            });
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { req.destroy(); resolve(null); });
    });
}

function fetchWikiPagesFromLocalDb() {
    return new Promise((resolve) => {
        if (!wikiDb) return resolve([]);
        wikiDb.all(
            'SELECT id, slug, title, category, content_md, updated_at FROM wiki_pages ORDER BY updated_at DESC LIMIT 200',
            [],
            (err, rows) => resolve(err || !rows ? [] : rows)
        );
    });
}

async function collectIndexableDocs() {
    const docs = [];

    // 1. 개인 암호화 메모 (메모리 내에서만 복호화해 임베딩 생성, 평문 비저장)
    const memos = await dbAll(
        'SELECT id, user_id, title, content, category FROM user_memos ORDER BY updated_at DESC LIMIT 300'
    );
    for (const m of memos) {
        const title = stripMarkup(safeDecryptMemo(m.title, m.user_id));
        const content = stripMarkup(safeDecryptMemo(m.content, m.user_id));
        const combined = `[메모/${m.category || '일반'}] ${title}\n${content}`.trim();
        if (combined.length < 6) continue;
        docs.push({
            sourceType: 'memo',
            sourceId: String(m.id),
            ownerUserId: String(m.user_id || 'admin'),
            text: combined.slice(0, 1500)
        });
    }

    // 2. 개인 스크랩함
    const clips = await dbAll(
        'SELECT id, user_id, title, ai_summary, ai_tags, ai_category, snippet, body_text FROM user_saved_clips ORDER BY created_at DESC LIMIT 300'
    ).catch(() => []);
    for (const c of clips) {
        let tagsStr = '';
        try {
            const arr = JSON.parse(c.ai_tags || '[]');
            if (Array.isArray(arr) && arr.length) tagsStr = arr.join(', ');
        } catch (_) {}
        const combined = [
            `[스크랩/${c.ai_category || '기타'}] ${stripMarkup(c.title)}`,
            tagsStr ? `태그: ${tagsStr}` : '',
            stripMarkup(c.ai_summary || c.snippet || ''),
            stripMarkup(c.body_text || '').slice(0, 800)
        ].filter(Boolean).join('\n');
        if (combined.length < 6) continue;
        docs.push({
            sourceType: 'clip',
            sourceId: String(c.id),
            ownerUserId: String(c.user_id || 'admin'),
            text: combined.slice(0, 1500)
        });
    }

    // 3. 가족 위키 (공유)
    let wikiRows = await fetchWikiPagesFromRemote(2500);
    if (!wikiRows || wikiRows.length === 0) {
        wikiRows = await fetchWikiPagesFromLocalDb();
    }
    for (const w of wikiRows || []) {
        const sid = String(w.slug || w.id || '');
        if (!sid) continue;
        const body = stripMarkup(w.content_md || w.content || w.excerpt || '').slice(0, 1100);
        const combined = `[가족위키/${w.category || '생활'}] ${stripMarkup(w.title)}\n${body}`.trim();
        if (combined.length < 6) continue;
        docs.push({
            sourceType: 'wiki',
            sourceId: sid,
            ownerUserId: SHARED_OWNER,
            text: combined.slice(0, 1500)
        });
    }

    return docs;
}

async function upsertDocEmbedding(doc, model) {
    const hash = sha256(doc.text);
    const existing = await dbGet(
        'SELECT content_hash, model FROM knowledge_embeddings WHERE source_type = ? AND source_id = ? AND owner_user_id = ?',
        [doc.sourceType, doc.sourceId, doc.ownerUserId]
    );
    if (existing && existing.content_hash === hash && existing.model === model) {
        return { skipped: true };
    }
    const emb = await embedText(doc.text, { isQuery: false, timeoutMs: 8000, model });
    if (!emb) return { failed: true };

    await dbRun(
        `INSERT INTO knowledge_embeddings (source_type, source_id, owner_user_id, content_hash, model, dims, vector_blob, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_type, source_id, owner_user_id) DO UPDATE SET
           content_hash = excluded.content_hash,
           model = excluded.model,
           dims = excluded.dims,
           vector_blob = excluded.vector_blob,
           updated_at = excluded.updated_at`,
        [doc.sourceType, doc.sourceId, doc.ownerUserId, hash, emb.model, emb.dims, vectorToBlob(emb.vector), Date.now()]
    );
    return { updated: true };
}

/**
 * 🔄 전체 개인 지식 시맨틱 색인 증분 동기화
 */
async function syncAllSemanticEmbeddings({ force = false, maxUpdates = 250 } = {}) {
    if (syncInProgress) {
        return { skipped: true, message: '시맨틱 색인 동기화가 이미 진행 중입니다.' };
    }
    syncInProgress = true;
    const startedAt = Date.now();
    try {
        await ensureSemanticSchema();
        const model = await resolveEmbedModel(true);
        if (!model) {
            return { skipped: true, message: '설치된 Ollama 임베딩 모델이 없어 색인을 건너뛰었습니다.' };
        }

        const docs = await collectIndexableDocs();
        const activeKeys = new Set(docs.map((d) => `${d.sourceType}|${d.sourceId}|${d.ownerUserId}`));

        let updated = 0;
        let skipped = 0;
        let failed = 0;

        for (const doc of docs) {
            if (updated >= maxUpdates) break;
            if (force) {
                await dbRun(
                    'DELETE FROM knowledge_embeddings WHERE source_type = ? AND source_id = ? AND owner_user_id = ?',
                    [doc.sourceType, doc.sourceId, doc.ownerUserId]
                ).catch(() => {});
            }
            const r = await upsertDocEmbedding(doc, model);
            if (r.updated) updated += 1;
            else if (r.skipped) skipped += 1;
            else failed += 1;
        }

        // 삭제된 원본 문서의 고아 벡터 정리
        const existingRows = await dbAll('SELECT source_type, source_id, owner_user_id FROM knowledge_embeddings');
        let pruned = 0;
        for (const row of existingRows) {
            const key = `${row.source_type}|${row.source_id}|${row.owner_user_id}`;
            if (!activeKeys.has(key)) {
                await dbRun(
                    'DELETE FROM knowledge_embeddings WHERE source_type = ? AND source_id = ? AND owner_user_id = ?',
                    [row.source_type, row.source_id, row.owner_user_id]
                );
                pruned += 1;
            }
        }

        const durationMs = Date.now() - startedAt;
        const msg = `시맨틱 색인 완료 (${model}: 갱신 ${updated}건, 유지 ${skipped}건, 정리 ${pruned}건${failed ? `, 실패 ${failed}건` : ''})`;

        if (updated > 0 || pruned > 0 || failed > 0) {
            recordAiAuditLog({
                userId: 'system',
                model,
                mode: 'semantic_index',
                status: failed > 0 && updated === 0 ? 'error' : 'ok',
                durationMs,
                toolsUsed: ['semantic_index_sync'],
                promptSummary: `개인 지식 시맨틱 색인 (${docs.length}건 대상)`,
                responseSummary: msg
            });
        }
        return { success: true, model, totalDocs: docs.length, updated, skipped, pruned, failed, durationMs, message: msg };
    } finally {
        syncInProgress = false;
    }
}

async function removeSemanticEmbedding(sourceType, sourceId, ownerUserId) {
    try {
        await ensureSemanticSchema();
        await dbRun(
            'DELETE FROM knowledge_embeddings WHERE source_type = ? AND source_id = ? AND owner_user_id = ?',
            [String(sourceType), String(sourceId), String(ownerUserId)]
        );
    } catch (_) {}
}

function queueSingleDocIndex(sourceType, sourceId, ownerUserId) {
    const key = `${sourceType}:${sourceId}:${ownerUserId}`;
    if (singleDocQueue.has(key)) return;
    singleDocQueue.add(key);

    setImmediate(async () => {
        try {
            await ensureSemanticSchema();
            const model = await resolveEmbedModel();
            if (!model) return;

            let doc = null;
            if (sourceType === 'memo') {
                const m = await dbGet(
                    'SELECT id, user_id, title, content, category FROM user_memos WHERE id = ? AND user_id = ?',
                    [sourceId, ownerUserId]
                );
                if (m) {
                    const title = stripMarkup(safeDecryptMemo(m.title, m.user_id));
                    const content = stripMarkup(safeDecryptMemo(m.content, m.user_id));
                    const text = `[메모/${m.category || '일반'}] ${title}\n${content}`.trim();
                    if (text.length >= 6) {
                        doc = { sourceType: 'memo', sourceId: String(m.id), ownerUserId: String(m.user_id), text: text.slice(0, 1500) };
                    }
                }
            } else if (sourceType === 'clip') {
                const c = await dbGet(
                    'SELECT id, user_id, title, ai_summary, ai_tags, ai_category, snippet, body_text FROM user_saved_clips WHERE id = ? AND user_id = ?',
                    [sourceId, ownerUserId]
                );
                if (c) {
                    let tagsStr = '';
                    try {
                        const arr = JSON.parse(c.ai_tags || '[]');
                        if (Array.isArray(arr) && arr.length) tagsStr = arr.join(', ');
                    } catch (_) {}
                    const text = [
                        `[스크랩/${c.ai_category || '기타'}] ${stripMarkup(c.title)}`,
                        tagsStr ? `태그: ${tagsStr}` : '',
                        stripMarkup(c.ai_summary || c.snippet || ''),
                        stripMarkup(c.body_text || '').slice(0, 800)
                    ].filter(Boolean).join('\n');
                    if (text.length >= 6) {
                        doc = { sourceType: 'clip', sourceId: String(c.id), ownerUserId: String(c.user_id), text: text.slice(0, 1500) };
                    }
                }
            }
            if (doc) await upsertDocEmbedding(doc, model);
        } catch (_) {
            // 비동기 단건 색인 실패는 서비스 흐름에 영향 없음
        } finally {
            singleDocQueue.delete(key);
        }
    });
}

async function hydrateSemanticHits(scoredHits, access) {
    if (!scoredHits.length) return [];
    const results = [];

    for (const hit of scoredHits) {
        if (hit.sourceType === 'memo') {
            const r = await dbGet(
                'SELECT id, user_id, title, content, category, is_pinned, updated_at FROM user_memos WHERE id = ? AND user_id = ?',
                [hit.sourceId, hit.ownerUserId]
            );
            if (!r) continue;
            const decTitle = stripMarkup(safeDecryptMemo(r.title, r.user_id)) || '(제목 없음)';
            const decContent = stripMarkup(safeDecryptMemo(r.content, r.user_id));
            results.push({
                sourceType: 'memo',
                id: r.id,
                source: '개인 메모',
                title: decTitle.slice(0, 70),
                snippet: decContent.slice(0, 160),
                content: decContent,
                category: r.category || '일반',
                is_pinned: r.is_pinned,
                updated_at: r.updated_at,
                url: `/memo?id=${r.id}`,
                similarity: Number(hit.similarity.toFixed(4))
            });
        } else if (hit.sourceType === 'clip') {
            const r = await dbGet(
                'SELECT id, user_id, url, title, snippet, ai_summary, ai_tags, ai_category, site_name, thumbnail_url, created_at FROM user_saved_clips WHERE id = ? AND user_id = ?',
                [hit.sourceId, hit.ownerUserId]
            );
            if (!r) continue;
            let tags = [];
            try { tags = JSON.parse(r.ai_tags || '[]'); } catch (_) {}
            results.push({
                sourceType: 'clip',
                id: r.id,
                source: '내 스크랩함',
                title: stripMarkup(r.title).slice(0, 80),
                snippet: stripMarkup(r.ai_summary || r.snippet || '').slice(0, 180),
                url: r.url || '/search',
                site_name: r.site_name || '',
                thumbnail_url: r.thumbnail_url || null,
                ai_category: r.ai_category || '기타',
                ai_tags: tags,
                created_at: r.created_at,
                similarity: Number(hit.similarity.toFixed(4))
            });
        } else if (hit.sourceType === 'wiki' && access.hasWiki) {
            const row = await new Promise((resolve) => {
                if (!wikiDb) return resolve(null);
                wikiDb.get(
                    'SELECT id, slug, title, category, content_md, updated_at FROM wiki_pages WHERE slug = ? OR CAST(id AS TEXT) = ? LIMIT 1',
                    [hit.sourceId, hit.sourceId],
                    (err, r) => resolve(err ? null : r)
                );
            });
            if (!row) continue;
            const excerpt = stripMarkup(row.content_md || '').slice(0, 160);
            results.push({
                sourceType: 'wiki',
                id: row.id,
                slug: row.slug,
                source: '가족 위키',
                title: stripMarkup(row.title).slice(0, 80),
                snippet: excerpt,
                category: row.category || '생활',
                updated_at: row.updated_at,
                url: row.slug ? `https://wiki.j-jg.cc/page/${encodeURIComponent(row.slug)}` : 'https://wiki.j-jg.cc',
                similarity: Number(hit.similarity.toFixed(4))
            });
        }
    }
    return results;
}

/**
 * 🔎 개인 지식 시맨틱 검색 (RBAC 강제 격리 + 코사인 유사도)
 */
async function searchSemanticKnowledge({
    user,
    query,
    sourceTypes = ['memo', 'clip', 'wiki'],
    limit = 6,
    minScore = 0.25,
    timeoutMs = 2500
} = {}) {
    const cleanQuery = String(query || '').trim();
    if (cleanQuery.length < 2) return [];

    await ensureSemanticSchema();
    const qEmb = await embedText(cleanQuery, { isQuery: true, timeoutMs });
    if (!qEmb) return [];

    const access = resolveAccess(user);
    const allowedOwners = [...access.ownerIds];
    if (access.hasWiki && sourceTypes.includes('wiki')) {
        allowedOwners.push(SHARED_OWNER);
    }

    const typePlaceholders = sourceTypes.map(() => '?').join(',');
    const ownerPlaceholders = allowedOwners.map(() => '?').join(',');
    const rows = await dbAll(
        `SELECT source_type, source_id, owner_user_id, dims, vector_blob
         FROM knowledge_embeddings
         WHERE model = ? AND source_type IN (${typePlaceholders}) AND owner_user_id IN (${ownerPlaceholders})`,
        [qEmb.model, ...sourceTypes, ...allowedOwners]
    );
    if (!rows.length) return [];

    const scored = [];
    for (const r of rows) {
        if (r.source_type === 'wiki' && !access.hasWiki) continue;
        if (r.source_type !== 'wiki' && !access.ownerIds.includes(r.owner_user_id)) continue;
        const sim = dotProductBlob(qEmb.vector, r.vector_blob, r.dims);
        if (sim >= minScore) {
            scored.push({
                sourceType: r.source_type,
                sourceId: r.source_id,
                ownerUserId: r.owner_user_id,
                similarity: sim
            });
        }
    }
    scored.sort((a, b) => b.similarity - a.similarity);
    return hydrateSemanticHits(scored.slice(0, limit), access);
}

async function getSemanticIndexStats() {
    const empty = { activeModel: getCachedEmbedModelName() || null, indexedModel: null, totalVectors: 0, bySource: { memo: 0, clip: 0, wiki: 0 }, lastUpdatedAt: null, syncRunning: syncInProgress };
    try {
        await ensureSemanticSchema();
        const rows = await dbAll('SELECT source_type, model, COUNT(*) AS cnt, MAX(updated_at) AS last_updated FROM knowledge_embeddings GROUP BY source_type, model');
        const bySource = { memo: 0, clip: 0, wiki: 0 };
        let totalVectors = 0, lastUpdatedAt = null, indexedModel = null;
        for (const r of rows) {
            const cnt = Number(r.cnt || 0);
            totalVectors += cnt;
            if (bySource[r.source_type] !== undefined) bySource[r.source_type] += cnt;
            if (!indexedModel && r.model) indexedModel = r.model;
            if (r.last_updated && (!lastUpdatedAt || r.last_updated > lastUpdatedAt)) lastUpdatedAt = r.last_updated;
        }
        return {
            activeModel: getCachedEmbedModelName() || indexedModel || null,
            indexedModel, totalVectors, bySource, syncRunning: syncInProgress,
            lastUpdatedAt: lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) : null
        };
    } catch (_) {
        return empty;
    }
}

module.exports = {
    ensureSemanticSchema,
    syncAllSemanticEmbeddings,
    removeSemanticEmbedding,
    queueSingleDocIndex,
    searchSemanticKnowledge,
    getSemanticIndexStats
};
