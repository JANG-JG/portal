/**
 * 🌅 JG 포털 새벽 E4B 2트랙 자동 리포트 생성기 & 배치 스케줄러 (e4bReportGenerator.service.js)
 * - 04:40 KST: 미보강 스크랩 E4B 유의어/태그 보강
 * - 05:10 KST: 사용자별 데일리 1분 브리핑 사전 생성 (Gemma 4 E4B → E2B 폴백 → 규칙 폴백)
 * - 월 05:30 KST: 사용자별 주간 종합 리포트 사전 생성
 * - 07:30 KST / 월 08:00 KST: 수신 동의 사용자 텔레그램 자동 배달
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 11-3] 선별적 감사 로그
 */

const cron = require('node-cron');
const {
    OLLAMA_HOST,
    getChatModel,
    getGemma4bModel,
    ensureModelSlot,
    restoreResidentModel
} = require('../aiModelRouter.service');
const { recordAiAuditLog } = require('../aiAuditLog.service');
const {
    saveScheduledReport,
    getReportByPeriod,
    getLatestReport,
    markReportNotified,
    getUserReportPrefs
} = require('./knowledgeReportStore.service');
const {
    getKstDateInfo,
    listActivePortalUsers,
    aggregateSharedReportData,
    aggregateUserReportData,
    hasPersonalReportData
} = require('./reportDataAggregator.service');
const {
    cleanReportMarkdown,
    buildSharedReportPrompt,
    buildPersonalReportPrompt,
    buildFullReportPrompt,
    buildSharedRuleFallback,
    buildPersonalRuleFallback,
    buildRuleBasedFallback
} = require('./reportPromptBuilder.service');
const { runNightlyClipEnrichment } = require('./clipAiEnricher.service');
const { listAuthorizedTelegramRecipients } = require('../telegram/telegramAuth.service');
const { getAssistantBotToken, sendTelegramReply } = require('../telegram/telegramTransport.service');

let batchSchedulerStarted = false;

function escapeTgHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function extractHighlights(mdText) {
    const bullets = [];
    for (const line of String(mdText || '').split(/\r?\n/)) {
        const m = /^\s*[-*•]\s+(.+)$/.exec(line);
        if (m && m[1].trim()) {
            bullets.push(m[1].replace(/\*\*/g, '').trim().slice(0, 90));
            if (bullets.length >= 4) break;
        }
    }
    return bullets;
}

async function unloadModelFromVram(model) {
    if (!model || typeof fetch !== 'function') return;
    try {
        await fetch(new URL('/api/generate', OLLAMA_HOST).toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt: '', keep_alive: 0 }),
            signal: AbortSignal.timeout(8000)
        });
    } catch (_) {}
}

async function callOllamaReportModel(model, prompt, { timeoutMs = 120000, keepAlive = '2m', numCtx = 2048, numPredict = 550 } = {}) {
    const slot = await ensureModelSlot(model);
    if (slot && (slot.offline || slot.forcedFallback)) throw new Error('OLLAMA_OFFLINE');
    const url = new URL('/api/generate', OLLAMA_HOST).toString();
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model, prompt, stream: false, think: false, keep_alive: keepAlive,
            options: { num_ctx: numCtx, temperature: 0.2, num_predict: numPredict }
        }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw new Error(`OLLAMA_HTTP_${res.status}`);
    const data = await res.json();
    const text = cleanReportMarkdown(data.response || '');
    if (!text || text.length < 24) throw new Error('EMPTY_REPORT_OUTPUT');
    return text;
}

