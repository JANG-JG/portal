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
    ensureModelSlot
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
    aggregateUserReportData
} = require('./reportDataAggregator.service');
const { runNightlyClipEnrichment } = require('./clipAiEnricher.service');
const { listAuthorizedTelegramRecipients } = require('../telegram/telegramAuth.service');
const { getAssistantBotToken, sendTelegramReply } = require('../telegram/telegramTransport.service');

let batchSchedulerStarted = false;

function stripThinkTags(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^[\s\S]*?<\/think>/i, '')
        .replace(/<think>[\s\S]*$/i, '')
        .trim();
}

function escapeTgHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function formatContextForPrompt(agg) {
    const lines = [];
    const {
        dateInfo, news, clips, calendar, pastCalendar,
        bloodToday, bloodWeekly, assetSummary, wikiSummary, memos, outings
    } = agg;
    lines.push(`[기준일] ${dateInfo.todayKst} (${dateInfo.dayLabel}요일) / 주차: ${dateInfo.weekKey}`);

    if (news.length) {
        lines.push('\n[주요 뉴스]');
        news.slice(0, 6).forEach((n, idx) => {
            const title = n.title || n.headline || '';
            const sum = n.summary ? ` - ${String(n.summary).slice(0, 90)}` : '';
            if (title) lines.push(`${idx + 1}. ${title}${sum}`);
        });
    }

    if (bloodToday && bloodToday.available) {
        lines.push(`\n[건강·복약 현황] 최근 혈압 ${bloodToday.systolic}/${bloodToday.diastolic} (${bloodToday.grade?.name || ''}), 오늘 약 복용: ${bloodToday.isTodayMedTaken ? '완료' : '미완료'}`);
    }
    if (bloodWeekly) {
        if (bloodWeekly.measureCount > 0 || bloodWeekly.medDays > 0) {
            const bpStr = bloodWeekly.measureCount > 0
                ? `혈압 측정 ${bloodWeekly.measureCount}회(평균 ${bloodWeekly.avgSys}/${bloodWeekly.avgDia}, 맥박 ${bloodWeekly.avgPulse || '-'})`
                : '혈압 측정 없음';
            lines.push(`[최근 7일 건강 통계] ${bpStr}, 약 복용 확인 ${bloodWeekly.medDays}/7일`);
        }
        if (Array.isArray(bloodWeekly.upcomingHospitals) && bloodWeekly.upcomingHospitals.length) {
            lines.push('[향후 7일 병원 일정]');
            bloodWeekly.upcomingHospitals.forEach((h) => {
                lines.push(`- ${h.date} ${h.name}${h.department ? ` (${h.department})` : ''}${h.target ? ` [${h.target}]` : ''}`);
            });
        }
        if (Array.isArray(bloodWeekly.childFevers) && bloodWeekly.childFevers.length) {
            lines.push('[최근 7일 아이 체온·해열 기록]');
            bloodWeekly.childFevers.forEach((f) => {
                lines.push(`- ${f.childLabel}: 기록 ${f.count}건${f.maxTemp ? `, 최고 ${f.maxTemp}℃` : ''}`);
            });
        }
    }

    if (assetSummary && assetSummary.available) {
        lines.push(`\n[자산 현황] 총 평가액 약 ${assetSummary.totalFormatted || assetSummary.totalValue || '-'}, 보유 종목 ${assetSummary.count || 0}건`);
    }

    if (outings && (outings.visits?.length || outings.trips?.length)) {
        lines.push('\n[가족 나들이·여행]');
        (outings.visits || []).forEach((v) => {
            lines.push(`- 방문(${v.date}): ${v.place}${v.region ? ` (${v.region})` : ''}${v.comment ? ` - ${v.comment}` : ''}`);
        });
        (outings.trips || []).forEach((t) => {
            lines.push(`- 예정 여행(${t.startDate}~${t.endDate}): ${t.title} [${t.tripType}${t.region ? `, ${t.region}` : ''}]`);
        });
    }

    if (pastCalendar && Array.isArray(pastCalendar.events) && pastCalendar.events.length) {
        lines.push('\n[지난 7일 가족·개인 일정]');
        pastCalendar.events.slice(0, 6).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim());
        });
    }

    if (calendar && Array.isArray(calendar.events) && calendar.events.length) {
        lines.push('\n[다가오는 일정]');
        calendar.events.slice(0, 8).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.event_time ? ev.event_time.slice(0, 5) : ''} ${ev.title || ''}`.trim());
        });
    }

    if (Array.isArray(memos) && memos.length) {
        lines.push('\n[이번 주 메모]');
        memos.slice(0, 5).forEach((m) => {
            const label = m.title ? `${m.title}: ` : '';
            lines.push(`- ${label}${m.content}`);
        });
    }

    if (clips.length) {
        lines.push('\n[최근 내 스크랩]');
        clips.slice(0, 6).forEach((c, idx) => {
            const tags = Array.isArray(c.ai_tags) && c.ai_tags.length ? ` (${c.ai_tags.slice(0, 3).join(', ')})` : '';
            const sum = c.ai_summary || c.snippet || '';
            lines.push(`${idx + 1}. [${c.ai_category || '기타'}] ${c.title}${tags}${sum ? `: ${sum.slice(0, 90)}` : ''}`);
        });
    }

    if (wikiSummary && Array.isArray(wikiSummary.recentDocs) && wikiSummary.recentDocs.length) {
        lines.push('\n[최근 가족 위키 문서]');
        wikiSummary.recentDocs.slice(0, 4).forEach((d) => {
            lines.push(`- ${d.title || ''} (${d.category || '일반'})`);
        });
    }

    return lines.join('\n');
}

function buildReportPrompt(agg) {
    const contextText = formatContextForPrompt(agg);
    const isWeekly = agg.reportType === 'weekly';

    if (isWeekly) {
        return [
            '당신은 가족 전용 로컬 AI 생활 비서입니다. 주어진 실제 데이터만 근거로 따뜻한 한국어 주간 가족 종합 리포트를 작성하세요.',
            '절대 없는 사실을 지어내지 말고, 데이터가 비어 있는 항목은 생략하세요.',
            '다음 마크다운 구조(최대 1,100자 이내, 간결하고 실용적으로)로 작성하세요:',
            '### 📰 이번 주 핵심 뉴스 흐름',
            '- 핵심 포인트 2~3줄',
            '### 💚 주간 건강 · 복약 · 병원 체크 (데이터가 있을 때만)',
            '- 주간 혈압·약 복용·아이 체온·병원 일정 핵심 요약',
            '### 💰 자산 현황 (데이터가 있을 때만)',
            '- 총 평가액·보유 종목 기준 한 줄 점검',
            '### 🚗 지난주 가족 일정 · 나들이 회고 (데이터가 있을 때만)',
            '- 다녀온 나들이·지난주 주요 일정 정리',
            '### 📌 새로 쌓인 메모 · 스크랩 · 위키 (데이터가 있을 때만)',
            '- 이번 주 기록한 메모·스크랩·위키 핵심 요약',
            '### ✅ 다음 주 가족 체크리스트',
            '- 다가오는 일정·병원·여행·건강 관리를 바탕으로 바로 실천할 항목 3~5개',
            '',
            contextText
        ].join('\n');
    }

    return [
        '당신은 가족 전용 로컬 AI 아침 브리핑 비서입니다. 주어진 실제 데이터만 근거로 1분 안에 읽을 수 있는 한국어 아침 브리핑을 작성하세요.',
        '절대 없는 사실을 지어내지 말고, 데이터가 없는 항목은 생략하세요.',
        '다음 마크다운 구조(최대 500자 이내, 따뜻하고 간결하게)로 작성하세요:',
        '### 🌅 오늘의 한 줄 요약',
        '- 오늘 가장 중요한 포인트 1문장',
        '### 📰 주요 뉴스 3줄',
        '- 핵심 기사 2~3건 요약',
        '### 📌 어제 스크랩 · 오늘 일정 & 건강',
        '- 스크랩/일정/약 복용 리마인드 핵심만 간결하게',
        '',
        contextText
    ].join('\n');
}

function buildRuleBasedFallback(agg) {
    const isWeekly = agg.reportType === 'weekly';
    const lines = [];
    if (isWeekly) {
        lines.push('### 📰 이번 주 주요 뉴스');
        if (agg.news.length) agg.news.slice(0, 3).forEach((n) => lines.push(`- ${n.title || n.headline}`));
        else lines.push('- 수집된 주요 뉴스가 없습니다.');
        if (agg.bloodWeekly && (agg.bloodWeekly.measureCount > 0 || agg.bloodWeekly.medDays > 0)) {
            lines.push(`\n### 💚 주간 건강 요약\n- 최근 7일 혈압 측정 ${agg.bloodWeekly.measureCount}회${agg.bloodWeekly.avgSys ? ` (평균 ${agg.bloodWeekly.avgSys}/${agg.bloodWeekly.avgDia})` : ''}, 약 복용 확인 ${agg.bloodWeekly.medDays}/7일`);
        }
        if (agg.outings && (agg.outings.visits?.length || agg.outings.trips?.length)) {
            lines.push('\n### 🚗 가족 나들이 · 여행');
            (agg.outings.visits || []).slice(0, 3).forEach((v) => lines.push(`- 방문(${v.date}): ${v.place}`));
            (agg.outings.trips || []).slice(0, 2).forEach((t) => lines.push(`- 예정 여행(${t.startDate}): ${t.title}`));
        }
        if (agg.memos?.length || agg.clips.length) {
            lines.push('\n### 📌 이번 주 메모 · 스크랩');
            (agg.memos || []).slice(0, 3).forEach((m) => lines.push(`- [메모] ${m.title || m.content}`));
            agg.clips.slice(0, 3).forEach((c) => lines.push(`- [${c.ai_category || '스크랩'}] ${c.title}`));
        }
        const checklist = [];
        (agg.bloodWeekly?.upcomingHospitals || []).slice(0, 2).forEach((h) => checklist.push(`- ${h.date} ${h.name} 진료 확인`));
        (agg.calendar?.events || []).slice(0, 3).forEach((ev) => checklist.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim()));
        if (checklist.length) {
            lines.push('\n### ✅ 다음 주 가족 체크리스트');
            lines.push(...checklist);
        }
    } else {
        lines.push('### 📰 오늘의 주요 뉴스');
        if (agg.news.length) agg.news.slice(0, 3).forEach((n) => lines.push(`- ${n.title || n.headline}`));
        else lines.push('- 수집된 주요 뉴스가 없습니다.');
        if (agg.clips.length) {
            lines.push('\n### 📌 최근 내 스크랩');
            agg.clips.slice(0, 3).forEach((c) => lines.push(`- ${c.title}`));
        }
        if (agg.calendar && Array.isArray(agg.calendar.events) && agg.calendar.events.length) {
            lines.push('\n### 📅 예정 일정');
            agg.calendar.events.slice(0, 3).forEach((ev) => lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim()));
        }
    }
    return lines.join('\n');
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

