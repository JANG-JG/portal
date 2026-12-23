const express = require('express');
const router = express.Router();
const { assetDb } = require('../../services/db');
const {
    getKoreanStockName,
    enrichAssetsWithQuotes,
    getMarketCacheStatus,
    flushMarketCache
} = require('../../services/market.service');

const dbAll = (sql, params = []) => new Promise(r => assetDb.all(sql, params, (e, rows) => r(e ? [] : (rows || []))));
const dbGet = (sql, params = []) => new Promise(r => assetDb.get(sql, params, (e, row) => r(e ? null : row)));

// 1. 자산 관리 상세 요약 (실시간 시세 및 환율 반영)
router.get('/summary', async (req, res) => {
    try {
        const accounts = await dbAll('SELECT id, account_name, broker, note FROM accounts');
        const rawAssets = await dbAll('SELECT id, account_id, symbol, full_name, asset_type, quantity, avg_price, currency FROM assets WHERE quantity > 0 ORDER BY id DESC');
        const { enrichedAssets, exchangeRate } = await enrichAssetsWithQuotes(rawAssets);

        let totalUsd = 0;
        const accMap = {};
        accounts.forEach(a => { accMap[a.id] = { ...a, stockCount: 0, total: 0 }; });

        const formattedAssets = enrichedAssets.map(s => {
            const isUsd = (s.currency || '').toUpperCase() === 'USD';
            const curPrice = (typeof s.currentPrice === 'number' && s.currentPrice > 0) ? s.currentPrice : s.avg_price;
            const curVal = s.quantity * curPrice;
            const total = Math.round(isUsd ? (curVal * exchangeRate) : curVal);
            totalUsd += isUsd ? curVal : (curVal / exchangeRate);

            if (accMap[s.account_id]) {
                accMap[s.account_id].stockCount++;
                accMap[s.account_id].total += total;
            }

            return {
                id: s.id,
                symbol: s.symbol,
                koreanName: getKoreanStockName(s.symbol, s.full_name),
                asset_type: s.asset_type,
                quantity: s.quantity,
                formattedAvg: (isUsd ? '$' + Number(s.avg_price).toFixed(2) : '₩' + Math.round(s.avg_price).toLocaleString()),
                formattedTotal: '₩' + total.toLocaleString(),
                total
            };
        }).sort((a, b) => b.total - a.total);

        const totalKrw = Math.round(totalUsd * exchangeRate);
        const formattedAccounts = Object.values(accMap).map(a => ({
            ...a,
            totalFormatted: '₩' + Math.round(a.total).toLocaleString()
        }));

        res.json({
            success: true,
            totalKrw: '₩' + totalKrw.toLocaleString(),
            exchangeRate,
            cacheStatus: getMarketCacheStatus(),
            accounts: formattedAccounts,
            assets: formattedAssets
        });
    } catch (e) {
        res.status(500).json({ success: false, message: '자산 데이터 조회 실패: ' + e.message });
    }
});

