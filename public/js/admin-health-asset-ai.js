/**
 * JG Portal 통합 관리자 센터 - 자산 AI 점검 & 증권사 자동동기화 관제 모듈
 * admin-health-asset-ai.js
 */

async function loadAssetAiCheckupAdmin() {
    try {
        const res = await fetch('/api/admin/asset/ai-checkup');
        const data = await res.json();
        if (!data.success) return;

        let panel = document.getElementById('adminAssetAiCheckupPanel');
        if (!panel) {
            const anchor = document.getElementById('assetWebhookLogsBody')?.closest('.admin-card, .card, section');
            if (!anchor || !anchor.parentNode) return;
            panel = document.createElement('div');
            panel.id = 'adminAssetAiCheckupPanel';
            panel.className = 'admin-card';
            panel.style.cssText = 'margin-bottom:1.25rem;';
            anchor.parentNode.insertBefore(panel, anchor.nextSibling);
        }

        const st = data.stats || {};
        const cfg = data.settings || {};
        const geminiModels = data.supportedGeminiModels || ['gemini-4-hydrogen'];
        const geminiLabelMap = {
            'gemini-4-hydrogen': '🚀 Gemini 4 Hydrogen (무료 티어 · 최신 권장)',
            'gemini-3.5-flash-lite': '⚡ Gemini 3.5 Flash-Lite (초고속 경량 백업)',
            'gemini-3.8-flash': '🧠 Gemini 3.8 Flash (레거시 플래시)',
            'gemini-4-neon': '💎 Gemini 4 Neon (유료 티어 고성능)'
        };
        const localModels = data.localModels || ['gemma4:e2b-it-qat'];
        const rows = (data.reports || []).slice(0, 10).map((r) => {
            const tr = r.trace || {};
            const statusBadge = tr.hasFallbackOrError
                ? '<span style="display:inline-block; white-space:nowrap; background:#fef3c7; color:#92400e; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700;">폴백/주의</span>'
                : '<span style="display:inline-block; white-space:nowrap; background:#dcfce7; color:#166534; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700;">정상</span>';
            const attemptLines = [
                ...(tr.marketAttempts || []).map((a) => `1단계 [${escapeHtml(a.model)}]: ${escapeHtml(a.status)}${a.detail ? ' (' + escapeHtml(a.detail) + ')' : ''}`),
                tr.localAttemptLog ? `2단계 [${escapeHtml(tr.localAttemptLog.model || 'local')}]: ${escapeHtml(tr.localAttemptLog.status)}${tr.localAttemptLog.detail ? ' (' + escapeHtml(tr.localAttemptLog.detail) + ')' : ''}` : ''
            ].filter(Boolean);

            return `
            <tr style="vertical-align:top;">
                <td style="font-size:0.78rem; color:#64748b;">
                    <div>${escapeHtml(r.created_at || r.report_date)}</div>
                    <div style="font-size:0.72rem; color:#94a3b8; margin-top:2px;">${escapeHtml(r.trigger_type || 'manual')}</div>
                </td>
                <td style="font-size:0.78rem;">
                    <div>🌐 ${escapeHtml(tr.marketModel || '-')}</div>
                    <div style="color:#475569; margin-top:2px;">🏠 ${escapeHtml(tr.localModel || '-')}</div>
                </td>
                <td style="font-size:0.78rem;">
                    ${statusBadge}
                    <div style="font-size:0.72rem; color:#64748b; margin-top:3px;">${r.duration_ms ? (r.duration_ms / 1000).toFixed(1) + '초' : '-'}</div>
                </td>
                <td class="col-desc" style="min-width:280px; max-width:none; font-size:0.8rem; color:#334155;">
                    <div style="font-weight:600;">${escapeHtml(r.summary_line || '-')}</div>
                    <details style="margin-top:4px; font-size:0.75rem; color:#475569;">
                        <summary style="cursor:pointer; color:#2563eb; font-weight:700;">근거 · 실행 로그</summary>
                        <div style="margin-top:6px; background:#f8fafc; padding:8px 10px; border-radius:6px; border:1px solid #e2e8f0; line-height:1.5; overflow-wrap:anywhere;">
                            ${tr.marketReasoning ? `<div><strong>1단계 근거:</strong> ${escapeHtml(tr.marketReasoning)}</div>` : ''}
                            ${tr.localReasoning ? `<div style="margin-top:4px;"><strong>2단계 근거:</strong> ${escapeHtml(tr.localReasoning)}</div>` : ''}
                            ${attemptLines.length > 0 ? `<div style="margin-top:4px; color:#64748b;"><strong>로그:</strong> ${attemptLines.join(' | ')}</div>` : ''}
                            ${r.error_message ? `<div style="margin-top:4px; color:#b91c1c;"><strong>오류:</strong> ${escapeHtml(r.error_message)}</div>` : ''}
                        </div>
                    </details>
                </td>
            </tr>
        `;
        }).join('');

        const geminiOpts = [
            `<option value="">기본 자동 선택 (${escapeHtml(geminiModels[0])})</option>`,
            ...geminiModels.map((m) => `<option value="${escapeHtml(m)}" ${cfg.geminiModel === m ? 'selected' : ''}>${escapeHtml(geminiLabelMap[m] || m)}</option>`)
        ].join('');

        const localOpts = [
            `<option value="">기본 설정 (.env)</option>`,
            ...localModels.map((m) => `<option value="${escapeHtml(m)}" ${cfg.localModel === m ? 'selected' : ''}>${escapeHtml(m)}</option>`)
        ].join('');

        const sIntel = data.stockIntel || {};
        const hSnap = data.historySnapshot || {};
        const gTrack = data.goalTracker || {};
        const alertLogRows = (sIntel.alertLogs || []).map((al) => `
            <tr>
                <td style="font-size:0.76rem; color:#64748b;">${escapeHtml(al.created_at || '-')}</td>
                <td style="font-size:0.78rem; font-weight:700;">${escapeHtml(al.symbol)} <span style="font-weight:400; color:#64748b;">(${escapeHtml(al.full_name || '')})</span></td>
                <td style="font-size:0.76rem;">${al.sent_telegram ? '<span style="color:#166534; font-weight:700;">발송완료</span>' : '<span style="color:#92400e;">미발송</span>'}</td>
                <td class="col-desc" style="min-width:240px; max-width:none; font-size:0.78rem;">${escapeHtml(al.trigger_summary || '-')} <span style="color:#64748b;">(${escapeHtml(al.price_text || '')})</span></td>
            </tr>
        `).join('');

        panel.innerHTML = `
            <div class="admin-card-header" style="flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                <div>
                    <h3 style="margin:0;">🤖 자산 AI 거시·포트폴리오 점검 &amp; 타점 관제</h3>
                    <p style="font-size:0.78rem; color:#64748b; margin:0.2rem 0 0;">거시점검 누적 ${st.totalCount || 0}회 (성공 ${st.okCount || 0}회 · 평균 ${((st.avgDurationMs || 0) / 1000).toFixed(1)}초) · 종목 AI 캐시 ${sIntel.cachedAiCount || 0}종목 · 타점 감시 ${sIntel.activeAlertCount || 0}종목 · 일별 스냅샷 ${hSnap.snapshotDays || 0}일 (최근 ${escapeHtml(hSnap.latestDate || '-')} · 일봉캐시 ${hSnap.cachedSymbolCount || 0}개) · 목표트래커 ${gTrack.goalsCount || 0}항목 (배당실적캐시 ${gTrack.cachedDividendSymbols || 0}종목)</p>
                </div>
                <div style="display:flex; gap:12px; font-size:0.8rem; align-items:center; flex-wrap:wrap;">
                    <label style="cursor:pointer;"><input type="checkbox" ${cfg.scheduleEnabled ? 'checked' : ''} onchange="toggleAssetAiCheckupSetting('scheduleEnabled', this.checked)"> 평일 2회 자동점검</label>
                    <label style="cursor:pointer;"><input type="checkbox" ${cfg.telegramReportEnabled !== false ? 'checked' : ''} onchange="toggleAssetAiCheckupSetting('telegramReportEnabled', this.checked)"> 정기 텔레그램 리포트</label>
                    <label style="cursor:pointer;"><input type="checkbox" ${cfg.shockAlertEnabled ? 'checked' : ''} onchange="toggleAssetAiCheckupSetting('shockAlertEnabled', this.checked)"> 급변동 알림</label>
                </div>
            </div>
            <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px; margin-bottom:12px;">
                <div style="flex:1; min-width:200px;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:4px;">🧭 1단계 공개 시황 추론 방식</label>
                    <select id="adminAssetAiProvider" style="width:100%; height:34px; border:1px solid #cbd5e1; border-radius:6px; padding:0 8px; font-size:0.82rem; background:#fff;">
                        <option value="local_first" ${(cfg.aiProvider || 'local_first') === 'local_first' ? 'selected' : ''}>🏠 로컬 우선 + 실패 시 Gemini 폴백 (기본)</option>
                        <option value="local_only" ${cfg.aiProvider === 'local_only' ? 'selected' : ''}>🔒 로컬 Ollama 전용 (외부 API 차단)</option>
                        <option value="gemini_first" ${cfg.aiProvider === 'gemini_first' ? 'selected' : ''}>🌐 Gemini 우선 + 실패 시 로컬 폴백</option>
                    </select>
                </div>
                <div style="flex:1; min-width:180px;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:4px;">🌐 1단계 폴백/예비 모델 (Gemini)</label>
                    <select id="adminAssetGeminiModel" style="width:100%; height:34px; border:1px solid #cbd5e1; border-radius:6px; padding:0 8px; font-size:0.82rem; background:#fff;">${geminiOpts}</select>
                </div>
                <div style="flex:1; min-width:180px;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:4px;">🏠 로컬 Ollama 모델 (1·2단계 공용)</label>
                    <select id="adminAssetLocalModel" style="width:100%; height:34px; border:1px solid #cbd5e1; border-radius:6px; padding:0 8px; font-size:0.82rem; background:#fff;">${localOpts}</select>
                </div>
                <button type="button" onclick="saveAssetAiCheckupModels()" style="height:34px; padding:0 14px; border:none; border-radius:6px; background:#2563eb; color:#fff; font-size:0.82rem; font-weight:700; cursor:pointer;">모델 저장</button>
            </div>
            <div class="admin-table-container admin-table-scroll" style="max-height:420px;">
                <table class="admin-table">
                    <thead><tr><th>일시</th><th>사용 모델</th><th>상태</th><th class="col-desc" style="min-width:280px; max-width:none;">요약 · 근거 · 로그</th></tr></thead>
                    <tbody>${rows || '<tr><td colspan="4" style="text-align:center; padding:1.5rem; color:#94a3b8;">아직 AI 점검 이력이 없습니다.</td></tr>'}</tbody>
                </table>
            </div>
            <details style="margin-top:10px;">
                <summary style="cursor:pointer; font-size:0.82rem; font-weight:700; color:#334155;">🔔 종목 매수·익절 타점 알림 발송 이력 (${(sIntel.alertLogs || []).length}건)</summary>
                <div class="admin-table-container admin-table-scroll" style="max-height:240px; margin-top:8px;">
                    <table class="admin-table">
                        <thead><tr><th>발송 시각</th><th>종목</th><th>텔레그램</th><th class="col-desc" style="min-width:240px; max-width:none;">도달 조건 및 시세</th></tr></thead>
                        <tbody>${alertLogRows || '<tr><td colspan="4" style="text-align:center; padding:1rem; color:#94a3b8;">아직 발송된 종목 타점 알림 이력이 없습니다.</td></tr>'}</tbody>
                    </table>
                </div>
            </details>
        `;

        renderAssetBrokerSyncAdmin(panel, data.brokerSync);
    } catch (e) {
        console.error('자산 AI 점검 관리자 로드 오류:', e);
    }
}