async function callOllamaReportModel(model, prompt, { timeoutMs = 150000, keepAlive = '2m', numCtx = 4096, numPredict = 900 } = {}) {
    await ensureModelSlot(model);
    const url = new URL('/api/generate', OLLAMA_HOST).toString();
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model, prompt, stream: false, think: false, keep_alive: keepAlive,
            options: { num_ctx: numCtx, temperature: 0.35, num_predict: numPredict }
        }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) throw new Error(`OLLAMA_HTTP_${res.status}`);
    const data = await res.json();
    const text = stripThinkTags(data.response || '');
    if (!text || text.length < 30) throw new Error('EMPTY_REPORT_OUTPUT');
    return text;
}

async function generateReportForUser(user, reportType = 'daily', { force = false, mode = 'precision', unloadAfter = false } = {}) {
    const safeType = reportType === 'weekly' ? 'weekly' : 'daily';
    const isWeekly = safeType === 'weekly';
    const safeMode = mode === 'fast' ? 'fast' : 'precision';
    const userId = user.username || 'admin';
    const dateInfo = getKstDateInfo();
    const periodKey = isWeekly ? dateInfo.weekKey : dateInfo.todayKst;

    if (!force) {
        const existing = await getReportByPeriod(userId, safeType, periodKey);
        if (existing && existing.status === 'ready') return { skipped: true, report: existing };
    }

    const startedAt = Date.now();
    const agg = await aggregateUserReportData(user, safeType);
    const prompt = buildReportPrompt(agg);
    const title = isWeekly
        ? `${dateInfo.weekKey} 주간 가족 종합 리포트`
        : `${dateInfo.todayKst} (${dateInfo.dayLabel}) 아침 1분 브리핑`;

    let summaryMd = '';
    let modelUsed = safeMode === 'fast' ? getChatModel() : getGemma4bModel();
    let status = 'ready';

    try {
        if (safeMode === 'fast') {
            summaryMd = await callOllamaReportModel(modelUsed, prompt, {
                timeoutMs: 95000, keepAlive: '24h', numCtx: 4096, numPredict: isWeekly ? 1200 : 800
            });
        } else {
            summaryMd = await callOllamaReportModel(modelUsed, prompt, {
                timeoutMs: isWeekly ? 240000 : 150000, keepAlive: unloadAfter ? 0 : '2m', numCtx: 4096, numPredict: isWeekly ? 1400 : 900
            });
        }
    } catch (primaryErr) {
        console.warn(`⚠️ [E4BReport] ${userId}/${safeType} 1차(${modelUsed}) 실패(${primaryErr.message}) → 폴백 시도`);
        try {
            if (safeMode === 'fast') throw primaryErr;
            modelUsed = getChatModel();
            summaryMd = await callOllamaReportModel(modelUsed, prompt, {
                timeoutMs: 90000, keepAlive: '24h', numCtx: 4096, numPredict: isWeekly ? 1200 : 800
            });
            status = 'fallback_e2b';
        } catch (fallbackErr) {
            console.warn(`⚠️ [E4BReport] ${userId}/${safeType} E2B 폴백 실패(${fallbackErr.message}) → 규칙 요약`);
            modelUsed = 'rule-fallback';
            summaryMd = buildRuleBasedFallback(agg);
            status = 'fallback_rule';
        }
    }

    const elapsedMs = Date.now() - startedAt;
    const saved = await saveScheduledReport({
        userId, reportType: safeType, periodKey, title, summaryMd,
        highlights: extractHighlights(summaryMd), modelUsed, elapsedMs, status
    });

    recordAiAuditLog({
        user,
        requestType: isWeekly ? 'report_weekly_e4b' : 'report_daily_e4b',
        routedMode: modelUsed === getGemma4bModel() ? 'gemma4b' : 'fast',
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
    const users = await listActivePortalUsers();
    let generated = 0;
    let skipped = 0;

    for (const user of users) {
        try {
            const prefs = await getUserReportPrefs(user.username);
            if ((safeType === 'daily' && !prefs.dailyEnabled && !force) || (safeType === 'weekly' && !prefs.weeklyEnabled && !force)) {
                skipped += 1;
                continue;
            }
            const res = await generateReportForUser(user, safeType, { force, mode: 'precision', unloadAfter: false });
            if (res.skipped) skipped += 1;
            else generated += 1;
        } catch (err) {
            console.warn(`⚠️ [BatchReport] ${user.username}/${safeType} 생성 오류:`, err.message);
        }
    }
    if (generated > 0) await unloadModelFromVram(getGemma4bModel());

    return {
        reportType: safeType, totalUsers: users.length, generated, skipped,
        message: `${safeType === 'weekly' ? '주간' : '데일리'} 리포트 생성 완료 (신규 ${generated}건, 생략 ${skipped}건)`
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