// 2. 증권사 알림(웹훅) · OCR 판독 이력 · 배당금 요약 통합 조회
router.get('/events', async (req, res) => {
    try {
        const [webhookLogs, webhookStatRow, ocrLogs, ocrStatRow, dividends, allDivs] = await Promise.all([
            dbAll('SELECT id, sender, title, body, parsed_status, parsed_data, created_at FROM webhook_logs ORDER BY id DESC LIMIT 40'),
            dbGet(`SELECT COUNT(*) as total_count,
                          COALESCE(SUM(CASE WHEN parsed_status IN ('BUY','SELL','DIVIDEND','SUCCESS','TEST_SUCCESS') THEN 1 ELSE 0 END), 0) as ok_count,
                          COALESCE(SUM(CASE WHEN parsed_status IN ('UNPARSED','TEMPLATE_ERROR','AUTH_ERROR','ERROR','TEST_FAIL') THEN 1 ELSE 0 END), 0) as fail_count
                   FROM webhook_logs`),
            dbAll('SELECT id, scan_type, file_count, parsed_count, status, duration_ms, summary_json, created_at FROM ocr_logs ORDER BY id DESC LIMIT 30'),
            dbGet(`SELECT COUNT(*) as total_count,
                          COALESCE(SUM(CASE WHEN status IN ('completed','partial') THEN 1 ELSE 0 END), 0) as ok_count,
                          COALESCE(AVG(duration_ms), 0) as avg_ms
                   FROM ocr_logs`),
            dbAll(`SELECT d.id, d.symbol, d.dividend_date, d.net_amount, d.currency, d.exchange_rate, COALESCE(acc.account_name, '미지정') as account_name
                   FROM dividends d LEFT JOIN accounts acc ON d.account_id = acc.id
                   ORDER BY d.dividend_date DESC, d.id DESC LIMIT 15`),
            dbAll('SELECT dividend_date, net_amount, currency, COALESCE(exchange_rate, 1350) as rate FROM dividends')
        ]);

        const nowKst = new Date(Date.now() + 9 * 3600 * 1000);
        const curYear = nowKst.toISOString().slice(0, 4);
        const curMonth = nowKst.toISOString().slice(0, 7);
        let thisYearKrw = 0;
        let thisMonthKrw = 0;
        allDivs.forEach(d => {
            const krw = String(d.currency || 'KRW').toUpperCase() === 'USD'
                ? (Number(d.net_amount) || 0) * (Number(d.rate) > 100 ? Number(d.rate) : 1350)
                : (Number(d.net_amount) || 0);
            const dt = String(d.dividend_date || '');
            if (dt.startsWith(curYear)) thisYearKrw += krw;
            if (dt.startsWith(curMonth)) thisMonthKrw += krw;
        });

        res.json({
            success: true,
            webhookLogs,
            webhookStats: {
                totalCount: webhookStatRow ? webhookStatRow.total_count : 0,
                successCount: webhookStatRow ? webhookStatRow.ok_count : 0,
                failCount: webhookStatRow ? webhookStatRow.fail_count : 0
            },
            ocrLogs,
            ocrStats: {
                totalCount: ocrStatRow ? ocrStatRow.total_count : 0,
                successCount: ocrStatRow ? ocrStatRow.ok_count : 0,
                avgDurationMs: ocrStatRow ? Math.round(ocrStatRow.avg_ms) : 0
            },
            dividends: dividends.map(d => ({
                ...d,
                koreanName: getKoreanStockName(d.symbol, d.symbol)
            })),
            dividendStats: {
                totalCount: allDivs.length,
                thisYearKrw: Math.round(thisYearKrw),
                thisMonthKrw: Math.round(thisMonthKrw)
            },
            cacheStatus: getMarketCacheStatus()
        });
    } catch (e) {
        res.status(500).json({ success: false, message: '자산 이벤트 이력 조회 실패: ' + e.message });
    }
});

// 3. 시세 및 환율 메모리 캐시 강제 갱신
router.post('/refresh-quotes', async (req, res) => {
    try {
        const cacheStatus = await flushMarketCache();
        res.json({
            success: true,
            message: `실시간 시세 및 환율(₩${Math.round(cacheStatus.exchangeRate || 0).toLocaleString()}) 캐시가 즉시 갱신되었습니다.`,
            cacheStatus
        });
    } catch (e) {
        res.status(500).json({ success: false, message: '시세 캐시 갱신 실패: ' + e.message });
    }
});

