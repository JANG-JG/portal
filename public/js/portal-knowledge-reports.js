/**
 * 📊 JG 포털 새벽 E4B 데일리/주간 리포트 뷰어 UI (portal-knowledge-reports.js)
 * - 홈 #smartDailyBriefingCard 하단에 절제된 화이트 서피스 바 삽입 (규칙 6-7)
 * - 네이티브 <dialog> 모달로 데일리/주간 리포트 조회, 즉시 재생성, 텔레그램 알림 ON/OFF 제공
 * - [규칙 2] 100% 한국어 | [규칙 3] XSS escapeHtml + 안전 서식 복원 | [규칙 6] 360px 모바일 대응
 */
(function () {
    'use strict';

    let latestState = { daily: null, weekly: null, preferences: null, jobs: { daily: null, weekly: null } };
    let historyCache = { daily: [], weekly: [] };
    let selectedHistoryId = { daily: null, weekly: null };
    let activeTab = 'daily';
    let selectedMode = 'precision';
    let dialogEl = null;
    let pollTimer = null;

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function renderSafeMarkdown(md) {
        const lines = String(md || '').split(/\r?\n/);
        const html = [];
        for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            if (/^###\s+(.+)$/.test(line)) {
                const heading = escapeHtml(line.replace(/^###\s+/, ''));
                html.push(`<h4 style="margin:0.85rem 0 0.35rem;font-size:0.9rem;font-weight:700;color:#0f172a;">${heading}</h4>`);
            } else if (/^[-*•]\s+(.+)$/.test(line)) {
                const body = escapeHtml(line.replace(/^[-*•]\s+/, ''))
                    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
                html.push(`<p style="margin:0.2rem 0;padding-left:0.75rem;text-indent:-0.6rem;font-size:0.84rem;line-height:1.55;color:#334155;">• ${body}</p>`);
            } else {
                const body = escapeHtml(line).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
                html.push(`<p style="margin:0.3rem 0;font-size:0.84rem;line-height:1.55;color:#334155;">${body}</p>`);
            }
        }
        return html.join('');
    }

    function ensureDialog() {
        if (dialogEl) return dialogEl;
        dialogEl = document.createElement('dialog');
        dialogEl.id = 'jgKnowledgeReportDialog';
        dialogEl.style.cssText = [
            'width:min(540px, calc(100vw - 24px))',
            'max-height:85dvh',
            'padding:0',
            'border:1px solid #e2e8f0',
            'border-radius:14px',
            'background:#ffffff',
            'color:#0f172a',
            'box-shadow:0 16px 40px rgba(15,23,42,0.16)',
            'overflow:hidden'
        ].join(';');

        dialogEl.innerHTML = `
            <div style="display:flex;flex-direction:column;max-height:85dvh;box-sizing:border-box;">
                <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #e2e8f0;background:#ffffff;gap:8px;">
                    <div style="font-size:0.95rem;font-weight:700;color:#0f172a;min-width:0;">로컬 AI 가족 리포트</div>
                    <button type="button" id="jgRepCloseBtn" style="border:1px solid #e2e8f0;background:#f8fafc;color:#475569;border-radius:8px;padding:4px 10px;font-size:0.8rem;cursor:pointer;">닫기</button>
                </div>
                <div style="display:flex;gap:6px;padding:10px 16px;border-bottom:1px solid #f1f5f9;background:#f8fafc;">
                    <button type="button" id="jgRepTabDaily" style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid #e2e8f0;font-size:0.82rem;font-weight:600;cursor:pointer;">🌅 아침 1분 브리핑</button>
                    <button type="button" id="jgRepTabWeekly" style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid #e2e8f0;font-size:0.82rem;font-weight:600;cursor:pointer;">📊 주간 가족 리포트</button>
                </div>
                <div id="jgRepHistoryBar" style="display:none;padding:8px 16px;border-bottom:1px solid #f1f5f9;background:#ffffff;align-items:center;justify-content:space-between;gap:8px;">
                    <label for="jgRepHistorySelect" style="font-size:0.75rem;color:#64748b;flex-shrink:0;">이전 리포트</label>
                    <select id="jgRepHistorySelect" style="flex:1;min-width:0;max-width:100%;height:32px;border:1px solid #cbd5e1;border-radius:8px;padding:0 8px;font-size:0.78rem;color:#0f172a;background:#ffffff;"></select>
                </div>
                <div id="jgRepBody" style="flex:1;min-height:0;overflow-y:auto;padding:14px 16px;box-sizing:border-box;word-break:keep-all;"></div>
                <div style="padding:12px 16px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:0.78rem;color:#475569;">
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="jgRepPrefTgDaily"> 아침 브리핑 텔레그램 (07:30)
                        </label>
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="jgRepPrefTgWeekly"> 주간 리포트 텔레그램 (월 08:00)
                        </label>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <button type="button" id="jgRepModePrecision" style="flex:1;height:34px;border:1px solid #cbd5e1;border-radius:8px;font-size:0.76rem;font-weight:600;cursor:pointer;">정밀 (E4B)</button>
                        <button type="button" id="jgRepModeFast" style="flex:1;height:34px;border:1px solid #cbd5e1;border-radius:8px;font-size:0.76rem;font-weight:600;cursor:pointer;">빠름 (E2B)</button>
                    </div>
                    <button type="button" id="jgRepGenBtn" style="width:100%;height:40px;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;border-radius:8px;font-size:0.83rem;font-weight:600;cursor:pointer;">🔄 지금 로컬 AI로 새로 만들기</button>
                </div>
            </div>
        `;
        document.body.appendChild(dialogEl);

        dialogEl.addEventListener('click', (e) => {
            if (e.target === dialogEl) dialogEl.close();
        });
        dialogEl.querySelector('#jgRepCloseBtn').addEventListener('click', () => dialogEl.close());
        dialogEl.querySelector('#jgRepTabDaily').addEventListener('click', () => {
            activeTab = 'daily';
            loadHistoryForTab('daily');
            renderDialogContent();
        });
        dialogEl.querySelector('#jgRepTabWeekly').addEventListener('click', () => {
            activeTab = 'weekly';
            loadHistoryForTab('weekly');
            renderDialogContent();
        });
        dialogEl.querySelector('#jgRepModePrecision').addEventListener('click', () => {
            selectedMode = 'precision';
            renderModeButtons();
        });
        dialogEl.querySelector('#jgRepModeFast').addEventListener('click', () => {
            selectedMode = 'fast';
            renderModeButtons();
        });
        dialogEl.querySelector('#jgRepHistorySelect').addEventListener('change', (e) => {
            const idVal = Number(e.target.value) || null;
            selectedHistoryId[activeTab] = idVal;
            renderDialogContent();
        });
        dialogEl.querySelector('#jgRepPrefTgDaily').addEventListener('change', savePrefsFromDialog);
        dialogEl.querySelector('#jgRepPrefTgWeekly').addEventListener('change', savePrefsFromDialog);
        dialogEl.querySelector('#jgRepGenBtn').addEventListener('click', handleManualGenerate);
        return dialogEl;
    }

    function renderModeButtons() {
        if (!dialogEl) return;
        const pBtn = dialogEl.querySelector('#jgRepModePrecision');
        const fBtn = dialogEl.querySelector('#jgRepModeFast');
        const isPrecision = selectedMode === 'precision';
        pBtn.style.background = isPrecision ? '#0f172a' : '#ffffff';
        pBtn.style.color = isPrecision ? '#ffffff' : '#475569';
        fBtn.style.background = !isPrecision ? '#0f172a' : '#ffffff';
        fBtn.style.color = !isPrecision ? '#ffffff' : '#475569';
    }

    function updateGenButtonState() {
        if (!dialogEl) return;
        const btn = dialogEl.querySelector('#jgRepGenBtn');
        const job = latestState.jobs && latestState.jobs[activeTab];
        if (job && job.status === 'running') {
            const elapsedSec = Math.max(1, Math.floor((Date.now() - (job.startedAt || Date.now())) / 1000));
            const label = job.mode === 'fast' ? '빠름 E2B' : '정밀 E4B';
            btn.disabled = true;
            btn.textContent = `⏳ 로컬 AI(${label})가 작성 중입니다... (${elapsedSec}초)`;
        } else {
            btn.disabled = false;
            btn.textContent = '🔄 지금 로컬 AI로 새로 만들기';
        }
    }

    function renderHistorySelector() {
        if (!dialogEl) return;
        const bar = dialogEl.querySelector('#jgRepHistoryBar');
        const sel = dialogEl.querySelector('#jgRepHistorySelect');
        const list = historyCache[activeTab] || [];
        if (list.length <= 1) {
            bar.style.display = 'none';
            return;
        }
        bar.style.display = 'flex';
        const curId = selectedHistoryId[activeTab] || list[0].id;
        sel.innerHTML = list.map((r) => {
            const selected = r.id === curId ? ' selected' : '';
            return `<option value="${r.id}"${selected}>${escapeHtml(r.periodKey)} · ${escapeHtml(r.modelUsed || '로컬 AI')}</option>`;
        }).join('');
    }

    function renderDialogContent() {
        const dlg = ensureDialog();
        const tabDaily = dlg.querySelector('#jgRepTabDaily');
        const tabWeekly = dlg.querySelector('#jgRepTabWeekly');
        const bodyEl = dlg.querySelector('#jgRepBody');

        const isDaily = activeTab === 'daily';
        tabDaily.style.background = isDaily ? '#0f172a' : '#ffffff';
        tabDaily.style.color = isDaily ? '#ffffff' : '#475569';
        tabWeekly.style.background = !isDaily ? '#0f172a' : '#ffffff';
        tabWeekly.style.color = !isDaily ? '#ffffff' : '#475569';

        const prefs = latestState.preferences || { telegramDaily: true, telegramWeekly: true };
        dlg.querySelector('#jgRepPrefTgDaily').checked = Boolean(prefs.telegramDaily);
        dlg.querySelector('#jgRepPrefTgWeekly').checked = Boolean(prefs.telegramWeekly);

        renderModeButtons();
        renderHistorySelector();
        updateGenButtonState();

        const histList = historyCache[activeTab] || [];
        const pickedId = selectedHistoryId[activeTab];
        const report = (pickedId && histList.find((r) => r.id === pickedId))
            || (isDaily ? latestState.daily : latestState.weekly);

        if (!report) {
            bodyEl.innerHTML = `
                <div style="padding:20px 8px;text-align:center;color:#64748b;font-size:0.85rem;line-height:1.6;">
                    아직 생성된 ${isDaily ? '아침 1분 브리핑' : '주간 가족 종합 리포트'}이 없습니다.<br>
                    ${isDaily ? '매일 새벽 05:10' : '매주 일요일 밤 22:30'}에 로컬 AI(Gemma 4 E4B)가 자동 생성하거나,<br>
                    아래 버튼으로 지금 바로 만들 수 있어요.
                </div>
            `;
            return;
        }

        const secText = report.elapsedMs ? ` · ${Math.round(report.elapsedMs / 1000)}초` : '';
        const metaBadge = `${escapeHtml(report.periodKey || '')} · ${escapeHtml(report.modelUsed || '로컬 AI')}${secText}`;
        bodyEl.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                <div style="font-size:0.92rem;font-weight:700;color:#0f172a;">${escapeHtml(report.title)}</div>
                <span style="font-size:0.72rem;color:#475569;background:#f1f5f9;border:1px solid #e2e8f0;padding:2px 8px;border-radius:999px;">${metaBadge}</span>
            </div>
            <div style="border-top:1px solid #f1f5f9;padding-top:6px;">
                ${renderSafeMarkdown(report.summaryMd)}
            </div>
        `;
    }

    async function loadHistoryForTab(tab) {
        try {
            const res = await fetch(`/api/reports/history?type=${encodeURIComponent(tab)}&limit=12`, { credentials: 'include' });
            if (!res.ok) return;
            const data = await res.json();
            if (data && data.success && Array.isArray(data.reports)) {
                historyCache[tab] = data.reports;
                if (activeTab === tab) renderHistorySelector();
            }
        } catch (_) {}
    }

    async function savePrefsFromDialog() {
        const dlg = ensureDialog();
        const telegramDaily = dlg.querySelector('#jgRepPrefTgDaily').checked;
        const telegramWeekly = dlg.querySelector('#jgRepPrefTgWeekly').checked;
        try {
            const res = await fetch('/api/reports/preferences', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ telegramDaily, telegramWeekly })
            });
            const data = await res.json();
            if (data && data.success) latestState.preferences = data.preferences;
        } catch (_) {}
    }

    function stopPolling() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    function startPolling(targetType) {
        stopPolling();
        const deadline = Date.now() + 6 * 60 * 1000;
        pollTimer = setInterval(async () => {
            if (Date.now() > deadline) {
                stopPolling();
                if (latestState.jobs) latestState.jobs[targetType] = null;
                updateGenButtonState();
                alert('리포트 생성 확인 시간이 초과되었습니다. 잠시 후 다시 열어 확인해 주세요.');
                return;
            }
            updateGenButtonState();
            try {
                const res = await fetch('/api/reports/latest', { credentials: 'include' });
                if (!res.ok) return;
                const data = await res.json();
                if (!data || !data.success) return;
                latestState = {
                    daily: data.daily || null,
                    weekly: data.weekly || null,
                    preferences: data.preferences || latestState.preferences,
                    jobs: data.jobs || { daily: null, weekly: null }
                };
                const job = latestState.jobs[targetType];
                if (!job || job.status !== 'running') {
                    stopPolling();
                    selectedHistoryId[targetType] = null;
                    await loadHistoryForTab(targetType);
                    renderDialogContent();
                    renderHomeBar();
                    if (job && job.status === 'error') {
                        alert(job.error || '리포트 생성 중 오류가 발생했습니다.');
                    }
                }
            } catch (_) {}
        }, 3000);
    }

    async function handleManualGenerate() {
        const dlg = ensureDialog();
        const btn = dlg.querySelector('#jgRepGenBtn');
        if (btn.disabled) return;
        const targetType = activeTab;
        const mode = selectedMode;
        btn.disabled = true;
        btn.textContent = `⏳ 로컬 AI(${mode === 'fast' ? '빠름 E2B' : '정밀 E4B'}) 요청 중...`;
        try {
            const res = await fetch('/api/reports/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ type: targetType, mode })
            });
            const data = await res.json();
            if (res.status === 202 && data && data.success) {
                if (!latestState.jobs) latestState.jobs = { daily: null, weekly: null };
                latestState.jobs[targetType] = {
                    status: 'running',
                    mode: data.mode || mode,
                    startedAt: data.startedAt || Date.now()
                };
                updateGenButtonState();
                startPolling(targetType);
            } else if (res.ok && data && data.success && data.report) {
                latestState[targetType] = data.report;
                selectedHistoryId[targetType] = null;
                renderDialogContent();
                renderHomeBar();
            } else {
                btn.disabled = false;
                btn.textContent = '🔄 지금 로컬 AI로 새로 만들기';
                alert((data && data.message) || '리포트를 생성하지 못했습니다.');
            }
        } catch (_) {
            btn.disabled = false;
            btn.textContent = '🔄 지금 로컬 AI로 새로 만들기';
            alert('네트워크 오류로 리포트를 생성하지 못했습니다.');
        }
    }

    function openReportModal(tab) {
        activeTab = tab === 'weekly' ? 'weekly' : 'daily';
        const dlg = ensureDialog();
        renderDialogContent();
        loadHistoryForTab(activeTab);
        const runningJob = latestState.jobs && latestState.jobs[activeTab];
        if (runningJob && runningJob.status === 'running') startPolling(activeTab);
        if (typeof dlg.showModal === 'function') dlg.showModal();
        else dlg.setAttribute('open', 'open');
    }

    function renderHomeBar() {
        const card = document.getElementById('smartDailyBriefingCard');
        const footerBar = card ? card.querySelector('.briefing-footer-bar') : null;
        if (!footerBar || !footerBar.parentElement) return;

        let bar = document.getElementById('jgKnowledgeReportBar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'jgKnowledgeReportBar';
            bar.style.cssText = [
                'margin-top:0.5rem',
                'padding:0.55rem 0.7rem',
                'background:#ffffff',
                'border:1px solid #e2e8f0',
                'border-radius:10px',
                'display:flex',
                'flex-wrap:wrap',
                'align-items:center',
                'justify-content:space-between',
                'gap:8px',
                'box-sizing:border-box',
                'max-width:100%'
            ].join(';');
            footerBar.insertAdjacentElement('afterend', bar);
        }

        const dailyPreview = latestState.daily && Array.isArray(latestState.daily.highlights) && latestState.daily.highlights[0]
            ? latestState.daily.highlights[0]
            : '로컬 AI가 아침 브리핑과 주간 가족 리포트를 정리해 드려요.';

        bar.innerHTML = `
            <div style="flex:1 1 200px;min-width:0;font-size:0.78rem;color:#334155;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                <span style="display:inline-block;font-size:0.7rem;font-weight:700;color:#334155;background:#f1f5f9;border:1px solid #e2e8f0;padding:1px 6px;border-radius:999px;margin-right:6px;">로컬 리포트</span>
                ${escapeHtml(dailyPreview)}
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
                <button type="button" id="jgOpenDailyRepBtn" style="padding:5px 10px;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;border-radius:8px;font-size:0.76rem;font-weight:600;cursor:pointer;">🌅 아침 브리핑</button>
                <button type="button" id="jgOpenWeeklyRepBtn" style="padding:5px 10px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:8px;font-size:0.76rem;font-weight:600;cursor:pointer;">📊 주간 리포트</button>
            </div>
        `;

        bar.querySelector('#jgOpenDailyRepBtn').addEventListener('click', () => openReportModal('daily'));
        bar.querySelector('#jgOpenWeeklyRepBtn').addEventListener('click', () => openReportModal('weekly'));
    }

    async function initKnowledgeReportsWidget() {
        try {
            const res = await fetch('/api/reports/latest', { credentials: 'include' });
            if (!res.ok) return;
            const data = await res.json();
            if (!data || !data.success) return;
            latestState = {
                daily: data.daily || null,
                weekly: data.weekly || null,
                preferences: data.preferences || null,
                jobs: data.jobs || { daily: null, weekly: null }
            };
            renderHomeBar();
        } catch (_) {}
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(initKnowledgeReportsWidget, 400));
    } else {
        setTimeout(initKnowledgeReportsWidget, 400);
    }

    window.openKnowledgeReportModal = openReportModal;
})();