async function runWithModelFallback(prompt, { mode = 'fast', isWeekly = false, unloadAfter = false, numPredictOverride = null, fallbackFn } = {}) {
    const isPrecision = mode === 'precision';
    const numCtx = isPrecision ? (isWeekly ? 3072 : 2048) : 8192;
    const defaultPredict = isWeekly ? 850 : 520;
    const numPredict = numPredictOverride || defaultPredict;
    const precisionModel = getGemma4bModel();
    let modelUsed = isPrecision ? precisionModel : getChatModel();
    let status = 'ready';

    try {
        try {
            const text = await callOllamaReportModel(modelUsed, prompt, {
                timeoutMs: isPrecision ? (isWeekly ? 180000 : 120000) : 75000,
                keepAlive: isPrecision ? (unloadAfter ? 0 : '2m') : '24h',
                numCtx,
                numPredict
            });
            return { text, modelUsed, status };
        } catch (primaryErr) {
            console.warn(`⚠️ [ReportGen] 1차(${modelUsed}) 실패(${primaryErr.message}) → 폴백 시도`);
            if (isPrecision && primaryErr.message !== 'OLLAMA_OFFLINE') {
                try {
                    modelUsed = getChatModel();
                    const text = await callOllamaReportModel(modelUsed, prompt, {
                        timeoutMs: 75000, keepAlive: '24h', numCtx: 8192, numPredict
                    });
                    return { text, modelUsed, status: 'fallback_e2b' };
                } catch (fallbackErr) {
                    console.warn(`⚠️ [ReportGen] E2B 폴백 실패(${fallbackErr.message}) → 규칙 요약`);
                }
            }
            return {
                text: typeof fallbackFn === 'function' ? fallbackFn() : '',
                modelUsed: 'rule-fallback',
                status: 'fallback_rule'
            };
        }
    } finally {
        if (isPrecision && unloadAfter) {
            await restoreResidentModel(precisionModel);
        }
    }
}

async function generateReportForUser(user, reportType = 'daily', { force = false, mode = 'fast', unloadAfter = false, sharedBundle = null } = {}) {
    const safeType = reportType === 'weekly' ? 'weekly' : 'daily';
    const isWeekly = safeType === 'weekly';
    const safeMode = mode === 'precision' ? 'precision' : 'fast';
    const userId = user.username || 'admin';
    const dateInfo = sharedBundle?.sharedData?.dateInfo || getKstDateInfo();
    const periodKey = isWeekly ? dateInfo.weekKey : dateInfo.todayKst;

    if (!force) {
        const existing = await getReportByPeriod(userId, safeType, periodKey);
        if (existing && existing.status === 'ready') return { skipped: true, report: existing };
    }

    const startedAt = Date.now();
    const agg = await aggregateUserReportData(user, safeType, sharedBundle?.sharedData || null);
    const title = isWeekly
        ? `${dateInfo.weekKey} 주간 가족 종합 리포트`
        : `${dateInfo.todayKst} (${dateInfo.dayLabel}) 아침 1분 브리핑`;

    let summaryMd = '';
    let modelUsed = safeMode === 'precision' ? getGemma4bModel() : getChatModel();
    let status = 'ready';

    if (sharedBundle && sharedBundle.sharedMd) {
        // 🚀 가족 공용 1회 생성 재사용 경로 (새벽 배치 최적화)
        const hasPersonal = hasPersonalReportData(agg);
        if (!hasPersonal) {
            summaryMd = sharedBundle.sharedMd;
            modelUsed = `${sharedBundle.modelUsed} (공용공유)`;
            status = sharedBundle.status || 'ready';
        } else {
            const personalPrompt = buildPersonalReportPrompt(agg);
            if (!personalPrompt) {
                summaryMd = sharedBundle.sharedMd;
                modelUsed = `${sharedBundle.modelUsed} (공용공유)`;
                status = sharedBundle.status || 'ready';
            } else {
                const pRes = await runWithModelFallback(personalPrompt, {
                    mode: safeMode,
                    isWeekly,
                    unloadAfter,
                    numPredictOverride: isWeekly ? 520 : 260,
                    fallbackFn: () => buildPersonalRuleFallback(agg)
                });
                summaryMd = [sharedBundle.sharedMd, pRes.text].filter(Boolean).join('\n\n');
                modelUsed = pRes.modelUsed;
                status = pRes.status === 'ready' ? (sharedBundle.status || 'ready') : pRes.status;
            }
        }
    } else {
        // ⚡ 단건(수동 재생성 등) 1회 호출 경로
        const fullPrompt = buildFullReportPrompt(agg);
        const res = await runWithModelFallback(fullPrompt, {
            mode: safeMode,
            isWeekly,
            unloadAfter,
            fallbackFn: () => buildRuleBasedFallback(agg)
        });
        summaryMd = res.text;
        modelUsed = res.modelUsed;
        status = res.status;
    }

    const elapsedMs = Date.now() - startedAt;
    const saved = await saveScheduledReport({
        userId, reportType: safeType, periodKey, title, summaryMd,
        highlights: extractHighlights(summaryMd), modelUsed, elapsedMs, status
    });

    recordAiAuditLog({
        user,
        requestType: isWeekly ? 'report_weekly_e4b' : 'report_daily_e4b',
        routedMode: String(modelUsed).includes(getGemma4bModel()) ? 'gemma4b' : 'fast',
        model: modelUsed,
        toolsUsed: [`${safeType}_report`],
        prompt: `${title} (${userId})`,
        durationMs: elapsedMs,
        status: status === 'ready' ? 'SUCCESS' : status.toUpperCase()
    });

    return { skipped: false, report: saved };
}