function renderAssetBrokerSyncAdmin(anchorPanel, brokerSync) {
    if (!anchorPanel || !anchorPanel.parentNode) return;
    let syncPanel = document.getElementById('adminAssetBrokerSyncPanel');
    if (!syncPanel) {
        syncPanel = document.createElement('div');
        syncPanel.id = 'adminAssetBrokerSyncPanel';
        syncPanel.className = 'admin-card';
        syncPanel.style.cssText = 'margin-bottom:1.25rem; background:#ffffff; border:1px solid #e2e8f0;';
        anchorPanel.parentNode.insertBefore(syncPanel, anchorPanel.nextSibling);
    }

    const bs = brokerSync || {};
    const providers = Array.isArray(bs.providers) ? bs.providers : [];
    const accounts = Array.isArray(bs.accounts) ? bs.accounts : [];
    const stats = bs.stats || {};
    const logs = Array.isArray(bs.logs) ? bs.logs : [];

    const providerName = (p) => (p === 'nh_plug' ? 'NH투자증권' : (p === 'toss_openapi' ? '토스증권' : (p || '-')));
    const modeLabel = (m) => (m === 'api_auto' ? 'API 자동' : (m === 'webhook_auto' ? '웹훅 자동' : '월 1회 수동'));

    const providerBadges = providers.length
        ? providers.map((p) => {
            const on = Number(p.enabled) === 1;
            const style = on
                ? 'background:#f8fafc; border:1px solid #cbd5e1; color:#0f172a;'
                : 'background:#f1f5f9; border:1px solid #e2e8f0; color:#64748b;';
            return `<span style="display:inline-flex; align-items:center; gap:4px; padding:3px 8px; border-radius:6px; font-size:0.76rem; ${style}">
                <strong>${escapeHtml(providerName(p.provider))}</strong>
                <span>${on ? '연결됨' : '중지'}</span>
                ${p.key_masked ? `<code style="font-size:0.72rem; color:#475569;">${escapeHtml(p.key_masked)}</code>` : ''}
            </span>`;
        }).join('')
        : '<span style="font-size:0.8rem; color:#64748b;">등록된 증권사 API 자격증명이 없습니다.</span>';

    const apiAutoCount = accounts.filter((a) => a.sync_mode === 'api_auto').length;
    const webhookCount = accounts.filter((a) => a.sync_mode === 'webhook_auto').length;
    const manualCount = accounts.filter((a) => a.sync_mode === 'monthly_manual').length;

    const triggerLabel = (t) => ({ auto: '자동', manual: '수동', webhook: '웹훅', test: '연결 테스트' }[t] || (t || '-'));
    const accSummary = accounts.length
        ? accounts.map((a) => {
            const st = a.last_sync_status;
            const statusText = (st === 'ok' || st === 'success') ? '정상'
                : st === 'skipped' ? '건너뜀'
                    : st === 'error' ? '오류'
                        : (st ? escapeHtml(st) : '대기');
            return `<span style="display:inline-block; padding:2px 7px; border-radius:6px; border:1px solid #e2e8f0; background:#f8fafc; font-size:0.74rem; color:#334155;">
                ${escapeHtml(a.account_name || a.broker || '계좌')} · ${escapeHtml(modeLabel(a.sync_mode))} (${statusText})
            </span>`;
        }).join('')
        : '<span style="font-size:0.78rem; color:#64748b;">연결된 계좌 없음</span>';

    const logRows = logs.map((l) => {
        const isOk = l.status === 'ok' || l.status === 'success';
        const isSkipped = l.status === 'skipped';
        const badge = isOk
            ? '<span style="display:inline-block; padding:2px 7px; border-radius:999px; background:#f1f5f9; color:#166534; border:1px solid #bbf7d0; font-size:0.72rem; font-weight:700; white-space:nowrap;">성공</span>'
            : isSkipped
                ? '<span style="display:inline-block; padding:2px 7px; border-radius:999px; background:#f8fafc; color:#475569; border:1px solid #cbd5e1; font-size:0.72rem; font-weight:700; white-space:nowrap;">건너뜀</span>'
                : '<span style="display:inline-block; padding:2px 7px; border-radius:999px; background:#fef2f2; color:#991b1b; border:1px solid #fecaca; font-size:0.72rem; font-weight:700; white-space:nowrap;">확인필요</span>';
        const dur = l.duration_ms ? `${(Number(l.duration_ms) / 1000).toFixed(1)}초` : '-';
        return `
            <tr>
                <td style="font-size:0.77rem; color:#64748b; white-space:nowrap;">${escapeHtml((l.created_at || '').replace('T', ' ').slice(0, 16))}</td>
                <td style="font-size:0.8rem; white-space:nowrap;"><strong>${escapeHtml(providerName(l.provider))}</strong>${l.account_name ? ` <span style="color:#64748b;">(${escapeHtml(l.account_name)})</span>` : ''}</td>
                <td style="font-size:0.78rem; white-space:nowrap;">${escapeHtml(triggerLabel(l.trigger_type))}</td>
                <td>${badge}</td>
                <td style="font-size:0.78rem; white-space:nowrap;">${Number(l.changed_count || 0)}건 · ${dur}</td>
                <td style="font-size:0.78rem; color:#334155; max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(l.message || '')}">${escapeHtml(l.message || '-')}</td>
            </tr>
        `;
    }).join('');

    syncPanel.innerHTML = `
        <div class="admin-card-header" style="flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
            <h3 style="margin:0;">🔄 증권사 자동동기화 현황 · 최근 로그</h3>
            <span class="badge-admin-chip">성공 ${Number(stats.okCount || 0).toLocaleString()} · 주의 ${Number(stats.errCount || 0).toLocaleString()} / 전체 ${Number(stats.totalCount || 0).toLocaleString()}건</span>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:0.45rem; margin-bottom:0.65rem;">${providerBadges}</div>
        <div style="font-size:0.78rem; color:#475569; margin-bottom:0.5rem;">
            계좌 동기화 구성: API 자동 <strong>${apiAutoCount}</strong> · 웹훅 자동 <strong>${webhookCount}</strong> · 월 1회 수동 <strong>${manualCount}</strong>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:0.35rem; margin-bottom:0.85rem;">${accSummary}</div>
        <div class="admin-table-container admin-table-scroll" style="max-height:300px;">
            <table class="admin-table">
                <thead>
                    <tr>
                        <th>시각</th>
                        <th>증권사 · 계좌</th>
                        <th>방식</th>
                        <th>결과</th>
                        <th>변동 · 소요</th>
                        <th>메시지</th>
                    </tr>
                </thead>
                <tbody>${logRows || '<tr><td colspan="6" style="text-align:center; padding:1.25rem; color:#94a3b8;">아직 증권사 동기화 로그가 없습니다.</td></tr>'}</tbody>
            </table>
        </div>
    `;
}

