/**
 * JG Portal 통합 관리자 센터 - 혈압 & 자산 관리 서비스 제어 모듈
 * admin-health-asset.js
 */

// ========================================================
// 1. 혈압 관리 서비스 제어
// ========================================================

// 1-1. 혈압 관리 데이터 로드
async function loadBloodData() {
    try {
        const res = await fetch('/api/admin/blood/recent');
        const data = await res.json();
        if (!data.success) return;

        const tbody = document.getElementById('bloodRecentTableBody');
        if (!tbody) return;
        if (!data.records || data.records.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#64748b;">측정 기록이 없습니다.</td></tr>';
            return;
        }

        tbody.innerHTML = data.records.map(r => `
            <tr>
                <td><strong>${(r.measured_at || '').replace('T', ' ')}</strong></td>
                <td style="color:${r.systolic >= 135 ? '#ef4444' : '#1e293b'}; font-weight:700;">${r.systolic}</td>
                <td style="color:${r.diastolic >= 85 ? '#ef4444' : '#1e293b'}; font-weight:700;">${r.diastolic}</td>
                <td>${r.pulse}</td>
                <td>${r.medication_time ? `<span style="background:#e0e7ff; color:#3730a3; padding:2px 6px; border-radius:4px; font-size:0.8rem;">${r.medication_time.replace('T', ' ')}</span>` : '<span style="color:#94a3b8;">-</span>'}</td>
            </tr>
        `).join('');
    } catch (err) {
        console.error('혈압 데이터 로드 실패:', err);
    }
}