async function runBatchReportGeneration(reportType = 'daily', { force = false } = {}) {
    const safeType = reportType === 'weekly' ? 'weekly' : 'daily';
    const isWeekly = safeType === 'weekly';
    const users = await listActivePortalUsers();
    const dateInfo = getKstDateInfo();
    const periodKey = isWeekly ? dateInfo.weekKey : dateInfo.todayKst;

    const targetUsers = [];
    let skipped = 0;
    for (const user of users) {
        const prefs = await getUserReportPrefs(user.username);
        if ((safeType === 'daily' && !prefs.dailyEnabled && !force) || (safeType === 'weekly' && !prefs.weeklyEnabled && !force)) {
            skipped += 1;
            continue;
        }
        if (!force) {
            const existing = await getReportByPeriod(user.username, safeType, periodKey);
            if (existing && existing.status === 'ready') {
                skipped += 1;
                continue;
            }
        }
        targetUsers.push(user);
    }

    if (!targetUsers.length) {
        return {
            reportType: safeType, totalUsers: users.length, generated: 0, skipped,
            message: `${isWeekly ? '주간' : '데일리'} 리포트 생성 대상 없음 (생략 ${skipped}건)`
        };
    }

    // 🚀 1) 가족 공용 섹션(날씨·뉴스·가족 일정/나들이·위키)을 정밀 E4B로 딱 1회만 생성
    const sharedData = await aggregateSharedReportData(safeType, targetUsers[0]?.weather_city || 'Seoul');
    const sharedPrompt = buildSharedReportPrompt(sharedData);
    const sharedRes = await runWithModelFallback(sharedPrompt, {
        mode: 'precision',
        isWeekly,
        unloadAfter: false,
        numPredictOverride: isWeekly ? 520 : 380,
        fallbackFn: () => buildSharedRuleFallback(sharedData)
    });
    const sharedBundle = {
        sharedData,
        sharedMd: sharedRes.text,
        modelUsed: sharedRes.modelUsed,
        status: sharedRes.status
    };

    // 🚀 2) 사용자별 개인 섹션만 선별 추가 (개인 데이터 없는 가족은 LLM 추가 호출 0회)
    let generated = 0;
    for (const user of targetUsers) {
        try {
            const res = await generateReportForUser(user, safeType, {
                force, mode: 'precision', unloadAfter: false, sharedBundle
            });
            if (res.skipped) skipped += 1;
            else generated += 1;
        } catch (err) {
            console.warn(`⚠️ [BatchReport] ${user.username}/${safeType} 생성 오류:`, err.message);
        }
    }
    if (generated > 0 || sharedRes.status === 'ready') await restoreResidentModel(getGemma4bModel());

    return {
        reportType: safeType, totalUsers: users.length, generated, skipped,
        message: `${isWeekly ? '주간' : '데일리'} 리포트 생성 완료 (신규 ${generated}건, 생략 ${skipped}건)`
    };
}