async function saveAssetAiCheckupModels() {
    const providerEl = document.getElementById('adminAssetAiProvider');
    const geminiEl = document.getElementById('adminAssetGeminiModel');
    const localEl = document.getElementById('adminAssetLocalModel');
    try {
        const res = await fetch('/api/admin/asset/ai-checkup/settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                aiProvider: providerEl ? providerEl.value : 'local_first',
                geminiModel: geminiEl ? geminiEl.value : '',
                localModel: localEl ? localEl.value : ''
            })
        });
        const json = await res.json();
        alert(json?.message || '모델 설정이 저장되었습니다.');
    } catch (e) {
        console.error('자산 AI 모델 저장 오류:', e);
        alert('모델 설정 저장 중 오류가 발생했습니다.');
    }
}

async function toggleAssetAiCheckupSetting(key, value) {
    try {
        await fetch('/api/admin/asset/ai-checkup/settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [key]: Boolean(value) })
        });
    } catch (e) {
        console.error('자산 AI 점검 설정 변경 오류:', e);
    }
}

window.loadAssetAiCheckupAdmin = loadAssetAiCheckupAdmin;
window.renderAssetBrokerSyncAdmin = renderAssetBrokerSyncAdmin;
window.toggleAssetAiCheckupSetting = toggleAssetAiCheckupSetting;
window.saveAssetAiCheckupModels = saveAssetAiCheckupModels;