// 1-2. 혈압 SMTP 메일 테스트
async function testBloodSmtpEmail() {
    const btn = document.getElementById('btnTestEmail');
    const resultDiv = document.getElementById('emailTestResult');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '메일 발송 중...';
    }
    if (resultDiv) {
        resultDiv.innerHTML = '<span style="color:#64748b;">구글 SMTP 서버로 테스트 발송 중...</span>';
    }

    try {
        const res = await fetch('/api/admin/blood/test-email', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            if (resultDiv) resultDiv.innerHTML = `<span style="color:#059669; font-weight:600;">✅ ${data.message}</span>`;
            if (typeof window.showToast === 'function') window.showToast('테스트 메일이 성공적으로 전송되었습니다!');
        } else {
            if (resultDiv) resultDiv.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${data.message}</span>`;
        }
    } catch (err) {
        if (resultDiv) resultDiv.innerHTML = `<span style="color:#dc2626;">❌ 요청 오류: ${err.message}</span>`;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '📨 메일 전송 테스트 실행';
        }
    }
}

// 1-3. 혈압 CSV 데이터 복구
async function importBloodCsv() {
    const csvInput = document.getElementById('importCsvText');
    if (!csvInput) return;
    const csvData = csvInput.value.trim();
    if (!csvData) return alert('붙여넣을 CSV 데이터를 입력해주세요.');
    if (!confirm('기존 데이터와 대조하여 복구를 진행하시겠습니까?')) return;

    try {
        const res = await fetch('/api/admin/blood/import-csv', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ csvData })
        });
        const data = await res.json();
        if (data.success) {
            if (typeof window.showToast === 'function') window.showToast(`성공적으로 복구되었습니다! (추가된 건수: ${data.count}건)`);
            csvInput.value = '';
            loadBloodData();
        } else {
            if (typeof window.showToast === 'function') window.showToast(data.message, true);
        }
    } catch (err) {
        if (typeof window.showToast === 'function') window.showToast('복구 오류: ' + err.message, true);
    }
}

// 1-4. 혈압 대시보드 환경설정 로드
async function fetchBloodConfigs() {
    try {
        const res = await fetch('/api/admin/blood/configs');
        const data = await res.json();
        if (data.success && data.configs) {
            const c = data.configs;
            const highSys = document.getElementById('cfgHighSys');
            const highDia = document.getElementById('cfgHighDia');
            const lowSys = document.getElementById('cfgLowSys');
            const lowDia = document.getElementById('cfgLowDia');

            if (highSys) highSys.value = c.high_systolic || '135';
            if (highDia) highDia.value = c.high_diastolic || '85';
            if (lowSys) lowSys.value = c.low_systolic || '90';
            if (lowDia) lowDia.value = c.low_diastolic || '60';
        }
    } catch (err) {
        console.error('혈압 환경설정 로드 오류:', err);
    }
}

// 1-5. 혈압 대시보드 환경설정 저장
async function saveBloodConfigs(e) {
    if (e) e.preventDefault();
    const btn = document.getElementById('btnSaveBloodConfig');
    const originalText = btn ? btn.textContent : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ 저장 중...';
    }

    const payload = {
        high_systolic: document.getElementById('cfgHighSys') ? document.getElementById('cfgHighSys').value : '135',
        high_diastolic: document.getElementById('cfgHighDia') ? document.getElementById('cfgHighDia').value : '85',
        low_systolic: document.getElementById('cfgLowSys') ? document.getElementById('cfgLowSys').value : '90',
        low_diastolic: document.getElementById('cfgLowDia') ? document.getElementById('cfgLowDia').value : '60'
    };

    try {
        const res = await fetch('/api/admin/blood/configs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.success) {
            if (typeof window.showToast === 'function') window.showToast(data.message || '대시보드 환경설정이 성공적으로 저장되었습니다!');
        } else {
            if (typeof window.showToast === 'function') window.showToast(data.message || '저장 실패', true);
        }
    } catch (err) {
        if (typeof window.showToast === 'function') window.showToast('설정 저장 오류: ' + err.message, true);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
}

// ========================================================
// 2. 자산 관리 서비스 제어
// ========================================================

async function loadAssetData() {
    try {
        const res = await fetch('/api/admin/asset/summary');
        const data = await res.json();
        if (!data.success) return;

        const totalEl = document.getElementById('assetAdminTotalKrw');
        const countEl = document.getElementById('assetAdminAccountCount');
        const cacheEl = document.getElementById('assetAdminCacheInfo');
        if (totalEl) totalEl.textContent = data.totalKrw;
        if (countEl) countEl.textContent = `${data.accounts.length}개`;
        if (cacheEl && data.cacheStatus) {
            const rateTxt = data.cacheStatus.exchangeRate ? `₩${Math.round(data.cacheStatus.exchangeRate).toLocaleString()}` : '-';
            cacheEl.textContent = `${rateTxt} · ${data.cacheStatus.quoteCacheCount || 0}종목 캐시`;
        }

        // 계좌 목록
        const accTbody = document.getElementById('assetAccountsTableBody');
        if (accTbody) {
            accTbody.innerHTML = data.accounts.map(a => `
                <tr>
                    <td><strong>${escapeHtml(a.account_name)}</strong></td>
                    <td>${escapeHtml(a.broker || '-')}</td>
                    <td>${a.stockCount}개</td>
                    <td style="font-weight:700; color:#0f172a;">${a.totalFormatted}</td>
                </tr>
            `).join('');
        }

        // 종목 목록
        const stockTbody = document.getElementById('assetStocksTableBody');
        if (stockTbody) {
            stockTbody.innerHTML = data.assets.map(s => `
                <tr>
                    <td><strong style="color:#1e293b;">${escapeHtml(s.koreanName)}</strong></td>
                    <td><span style="font-size:0.8rem; background:#f1f5f9; padding:2px 6px; border-radius:4px;">${escapeHtml(s.symbol)}</span></td>
                    <td>${escapeHtml(s.asset_type || 'Stock')}</td>
                    <td>${s.quantity}</td>
                    <td>${s.formattedAvg}</td>
                    <td style="font-weight:700; color:#059669;">${s.formattedTotal}</td>
                </tr>
            `).join('');
        }
    } catch (err) {
        console.error('자산 데이터 로드 오류:', err);
    }
}

// 2-2. 시세 및 환율 캐시 즉시 새로고침
async function refreshAssetQuotesCache() {
    const btn = document.getElementById('btnRefreshAssetQuotes');
    const origText = btn ? btn.textContent : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ 실시간 시세·환율 불러오는 중...';
    }
    try {
        const res = await fetch('/api/admin/asset/refresh-quotes', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            if (typeof window.showToast === 'function') window.showToast(data.message || '시세 캐시가 새로고침되었습니다.');
            loadAssetData();
            if (document.getElementById('subpane-asset-events') && !document.getElementById('subpane-asset-events').classList.contains('hidden-pane')) {
                loadAssetEvents();
            }
        } else if (typeof window.showToast === 'function') {
            window.showToast(data.message || '시세 갱신 실패', true);
        }
    } catch (err) {
        if (typeof window.showToast === 'function') window.showToast('시세 갱신 오류: ' + err.message, true);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = origText || '🔄 실시간 시세·환율 즉시 새로고침';
        }
    }
}

// 2-3. 자산 웹훅·OCR·배당 이벤트 이력 로드
async function loadAssetEvents() {
    try {
        const res = await fetch('/api/admin/asset/events');
        const data = await res.json();
        if (!data.success) return;

        const whStat = data.webhookStats || {};
        const ocrStat = data.ocrStats || {};
        const divStat = data.dividendStats || {};
        const cs = data.cacheStatus || {};

        const setEl = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
        setEl('assetEvtWebhookStat', `${whStat.totalCount || 0}건 (반영 ${whStat.successCount || 0})`);
        setEl('assetEvtOcrStat', `${ocrStat.totalCount || 0}건 (${ocrStat.avgDurationMs ? (ocrStat.avgDurationMs / 1000).toFixed(1) + '초' : '0초'})`);
        setEl('assetEvtDivYearStat', `₩${(divStat.thisYearKrw || 0).toLocaleString()}`);
        setEl('assetEvtCacheStat', `₩${Math.round(cs.exchangeRate || 0).toLocaleString()} · ${cs.quoteCacheCount || 0}종목`);
        setEl('assetEvtDivMonthBadge', `이번 달 ₩${(divStat.thisMonthKrw || 0).toLocaleString()}`);

        const whBody = document.getElementById('assetWebhookLogsBody');
        if (whBody) {
            const logs = data.webhookLogs || [];
            if (logs.length === 0) {
                whBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#94a3b8;">아직 수신된 증권사 알림 내역이 없습니다.</td></tr>';
            } else {
                const badgeMap = {
                    BUY: ['매수 반영', '#dcfce7', '#166534'],
                    SELL: ['매도 반영', '#dbeafe', '#1e40af'],
                    DIVIDEND: ['배당 반영', '#fef3c7', '#92400e'],
                    TEST_SUCCESS: ['점검 성공', '#e0e7ff', '#3730a3'],
                    UNPARSED: ['미분류', '#f1f5f9', '#475569'],
                    TEMPLATE_ERROR: ['변수 점검', '#fef3c7', '#b45309'],
                    AUTH_ERROR: ['인증 차단', '#fee2e2', '#991b1b'],
                    ERROR: ['오류', '#fee2e2', '#991b1b']
                };
                whBody.innerHTML = logs.map(l => {
                    const [label, bg, fg] = badgeMap[l.parsed_status] || [l.parsed_status || '수신', '#f1f5f9', '#334155'];
                    let summary = '-';
                    try {
                        const pd = JSON.parse(l.parsed_data || '{}');
                        const p = pd.parse || pd;
                        if (p.symbol) summary = `${p.symbol}${p.quantity ? ' · ' + p.quantity + '주' : ''}${pd.targetAccId ? ' (계좌 #' + pd.targetAccId + ')' : ''}`;
                        else if (p.reason) summary = String(p.reason).slice(0, 50);
                    } catch (_) {}
                    return `<tr>
                        <td style="white-space:nowrap; font-size:0.8rem; color:#64748b;">${escapeHtml(typeof formatAdminKst === 'function' ? formatAdminKst(l.created_at) : (l.created_at || '-'))}</td>
                        <td><strong>${escapeHtml(l.sender || '-')}</strong></td>
                        <td><span style="background:${bg}; color:${fg}; padding:2px 7px; border-radius:999px; font-size:0.74rem; font-weight:700; white-space:nowrap;">${escapeHtml(label)}</span></td>
                        <td style="max-width:260px; word-break:break-word; font-size:0.82rem;">
                            ${l.title ? `<div style="font-weight:700; color:#1e293b;">${escapeHtml(l.title)}</div>` : ''}
                            <div style="color:#475569;">${escapeHtml((l.body || '').slice(0, 90))}</div>
                        </td>
                        <td style="font-size:0.8rem; color:#334155;">${escapeHtml(summary)}</td>
                    </tr>`;
                }).join('');
            }
        }

        const ocrBody = document.getElementById('assetOcrLogsBody');
        if (ocrBody) {
            const oLogs = data.ocrLogs || [];
            if (oLogs.length === 0) {
                ocrBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#94a3b8;">아직 계좌 사진·알림톡 판독 기록이 없습니다.</td></tr>';
            } else {
                ocrBody.innerHTML = oLogs.map(o => {
                    const isOk = o.status === 'completed' || o.status === 'partial';
                    const typeTxt = o.scan_type === 'quick_talk' ? '문자 붙여넣기' : `사진 OCR (${o.file_count || 1}장)`;
                    let detail = `${o.parsed_count || 0}건 추출`;
                    try {
                        const s = JSON.parse(o.summary_json || '{}');
                        if (Array.isArray(s.symbols) && s.symbols.length > 0) detail = s.symbols.join(', ');
                        else if (s.reason) detail = s.reason;
                    } catch (_) {}
                    return `<tr>
                        <td style="white-space:nowrap; font-size:0.78rem; color:#64748b;">${escapeHtml(typeof formatAdminKst === 'function' ? formatAdminKst(o.created_at) : (o.created_at || '-'))}</td>
                        <td style="font-size:0.82rem;">${escapeHtml(typeTxt)}</td>
                        <td><span style="background:${isOk ? '#dcfce7' : '#fee2e2'}; color:${isOk ? '#166534' : '#991b1b'}; padding:2px 6px; border-radius:999px; font-size:0.73rem; font-weight:700;">${isOk ? '성공' : '실패'}</span></td>
                        <td style="font-size:0.8rem;">${o.duration_ms ? (o.duration_ms / 1000).toFixed(2) + '초' : '-'}</td>
                        <td style="font-size:0.8rem; color:#334155;">${escapeHtml(detail)}</td>
                    </tr>`;
                }).join('');
            }
        }

        const divBody = document.getElementById('assetDividendsBody');
        if (divBody) {
            const divs = data.dividends || [];
            if (divs.length === 0) {
                divBody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1.5rem; color:#94a3b8;">등록된 배당금 입금 내역이 없습니다.</td></tr>';
            } else {
                divBody.innerHTML = divs.map(d => {
                    const isUsd = String(d.currency || 'KRW').toUpperCase() === 'USD';
                    const amtTxt = isUsd ? `$${Number(d.net_amount || 0).toFixed(2)}` : `₩${Math.round(Number(d.net_amount || 0)).toLocaleString()}`;
                    return `<tr>
                        <td style="white-space:nowrap; font-size:0.8rem;">${escapeHtml(d.dividend_date || '-')}</td>
                        <td><strong>${escapeHtml(d.koreanName || d.symbol)}</strong></td>
                        <td style="font-weight:700; color:#059669;">${escapeHtml(amtTxt)}</td>
                        <td style="font-size:0.8rem; color:#475569;">${escapeHtml(d.account_name || '-')}</td>
                    </tr>`;
                }).join('');
            }
        }
    } catch (err) {
        console.error('자산 이벤트 이력 로드 오류:', err);
    }
}

// 1-6. 혈압계 사진 판독(OCR) 및 약 챙겨먹기·병원 일정 알림 발송 이력 로드
async function loadBloodEvents() {
    try {
        const res = await fetch('/api/admin/blood/events');
        const data = await res.json();
        if (!data.success) return;

        const os = data.ocrStats || {};
        const ns = data.notifStats || {};
        const setEl = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
        setEl('bloodEvtOcrTotal', `${os.totalCount || 0}건`);
        setEl('bloodEvtOcrRate', `${os.successRate ?? 100}%`);
        setEl('bloodEvtOcrAvgMs', os.avgDurationMs ? `${(os.avgDurationMs / 1000).toFixed(2)}초` : '0초');
        setEl('bloodEvtNotifTotal', `${ns.totalCount || 0}건`);
        setEl('bloodNotifSubSummary', `약 챙겨먹기 ${ns.medCount || 0}건 · 병원 일정 ${ns.hospCount || 0}건 · 혈압 재기 ${ns.bpCount || 0}건`);

        const ocrBody = document.getElementById('bloodOcrLogsBody');
        if (ocrBody) {
            const logs = data.ocrLogs || [];
            if (logs.length === 0) {
                ocrBody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:1.5rem; color:#94a3b8;">아직 혈압계 사진 판독 기록이 없습니다.</td></tr>';
            } else {
                ocrBody.innerHTML = logs.map(l => {
                    const isOk = l.status === 'completed';
                    const bpTxt = (l.systolic || l.diastolic)
                        ? `${l.systolic ?? '-'} / ${l.diastolic ?? '-'} mmHg${l.pulse ? ` (${l.pulse}회)` : ''}`
                        : '-';
                    return `<tr>
                        <td style="white-space:nowrap; font-size:0.8rem; color:#64748b;">${escapeHtml(typeof formatAdminKst === 'function' ? formatAdminKst(l.created_at) : (l.created_at || '-'))}</td>
                        <td><strong>${escapeHtml(l.username || 'admin')}</strong></td>
                        <td><span style="background:${isOk ? '#dcfce7' : '#fee2e2'}; color:${isOk ? '#166534' : '#991b1b'}; padding:2px 7px; border-radius:999px; font-size:0.74rem; font-weight:700;">${isOk ? '인식 성공' : '재촬영 안내'}</span></td>
                        <td style="font-weight:700; color:#1e293b;">${escapeHtml(bpTxt)}</td>
                        <td style="font-size:0.8rem;">${l.duration_ms ? (l.duration_ms / 1000).toFixed(2) + '초' : '-'}</td>
                        <td style="font-size:0.8rem; color:#475569;">${escapeHtml(l.message || '-')}</td>
                    </tr>`;
                }).join('');
            }
        }

        const notifBody = document.getElementById('bloodNotifLogsBody');
        if (notifBody) {
            const nLogs = data.notificationLogs || [];
            if (nLogs.length === 0) {
                notifBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#94a3b8;">발송된 건강·병원 일정 알림 기록이 없습니다.</td></tr>';
            } else {
                const typeMap = {
                    medication: ['💊 약 챙겨먹기', '#e0e7ff', '#3730a3'],
                    hospital: ['🏥 병원 일정', '#dcfce7', '#166534'],
                    blood_pressure: ['🩸 혈압 재기', '#fce7f3', '#9d174d']
                };
                notifBody.innerHTML = nLogs.map(n => {
                    const [label, bg, fg] = typeMap[n.type] || ['🔔 건강 알림', '#f1f5f9', '#334155'];
                    return `<tr>
                        <td style="white-space:nowrap; font-size:0.8rem; color:#64748b;">${escapeHtml(typeof formatAdminKst === 'function' ? formatAdminKst(n.created_at) : (n.created_at || '-'))}</td>
                        <td><span style="background:${bg}; color:${fg}; padding:2px 7px; border-radius:999px; font-size:0.74rem; font-weight:700; white-space:nowrap;">${escapeHtml(label)}</span></td>
                        <td><strong>${escapeHtml(n.user_id || 'admin')}</strong></td>
                        <td style="max-width:280px; word-break:break-word; font-size:0.82rem;">
                            <div style="font-weight:700; color:#1e293b;">${escapeHtml(n.title || '-')}</div>
                            <div style="color:#475569;">${escapeHtml((n.body || '').slice(0, 90))}</div>
                        </td>
                        <td style="font-size:0.78rem;">${n.is_read ? '<span style="color:#059669; font-weight:600;">확인함</span>' : '<span style="color:#94a3b8;">발송됨</span>'}</td>
                    </tr>`;
                }).join('');
            }
        }
    } catch (err) {
        console.error('건강 이벤트 이력 로드 오류:', err);
    }
}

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

const _origLoadAssetEvents = loadAssetEvents;
loadAssetEvents = async function (...args) {
    await _origLoadAssetEvents.apply(this, args);
    await loadAssetAiCheckupAdmin();
};

window.loadBloodEvents = loadBloodEvents;
window.loadAssetEvents = loadAssetEvents;
window.refreshAssetQuotesCache = refreshAssetQuotesCache;
window.loadAssetAiCheckupAdmin = loadAssetAiCheckupAdmin;
window.toggleAssetAiCheckupSetting = toggleAssetAiCheckupSetting;
window.saveAssetAiCheckupModels = saveAssetAiCheckupModels;
