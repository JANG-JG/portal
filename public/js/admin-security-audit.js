/**
 * JG Portal 통합 관리자 센터 - 관리자 작업 감사 로그 & 원클릭 보안 자가점검
 */
(function () {
    function esc(v) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(v ?? ''));
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function setText(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val ?? '-');
    }

    function methodBadge(method) {
        const m = String(method || '').toUpperCase();
        if (m === 'DELETE') return '<span class="badge-admin-chip" style="background:#fef2f2;color:#b91c1c;border-color:#fecaca;">DELETE</span>';
        if (m === 'PUT' || m === 'PATCH') return '<span class="badge-admin-chip" style="background:#fffbeb;color:#b45309;border-color:#fde68a;">' + esc(m) + '</span>';
        return '<span class="badge-admin-chip" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;">' + esc(m || 'POST') + '</span>';
    }

    function statusBadge(code) {
        const n = Number(code || 200);
        if (n >= 400) return '<span class="badge-admin-chip" style="background:#fef2f2;color:#b91c1c;border-color:#fecaca;">실패 (' + n + ')</span>';
        return '<span class="badge-admin-chip" style="background:#ecfdf5;color:#047857;border-color:#a7f3d0;">성공 (' + n + ')</span>';
    }

    async function loadAdminAuditLogs() {
        const tbody = document.getElementById('adminAuditLogsTableBody');
        if (!tbody) return;

        const statusSel = document.getElementById('adminAuditStatusFilter');
        const searchInput = document.getElementById('adminAuditSearchInput');
        const status = statusSel ? statusSel.value : 'all';
        const q = searchInput ? searchInput.value.trim() : '';

        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#64748b;">관리자 작업 감사 로그를 불러오는 중...</td></tr>';

        try {
            const params = new URLSearchParams({ limit: '60', status });
            if (q) params.set('q', q);
            const res = await fetch('/api/admin/security/audit-logs?' + params.toString(), { credentials: 'include' });
            const data = await res.json();
            if (!res.ok || !data.success) {
                tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#dc2626;">' + esc(data.message || '조회 실패') + '</td></tr>';
                return;
            }

            const s = data.summary || {};
            setText('auditSummaryTotal', (s.total ?? 0) + '건');
            setText('auditSummaryToday', (s.todayCount ?? 0) + '건');
            setText('auditSummaryFail', (s.failCount ?? 0) + '건');

            const logs = Array.isArray(data.logs) ? data.logs : [];
            if (logs.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.75rem; color:#64748b;">조건에 맞는 관리자 작업 기록이 없습니다. 설정 변경이나 백업 실행 시 자동으로 기록됩니다.</td></tr>';
                return;
            }

            tbody.innerHTML = logs.map((row) => {
                const detailHtml = row.detail
                    ? '<div style="font-size:0.76rem; color:#64748b; margin-top:0.2rem; word-break:break-all;">' + esc(row.detail) + '</div>'
                    : '';
                return `
                    <tr>
                        <td style="white-space:nowrap; font-size:0.8rem;">${esc(row.created_at || '-')}</td>
                        <td style="white-space:nowrap;"><strong>${esc(row.admin_user || 'admin')}</strong></td>
                        <td>
                            <div style="font-weight:700;">${esc(row.action_label || '-')}</div>
                            <div style="font-size:0.75rem; color:#64748b;">${methodBadge(row.method)} <code>${esc(row.path || '')}</code></div>
                            ${detailHtml}
                        </td>
                        <td style="white-space:nowrap;">${statusBadge(row.status_code)}</td>
                        <td style="white-space:nowrap; font-size:0.78rem; color:#64748b;">${esc(row.ip || '-')}</td>
                    </tr>
                `;
            }).join('');
        } catch (err) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#dc2626;">감사 로그를 불러오는 중 네트워크 오류가 발생했습니다.</td></tr>';
        }
    }

    function checkBadge(status) {
        if (status === 'pass') return '<span class="badge-admin-chip" style="background:#ecfdf5;color:#047857;border-color:#a7f3d0;">✅ 정상</span>';
        if (status === 'fail') return '<span class="badge-admin-chip" style="background:#fef2f2;color:#b91c1c;border-color:#fecaca;">🚨 조치 필요</span>';
        return '<span class="badge-admin-chip" style="background:#fffbeb;color:#b45309;border-color:#fde68a;">⚠️ 주의</span>';
    }

    async function runAdminSecuritySelfCheck() {
        const listEl = document.getElementById('securitySelfCheckList');
        const btn = document.getElementById('btnRunSecuritySelfCheck');
        if (!listEl) return;

        if (btn) {
            btn.disabled = true;
            btn.textContent = '⏳ 보안 자가점검 중...';
        }
        listEl.innerHTML = '<div style="text-align:center; padding:1.75rem; color:#64748b;">서버 파일 권한, 서명키 강도, 로그인 실패 이력, 백업 상태를 점검하고 있습니다...</div>';

        try {
            const res = await fetch('/api/admin/security/self-check', { credentials: 'include' });
            const data = await res.json();
            if (!res.ok || !data.success) {
                listEl.innerHTML = '<div style="text-align:center; padding:1.5rem; color:#dc2626;">' + esc(data.message || '자가점검 실행 실패') + '</div>';
                return;
            }

            const s = data.summary || {};
            setText('selfCheckScore', (s.score ?? 0) + '점');
            setText('selfCheckPass', (s.pass ?? 0) + '개');
            setText('selfCheckWarn', (s.warn ?? 0) + '개');
            setText('selfCheckFail', (s.fail ?? 0) + '개');
            setText('selfCheckTime', data.checkedAt ? '최근 점검: ' + data.checkedAt : '');

            const items = Array.isArray(data.items) ? data.items : [];
            listEl.innerHTML = items.map((item) => {
                const borderLeft = item.status === 'pass' ? '#10b981' : (item.status === 'fail' ? '#ef4444' : '#f59e0b');
                return `
                    <div class="security-check-item" style="border-left-color:${borderLeft};">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.4rem;">
                            <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
                                <span class="badge-admin-chip">${esc(item.category || '보안')}</span>
                                <strong class="security-check-item-title">${esc(item.title || '')}</strong>
                            </div>
                            ${checkBadge(item.status)}
                        </div>
                        <div class="security-check-item-detail">${esc(item.detail || '')}</div>
                        <div class="security-check-item-rec">💡 권장 조치: ${esc(item.recommendation || '')}</div>
                    </div>
                `;
            }).join('');
        } catch (err) {
            listEl.innerHTML = '<div style="text-align:center; padding:1.5rem; color:#dc2626;">보안 자가점검 중 네트워크 오류가 발생했습니다.</div>';
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🛡️ 보안 자가점검 다시 실행';
            }
        }
    }

    async function loadSecurityRuntimeStack() {
        const setT = (id, txt) => {
            const el = document.getElementById(id);
            if (el) el.textContent = txt;
        };
        try {
            const res = await fetch('/api/admin/security/runtime-stack', { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data || !data.success) return;

            const sso = data.sso || {};
            const rt = data.runtime || {};
            const net = data.network || {};
            const dbs = Array.isArray(data.databases) ? data.databases : [];

            setT('secPolicyCookieDomain', sso.cookieDomain ? `${sso.cookieDomain} (서브도메인 공유)` : '미설정');
            setT('secPolicyCookieFlags', sso.flags || '-');
            setT('secPolicyJwtTtl', sso.jwtTicketTtl || '-');

            setT('secStackCheckedAt', data.checkedAt ? `실시간 확인: ${data.checkedAt}` : '실시간 연동');
            setT('secStackNodeVer', `Node.js ${rt.nodeVersion || '-'} (Express)`);
            setT('secStackPythonVer', `${rt.pythonVersion || 'Python 3'} (Flask & Gunicorn)`);
            setT('secStackPm2Summary', rt.pm2Total > 0
                ? `${rt.pm2Online}/${rt.pm2Total}개 프로세스 온라인 (${(rt.pm2Names || []).join(', ')})`
                : 'PM2 프로세스 정보 확인 불가');

            const dbListEl = document.getElementById('secStackDbList');
            if (dbListEl) {
                if (dbs.length === 0) {
                    dbListEl.innerHTML = '<li><strong>SQLite 3 데이터베이스</strong><div style="font-size:0.78rem; color:#64748b;">감지된 활성 DB가 없습니다.</div></li>';
                } else {
                    const itemsHtml = dbs.map((d) =>
                        `<div style="font-size:0.78rem; color:#64748b;">• <code>${esc(d.filename)}</code> (${esc(d.label)}${d.isRemote ? ' · 원격' : ''})</div>`
                    ).join('');
                    dbListEl.innerHTML = `<li><strong>SQLite 3 독립 ${dbs.length}대 DB 아키텍처</strong>${itemsHtml}</li><li><strong>실시간 WAL 저널 & 원클릭 백업 지원</strong></li>`;
                }
            }

            setT('secStackTunnelStatus', net.tunnelOnline
                ? 'Cloudflare Zero Trust Tunnel (🟢 온라인 · https://j-jg.cc)'
                : 'Cloudflare Zero Trust Tunnel (🟡 프로세스 확인 필요)');
            setT('secStackProxyMode', net.reverseProxy || '직접 포트 노출 없음 (Cloudflare Tunnel 단일 진입)');
        } catch (err) {
            setT('secStackCheckedAt', '실시간 조회 실패');
        }
    }

    window.loadAdminAuditLogs = loadAdminAuditLogs;
    window.runAdminSecuritySelfCheck = runAdminSecuritySelfCheck;
    window.loadSecurityRuntimeStack = loadSecurityRuntimeStack;
})();