// 4. AI 거시·포트폴리오 점검 실행 이력 및 설정 조회 (관리자 관제용)
router.get('/ai-checkup', async (req, res) => {
    try {
        const rawReports = await dbAll(`SELECT id, report_date, trigger_type, stance, overall_signal, summary_line,
                          market_ai_json, portfolio_local_json,
                          alert_sent, duration_ms, status, error_message, created_at
                   FROM ai_checkup_reports ORDER BY id DESC LIMIT 20`);

        const [statRow, settingRows, intelStatRow, alertStatRow, stockAlertLogs, snapshotStatRow, benchMetaRow, goalRows, divYieldRow, brokerProviders, brokerAccounts, brokerSyncStatRow, brokerSyncLogs] = await Promise.all([
            dbGet(`SELECT COUNT(*) as total_count,
                          COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) as ok_count,
                          COALESCE(AVG(duration_ms), 0) as avg_ms
                   FROM ai_checkup_reports`),
            dbAll('SELECT key, value FROM ai_checkup_settings'),
            dbGet('SELECT COUNT(*) as cached_count FROM stock_intel_cache WHERE ai_summary_json IS NOT NULL'),
            dbGet('SELECT COUNT(*) as active_count FROM stock_price_alerts WHERE enabled = 1'),
            dbAll('SELECT id, symbol, full_name, alert_type, trigger_summary, price_text, sent_telegram, created_at FROM stock_alert_logs ORDER BY id DESC LIMIT 10'),
            dbGet("SELECT COUNT(*) as snap_days, MAX(snapshot_date) as latest_date FROM portfolio_daily_snapshots WHERE account_scope = 'ALL'"),
            dbGet('SELECT COUNT(*) as sym_count FROM market_history_meta'),
            dbAll('SELECT key, target_krw, updated_at FROM portfolio_goals'),
            dbGet('SELECT COUNT(*) as cached_div_count FROM dividend_yield_cache'),
            dbAll('SELECT provider, key_masked, enabled, updated_at FROM broker_credentials ORDER BY provider ASC').catch(() => []),
            dbAll('SELECT id, account_name, broker, sync_mode, broker_provider, last_synced_at, last_sync_status FROM accounts ORDER BY id ASC').catch(() => []),
            dbGet(`SELECT COUNT(*) as total_count,
                          COALESCE(SUM(CASE WHEN status IN ('ok', 'success') THEN 1 ELSE 0 END), 0) as ok_count,
                          COALESCE(SUM(CASE WHEN status NOT IN ('ok', 'success', 'skipped') THEN 1 ELSE 0 END), 0) as err_count
                   FROM broker_sync_logs`).catch(() => ({})),
            dbAll('SELECT id, provider, account_name, trigger_type, status, changed_count, duration_ms, message, created_at FROM broker_sync_logs ORDER BY id DESC LIMIT 15').catch(() => [])
        ]);

        const reports = (rawReports || []).map((r) => {
            let mAi = {};
            let pLoc = {};
            try { mAi = JSON.parse(r.market_ai_json || '{}'); } catch (_) {}
            try { pLoc = JSON.parse(r.portfolio_local_json || '{}'); } catch (_) {}
            const cmt = pLoc.commentary || {};
            const failedAttempts = (mAi.attempts || []).filter((a) => a.status !== 'ok');
            const localErr = cmt.attemptLog && cmt.attemptLog.status !== 'ok' ? cmt.attemptLog : null;
            return {
                id: r.id,
                report_date: r.report_date,
                trigger_type: r.trigger_type,
                stance: r.stance,
                overall_signal: r.overall_signal,
                summary_line: r.summary_line,
                alert_sent: r.alert_sent,
                duration_ms: r.duration_ms,
                status: r.status,
                error_message: r.error_message,
                created_at: r.created_at,
                trace: {
                    marketModel: mAi.model || '-',
                    marketProvider: mAi.provider || '-',
                    marketReasoning: mAi.reasoning || '',
                    marketAttempts: mAi.attempts || [],
                    localModel: cmt.model || '-',
                    localProvider: cmt.provider || '-',
                    localReasoning: cmt.reasoning || '',
                    localAttemptLog: cmt.attemptLog || null,
                    hasFallbackOrError: failedAttempts.length > 0 || Boolean(localErr) || Boolean(r.error_message)
                }
            };
        });

        const settings = {};
        (settingRows || []).forEach((r) => {
            settings[r.key] = r.value;
        });

        // 로컬 Ollama 설치 모델 목록 조회 (실패 시 기본 목록 폴백)
        const defaultLocalModels = ['gemma4:e2b-it-qat', 'exaone4:opt', 'qwen3:4b', 'gemma3:1b'];
        let localModels = [...defaultLocalModels];
        const ollamaHost = (process.env.OLLAMA_HOST || '').trim();
        if (ollamaHost && typeof fetch === 'function') {
            try {
                const tagRes = await fetch(new URL('/api/tags', ollamaHost), { signal: AbortSignal.timeout(2000) });
                if (tagRes.ok) {
                    const tagJson = await tagRes.json();
                    const fetched = (tagJson.models || []).map((m) => m.name || m.model).filter(Boolean);
                    if (fetched.length > 0) {
                        localModels = Array.from(new Set([...fetched, ...defaultLocalModels]));
                    }
                }
            } catch (_) {}
        }

        res.json({
            success: true,
            stats: {
                totalCount: statRow?.total_count || 0,
                okCount: statRow?.ok_count || 0,
                avgDurationMs: Math.round(statRow?.avg_ms || 0)
            },
            stockIntel: {
                cachedAiCount: intelStatRow?.cached_count || 0,
                activeAlertCount: alertStatRow?.active_count || 0,
                alertLogs: stockAlertLogs || []
            },
            historySnapshot: {
                snapshotDays: snapshotStatRow?.snap_days || 0,
                latestDate: snapshotStatRow?.latest_date || '-',
                cachedSymbolCount: benchMetaRow?.sym_count || 0
            },
            goalTracker: {
                goalsCount: (goalRows || []).length,
                cachedDividendSymbols: divYieldRow?.cached_div_count || 0
            },
            brokerSync: {
                providers: brokerProviders || [],
                accounts: brokerAccounts || [],
                stats: {
                    totalCount: brokerSyncStatRow?.total_count || 0,
                    okCount: brokerSyncStatRow?.ok_count || 0,
                    errCount: brokerSyncStatRow?.err_count || 0
                },
                logs: brokerSyncLogs || []
            },
            supportedGeminiModels: [
                'gemini-4-hydrogen',
                'gemini-3.5-flash-lite',
                'gemini-3.8-flash',
                'gemini-4-neon'
            ],
            localModels,
            settings: {
                stance: settings.stance || 'long_term',
                scheduleEnabled: settings.schedule_enabled !== 'false',
                telegramReportEnabled: settings.telegram_report_enabled !== 'false',
                shockAlertEnabled: settings.shock_alert_enabled !== 'false',
                geminiModel: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-neon'].includes(settings.gemini_model)
                    ? settings.gemini_model
                    : '',
                localModel: settings.local_model || '',
                aiProvider: ['local_first', 'local_only', 'gemini_first'].includes(settings.ai_provider)
                    ? settings.ai_provider
                    : 'local_first'
            },
            reports
        });
    } catch (e) {
        res.status(500).json({ success: false, message: 'AI 점검 이력 조회 실패' });
    }
});

