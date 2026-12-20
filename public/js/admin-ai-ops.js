/**
 * ⚡ 관리자 로컬 AI 자동화 제어·이력 모듈 (admin-ai-ops.js)
 * - ON/OFF 전환 (/api/admin/ai/ops/toggle) 및 노트 9/HP17 통합 이력 조회
 */
(function () {
    'use strict';

    function safeEsc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function fmtKst(raw) {
        if (typeof window.formatAdminKst === 'function') return window.formatAdminKst(raw, 'short');
        return raw ? String(raw).replace('T', ' ').slice(5, 19) : '-';
    }

    const SOURCE_LABELS = {
        note9: '노트 9',
        hp17: 'HP17'
    };

    const JOB_LABELS = {
        morning_briefing: '아침 브리핑',
        weekly_report: '주간 리포트',
        watchdog_ai: '워치독 2보',
        'summarize:backup': '백업 힌트',
        'summarize:error': '오류 요약',
        'summarize:briefing': '브리핑 요약',
        'summarize:weekly': '주간 요약',
        'summarize:diff': '배포 diff 점검',
        'summarize:commit': '자동 커밋 메시지'
    };

    const STATUS_META = {
        ok: ['성공', 'ai-ops-badge-ok'],
        sent: ['발송 완료', 'ai-ops-badge-ok'],
        sent_ok: ['정상 발송', 'ai-ops-badge-ok'],
        tg_failed: ['알림 실패', 'ai-ops-badge-fail'],
        timeout: ['시간 초과', 'ai-ops-badge-fail'],
        offline: ['엔진 꺼짐', 'ai-ops-badge-warn'],
        disabled: ['비활성', ''],
        empty: ['빈 응답', 'ai-ops-badge-warn'],
        failed: ['오류', 'ai-ops-badge-fail'],
        error: ['오류', 'ai-ops-badge-fail'],
        blocked_url: ['주소 차단', 'ai-ops-badge-fail']
    };

    function formatDuration(ms) {
        const n = Number(ms);
        if (!Number.isFinite(n) || n <= 0) return '-';
        if (n < 1000) return `${Math.round(n)}ms`;
        return `${(n / 1000).toFixed(1)}초`;
    }

    function setTxt(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    }

    function renderToggle(config) {
        const cfg = config && typeof config === 'object' ? config : {};
        const enabled = cfg.enabled !== false;

        const btn = document.getElementById('aiOpsToggleBtn');
        if (btn) {
            btn.dataset.enabled = enabled ? '1' : '0';
            btn.setAttribute('aria-checked', enabled ? 'true' : 'false');
            btn.classList.toggle('is-on', enabled);
            btn.textContent = enabled ? '🟢 자동화 켜짐' : '⏸️ 자동화 일시 중지';
        }

        setTxt('aiOpsStatStatus', enabled ? '켜짐' : '일시 중지');
        if (cfg.updated_at) {
            const actor = cfg.updated_by ? `${cfg.updated_by} · ` : '';
            setTxt('aiOpsStatUpdated', `${actor}${fmtKst(cfg.updated_at)}`);
        } else {
            setTxt('aiOpsStatUpdated', '기본값(켜짐)');
        }

        const notice = document.getElementById('aiOpsEnvOverrideNotice');
        if (notice) {
            if (cfg.envOverride) {
                const envTxt = cfg.envEnabled === false ? '꺼짐(0)' : '켜짐(1)';
                notice.textContent = `참고: 서버 환경변수 OLLAMA_AUTO_ENABLED=${envTxt} 설정이 파일 설정보다 우선 적용 중입니다.`;
                notice.hidden = false;
            } else {
                notice.textContent = '';
                notice.hidden = true;
            }
        }
    }

    function renderLogs(logs, summary) {
        const s = summary && typeof summary === 'object' ? summary : {};
        const total = Number(s.total || 0);
        const n9 = Number(s.note9Count || 0);
        const hp17 = Number(s.hp17Count || 0);
        const okCount = Number(s.okCount || 0);
        const failCount = Number(s.failCount || 0);

        setTxt('aiOpsStatTotal', `${total.toLocaleString()}건`);
        setTxt('aiOpsStatSources', `노트 9 ${n9.toLocaleString()}건 · HP17 ${hp17.toLocaleString()}건`);
        setTxt('aiOpsStatResult', `${okCount.toLocaleString()} · ${failCount.toLocaleString()}`);
        setTxt('aiOpsStatLastTs', s.lastTs ? fmtKst(s.lastTs) : '기록 없음');

        const tbody = document.getElementById('aiOpsLogTableBody');
        if (!tbody) return;

        const rows = Array.isArray(logs) ? logs : [];
        if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1.25rem; color:#64748b;">아직 기록된 자동화 이벤트가 없습니다. 이상·오류가 발생하거나 강제 실행할 때만 기록됩니다.</td></tr>';
            return;
        }

        tbody.innerHTML = rows.map((row) => {
            const srcLabel = SOURCE_LABELS[row.source] || row.source || '-';
            const jobLabel = JOB_LABELS[row.job] || row.job || '-';
            const [stText, stCls] = STATUS_META[row.status] || [row.status || '기타', ''];
            const badgeCls = stCls ? `badge-admin-chip ${stCls}` : 'badge-admin-chip';
            const modelText = row.model ? row.model : '-';
            const detailText = row.detail ? row.detail : '-';

            return `
                <tr>
                    <td style="font-size:0.78rem; color:#64748b;">${safeEsc(fmtKst(row.ts))}</td>
                    <td><span class="badge-admin-chip">${safeEsc(srcLabel)}</span></td>
                    <td style="font-weight:600; font-size:0.82rem;">${safeEsc(jobLabel)}</td>
                    <td><span class="${badgeCls}">${safeEsc(stText)}</span></td>
                    <td style="font-size:0.78rem; font-family:monospace;">${safeEsc(modelText)}</td>
                    <td style="font-size:0.78rem; color:#64748b;">${safeEsc(formatDuration(row.duration_ms))}</td>
                    <td class="col-desc ai-ops-detail-cell" style="font-size:0.8rem;">${safeEsc(detailText)}</td>
                </tr>
            `;
        }).join('');
    }

    async function loadAdminAiOps() {
        if (typeof window.loadOllamaLiveStatus === 'function') {
            window.loadOllamaLiveStatus();
        }
        const sourceEl = document.getElementById('aiOpsFilterSource');
        const statusEl = document.getElementById('aiOpsFilterStatus');
        const source = sourceEl ? sourceEl.value : 'all';
        const status = statusEl ? statusEl.value : 'all';
        const tbody = document.getElementById('aiOpsLogTableBody');

        try {
            const qs = new URLSearchParams({ limit: '50', source, status });
            const res = await fetch(`/api/admin/ai/ops?${qs.toString()}`, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.message || '조회 실패');
            }
            renderToggle(data.config);
            renderLogs(data.logs, data.summary);
        } catch (err) {
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:1.25rem; color:#b91c1c;">로컬 AI 자동화 정보를 불러오지 못했습니다: ${safeEsc(err.message)}</td></tr>`;
            }
            if (typeof window.showToast === 'function') {
                window.showToast(`로컬 AI 자동화 조회 실패: ${err.message}`, true);
            }
        }
    }

    async function toggleAdminAiOps() {
        const btn = document.getElementById('aiOpsToggleBtn');
        if (!btn || btn.disabled) return;

        const current = btn.dataset.enabled !== '0';
        const nextEnabled = !current;
        btn.disabled = true;

        try {
            const res = await fetch('/api/admin/ai/ops/toggle', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: nextEnabled })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.message || '저장 실패');
            }
            renderToggle(data.config);
            if (typeof window.showToast === 'function') {
                window.showToast(data.message || '설정이 저장되었습니다.', false);
            }
        } catch (err) {
            if (typeof window.showToast === 'function') {
                window.showToast(`설정 변경 실패: ${err.message}`, true);
            }
        } finally {
            btn.disabled = false;
        }
    }

    window.loadAdminAiOps = loadAdminAiOps;
    window.toggleAdminAiOps = toggleAdminAiOps;
})();