function formatReportForTelegram(report) {
    const baseUrl = (process.env.PORTAL_PUBLIC_URL || 'https://j-jg.cc').replace(/\/+$/, '');
    const icon = report.reportType === 'weekly' ? '📊' : '🌅';
    const body = escapeTgHtml(report.summaryMd || '')
        .replace(/^###\s+(.+)$/gm, '<b>$1</b>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    const trimmed = body.length > 3200 ? `${body.slice(0, 3200)}...` : body;
    return {
        text: `${icon} <b>${escapeTgHtml(report.title)}</b>\n\n${trimmed}`,
        replyMarkup: { inline_keyboard: [[{ text: '📱 포털에서 자세히 보기', url: `${baseUrl}/` }]] }
    };
}

async function deliverTelegramReports(reportType = 'daily') {
    const token = getAssistantBotToken();
    if (!token) return { sent: 0, message: '텔레그램 봇 토큰 미설정' };

    const safeType = reportType === 'weekly' ? 'weekly' : 'daily';
    const dateInfo = getKstDateInfo();
    const periodKey = safeType === 'weekly' ? dateInfo.weekKey : dateInfo.todayKst;
    const recipients = await listAuthorizedTelegramRecipients();
    let sent = 0;

    for (const r of recipients) {
        try {
            const userId = r.portalUsername || 'upt0731';
            const prefs = await getUserReportPrefs(userId);
            if ((safeType === 'daily' && !prefs.telegramDaily) || (safeType === 'weekly' && !prefs.telegramWeekly)) continue;

            let report = await getReportByPeriod(userId, safeType, periodKey);
            if (!report && safeType === 'weekly') {
                const latest = await getLatestReport(userId, 'weekly');
                if (latest && !latest.notifiedAt && latest.createdAt) {
                    const ageMs = Date.now() - new Date(String(latest.createdAt).replace(' ', 'T') + '+09:00').getTime();
                    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 36 * 3600 * 1000) report = latest;
                }
            }
            if (!report || report.notifiedAt) continue;

            const payload = formatReportForTelegram(report);
            await sendTelegramReply(token, r.chatId, payload.text, { replyMarkup: payload.replyMarkup });
            await markReportNotified(report.id, userId);
            sent += 1;
        } catch (err) {
            console.warn(`⚠️ [TelegramReport] ${r.portalUsername} 발송 실패:`, err.message);
        }
    }

    return { sent, message: `텔레그램 ${safeType === 'weekly' ? '주간' : '데일리'} 리포트 ${sent}건 발송` };
}

function initKnowledgeBatchScheduler() {
    if (batchSchedulerStarted) return;
    const isPrimary = !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';
    if (!isPrimary) return;
    batchSchedulerStarted = true;

    const tzOpt = { timezone: 'Asia/Seoul' };
    // 매일 새벽 04:20 KST: 개인 지식(메모·스크랩·위키) 시맨틱 벡터 증분 동기화
    cron.schedule('20 4 * * *', () => {
        const { syncAllSemanticEmbeddings } = require('./semanticIndex.service');
        syncAllSemanticEmbeddings({ force: false, maxUpdates: 250 })
            .catch((e) => console.warn('⚠️ [Cron:SemanticIndexSync]', e.message));
    }, tzOpt);
    cron.schedule('40 4 * * *', () => {
        runNightlyClipEnrichment(10).catch((e) => console.warn('⚠️ [Cron:NightlyClipEnrich]', e.message));
    }, tzOpt);
    cron.schedule('10 5 * * *', () => {
        runBatchReportGeneration('daily', { force: false }).catch((e) => console.warn('⚠️ [Cron:DailyE4B]', e.message));
    }, tzOpt);
    // 매주 일요일 22:30 KST: 주간 가족 종합 E4B 리포트 생성
    cron.schedule('30 22 * * 0', () => {
        runBatchReportGeneration('weekly', { force: false }).catch((e) => console.warn('⚠️ [Cron:WeeklySunE4B]', e.message));
    }, tzOpt);
    cron.schedule('30 7 * * *', () => {
        deliverTelegramReports('daily').catch((e) => console.warn('⚠️ [Cron:DailyTgPush]', e.message));
    }, tzOpt);
    cron.schedule('0 8 * * 1', () => {
        deliverTelegramReports('weekly').catch((e) => console.warn('⚠️ [Cron:WeeklyTgPush]', e.message));
    }, tzOpt);

    console.log('✅ 로컬 AI 지식 배치 스케줄러 가동 완료 (04:20 시맨틱색인 / 04:40 태그보강 / 05:10 데일리 / 일 22:30 주간 / 07:30·월 08:00 배달)');
}

module.exports = {
    generateReportForUser,
    runBatchReportGeneration,
    deliverTelegramReports,
    initKnowledgeBatchScheduler
};