// 5. AI 점검 스케줄·급변동 알림·모델 On/Off 제어 (관리자 관제용)
router.put('/ai-checkup/settings', async (req, res) => {
    try {
        const body = req.body || {};
        const MODEL_RE = /^[A-Za-z0-9._:\/-]{0,80}$/;
        if ((body.geminiModel !== undefined && !MODEL_RE.test(String(body.geminiModel).trim())) ||
            (body.localModel !== undefined && !MODEL_RE.test(String(body.localModel).trim()))) {
            return res.status(400).json({ success: false, message: '모델명은 영문/숫자/.:_-/ 만 사용할 수 있습니다.' });
        }

        const dbRun = (sql, params = []) => new Promise((resolve, reject) => {
            assetDb.run(sql, params, (err) => (err ? reject(err) : resolve(true)));
        });

        const upsertSql = `
            INSERT INTO ai_checkup_settings (key, value, updated_at)
            VALUES (?, ?, datetime('now', 'localtime'))
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = datetime('now', 'localtime')
        `;

        if (typeof body.scheduleEnabled === 'boolean') {
            await dbRun(upsertSql, ['schedule_enabled', body.scheduleEnabled ? 'true' : 'false']);
        }
        if (typeof body.telegramReportEnabled === 'boolean') {
            await dbRun(upsertSql, ['telegram_report_enabled', body.telegramReportEnabled ? 'true' : 'false']);
        }
        if (typeof body.shockAlertEnabled === 'boolean') {
            await dbRun(upsertSql, ['shock_alert_enabled', body.shockAlertEnabled ? 'true' : 'false']);
        }
        if (['long_term', 'balanced', 'active'].includes(body.stance)) {
            await dbRun(upsertSql, ['stance', body.stance]);
        }
        if (typeof body.geminiModel === 'string') {
            await dbRun(upsertSql, ['gemini_model', body.geminiModel.trim()]);
        }
        if (typeof body.localModel === 'string') {
            await dbRun(upsertSql, ['local_model', body.localModel.trim()]);
        }
        if (['local_first', 'local_only', 'gemini_first'].includes(body.aiProvider)) {
            await dbRun(upsertSql, ['ai_provider', body.aiProvider]);
        }

        res.json({ success: true, message: '자산 AI 점검 설정이 저장되었습니다.' });
    } catch (e) {
        res.status(500).json({ success: false, message: 'AI 점검 설정 저장 실패' });
    }
});

module.exports = router;
