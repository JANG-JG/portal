/**
 * 📊 JG 포털 새벽 E4B 데일리/주간 리포트 뷰어 UI (portal-knowledge-reports.js)
 * - 홈 #smartDailyBriefingCard 하단에 절제된 화이트 서피스 바 삽입 (규칙 6-7)
 * - 네이티브 <dialog> 모달로 데일리/주간 리포트 조회, 즉시 재생성, 텔레그램 알림 ON/OFF 제공
 * - [규칙 2] 100% 한국어 | [규칙 3] XSS escapeHtml + 안전 서식 복원 | [규칙 6] 360px 모바일 대응
 */
(function () {
    'use strict';

    let latestState = { daily: null, weekly: null, preferences: null };
    let activeTab = 'daily';
    let dialogEl = null;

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
                    <div style="font-size:0.95rem;font-weight:700;color:#0f172a;min-width:0;">로컬 AI 지식 리포트</div>
                    <button type="button" id="jgRepCloseBtn" style="border:1px solid #e2e8f0;background:#f8fafc;color:#475569;border-radius:8px;padding:4px 10px;font-size:0.8rem;cursor:pointer;">닫기</button>
                </div>
                <div style="display:flex;gap:6px;padding:10px 16px;border-bottom:1px solid #f1f5f9;background:#f8fafc;">
                    <button type="button" id="jgRepTabDaily" style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid #e2e8f0;font-size:0.82rem;font-weight:600;cursor:pointer;">🌅 아침 1분 브리핑</button>
                    <button type="button" id="jgRepTabWeekly" style="flex:1;padding:8px 10px;border-radius:8px;border:1px solid #e2e8f0;font-size:0.82rem;font-weight:600;cursor:pointer;">📊 주간 종합 리포트</button>
                </div>
                <div id="jgRepBody" style="flex:1;min-height:0;overflow-y:auto;padding:14px 16px;box-sizing:border-box;word-break:keep-all;"></div>
                <div style="padding:12px 16px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:0.78rem;color:#475569;">
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="jgRepPrefTgDaily"> 아침 브리핑 텔레그램 받기 (07:30)
                        </label>
                        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                            <input type="checkbox" id="jgRepPrefTgWeekly"> 주간 리포트 텔레그램 받기 (월 08:00)
                        </label>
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
            renderDialogContent();
        });
        dialogEl.querySelector('#jgRepTabWeekly').addEventListener('click', () => {
            activeTab = 'weekly';
            renderDialogContent();
        });
        dialogEl.querySelector('#jgRepPrefTgDaily').addEventListener('change', savePrefsFromDialog);
        dialogEl.querySelector('#jgRepPrefTgWeekly').addEventListener('change', savePrefsFromDialog);
        dialogEl.querySelector('#jgRepGenBtn').addEventListener('click', handleManualGenerate);
        return dialogEl;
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

        const report = isDaily ? latestState.daily : latestState.weekly;
        if (!report) {
            bodyEl.innerHTML = `
                <div style="padding:20px 8px;text-align:center;color:#64748b;font-size:0.85rem;line-height:1.6;">
                    아직 생성된 ${isDaily ? '아침 1분 브리핑' : '주간 종합 리포트'}이 없습니다.<br>
                    새벽에 로컬 AI(Gemma 4 E4B)가 자동 생성하거나, 아래 버튼으로 지금 바로 만들 수 있어요.
                </div>
            `;
            return;
        }

        const metaBadge = `${escapeHtml(report.periodKey || '')} · ${escapeHtml(report.modelUsed || '로컬 AI')}`;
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

    async function handleManualGenerate() {
        const dlg = ensureDialog();
        const btn = dlg.querySelector('#jgRepGenBtn');
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = '⏳ 로컬 AI(Gemma 4 E4B)가 리포트를 작성 중입니다...';
        try {
            const res = await fetch('/api/reports/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ type: activeTab })
            });
            const data = await res.json();
            if (res.ok && data && data.success && data.report) {
                latestState[activeTab] = data.report;
                renderDialogContent();
                renderHomeBar();
            } else {
                alert((data && data.message) || '리포트를 생성하지 못했습니다.');
            }
        } catch (_) {
            alert('네트워크 오류로 리포트를 생성하지 못했습니다.');
        } finally {
            btn.disabled = false;
            btn.textContent = '🔄 지금 로컬 AI로 새로 만들기';
        }
    }

    function openReportModal(tab) {
        activeTab = tab === 'weekly' ? 'weekly' : 'daily';
        const dlg = ensureDialog();
        renderDialogContent();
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
            : '새벽 로컬 AI가 뉴스·스크랩·일정을 한 번에 정리해 드려요.';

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
                preferences: data.preferences || null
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
