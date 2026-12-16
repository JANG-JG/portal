/**
 * ==============================================================================
 * 관리자 학습실 「말하는 종합장」 설정 · 통계 · 인식 로그 패널
 * (admin-study-notebook.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 | [규칙 6] 360px 모바일 대응
 * [규칙 11] 관리자 ON/OFF, 일일 한도 조절, AI/폴백 로그 모니터링
 * ==============================================================================
 */
(function () {
    'use strict';

    const esc = (v) => String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const toast = (msg, isErr = false) => {
        if (typeof window.showAdminToast === 'function') window.showAdminToast(msg, isErr ? 'error' : 'success');
        else if (typeof window.showToast === 'function') window.showToast(msg, isErr ? 'error' : 'success');
    };

    function fmtTime(dt) {
        return esc(String(dt || '-').replace('T', ' ').slice(0, 16));
    }

    function renderNotebookAdminPanel(data) {
        const mount = document.getElementById('studyNotebookAdminMount');
        if (!mount) return;

        const cfg = data.config || { enabled: true, dailyLimit: 30 };
        const st = data.stats || { todayCount: 0, weekCount: 0, weekFallbackCount: 0, totalSavedWords: 0 };
        const logs = Array.isArray(data.recentLogs) ? data.recentLogs : [];

        mount.innerHTML = `
            <div class="admin-card" style="margin-bottom:1rem; box-sizing:border-box; max-width:100%;">
                <div class="admin-card-header" style="flex-wrap:wrap; gap:0.5rem;">
                    <div>
                        <h3 style="margin:0;">📒 말하는 종합장 관리 &amp; 손글씨 인식 로그</h3>
                        <p style="margin:0.2rem 0 0; font-size:0.78rem; color:#64748b;">
                            Gemini Vision 우선 · 로컬 Ollama 자동 폴백 상태를 확인하고, 기능 ON/OFF 및 아이당 일일 읽기 한도를 조절합니다.
                        </p>
                    </div>
                    <button type="button" class="btn-admin btn-admin-outline btn-admin-sm" onclick="loadAdminStudyNotebook()">🔄 새로고침</button>
                </div>

                <div style="display:flex; flex-wrap:wrap; gap:0.75rem; align-items:center; background:#f8fafc; border:1px solid #e2e8f0; border-radius:0.7rem; padding:0.75rem; margin-top:0.7rem; box-sizing:border-box;">
                    <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; font-weight:700; cursor:pointer;">
                        <input type="checkbox" id="chkAdminNotebookEnabled" ${cfg.enabled ? 'checked' : ''}>
                        📒 말하는 종합장 글씨 읽기 사용
                    </label>
                    <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; font-weight:700;">
                        일일 한도(아이당):
                        <input type="number" id="inpAdminNotebookLimit" min="5" max="200" value="${Number(cfg.dailyLimit || 30)}" style="width:72px; padding:0.3rem 0.45rem; border:1px solid #cbd5e1; border-radius:0.4rem; background:#fff;">
                        회
                    </label>
                    <button type="button" class="btn-admin btn-admin-primary btn-admin-sm" onclick="saveAdminStudyNotebookSettings()">💾 설정 저장</button>
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(120px, 1fr)); gap:0.55rem; margin-top:0.7rem;">
                    <div style="background:#fff; border:1px solid #e2e8f0; border-radius:0.65rem; padding:0.65rem;">
                        <div style="font-size:0.75rem; color:#64748b;">오늘 인식</div>
                        <div style="font-size:1.15rem; font-weight:800; color:#0f172a;">${Number(st.todayCount || 0)}회</div>
                    </div>
                    <div style="background:#fff; border:1px solid #e2e8f0; border-radius:0.65rem; padding:0.65rem;">
                        <div style="font-size:0.75rem; color:#64748b;">최근 7일 인식</div>
                        <div style="font-size:1.15rem; font-weight:800; color:#0f172a;">${Number(st.weekCount || 0)}회</div>
                    </div>
                    <div style="background:#fff; border:1px solid #e2e8f0; border-radius:0.65rem; padding:0.65rem;">
                        <div style="font-size:0.75rem; color:#64748b;">7일 Ollama 폴백</div>
                        <div style="font-size:1.15rem; font-weight:800; color:#0f172a;">${Number(st.weekFallbackCount || 0)}회</div>
                    </div>
                    <div style="background:#fff; border:1px solid #e2e8f0; border-radius:0.65rem; padding:0.65rem;">
                        <div style="font-size:0.75rem; color:#64748b;">단어장 누적</div>
                        <div style="font-size:1.15rem; font-weight:800; color:#0f172a;">${Number(st.totalSavedWords || 0)}개</div>
                    </div>
                </div>

                <div style="overflow-x:auto; margin-top:0.75rem;">
                    <table style="width:100%; border-collapse:collapse; font-size:0.78rem; min-width:520px;">
                        <thead>
                            <tr style="background:#f8fafc; border-bottom:1px solid #e2e8f0; text-align:left; color:#475569;">
                                <th style="padding:0.45rem;">시각</th>
                                <th style="padding:0.45rem;">아이</th>
                                <th style="padding:0.45rem;">모드/언어</th>
                                <th style="padding:0.45rem;">인식 결과</th>
                                <th style="padding:0.45rem;">엔진</th>
                                <th style="padding:0.45rem;">지연</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${logs.length ? logs.slice(0, 15).map((r) => `
                                <tr style="border-bottom:1px solid #f1f5f9;">
                                    <td style="padding:0.4rem; color:#64748b;">${fmtTime(r.createdAt)}</td>
                                    <td style="padding:0.4rem; font-weight:700;">${esc(r.childId)}</td>
                                    <td style="padding:0.4rem;">${r.mode === 'trace' ? '따라쓰기' : '자유쓰기'} · ${r.lang === 'en' ? '영어' : '한글'}</td>
                                    <td style="padding:0.4rem; font-weight:700; color:${r.errorMsg ? '#dc2626' : '#0f172a'};">${r.errorMsg ? `오류: ${esc(r.errorMsg)}` : (r.readable ? esc(r.recognizedText) : '(인식 불가)')}</td>
                                    <td style="padding:0.4rem;">${esc(r.engine)}${r.fallbackUsed ? ' (폴백)' : ''}</td>
                                    <td style="padding:0.4rem; color:#64748b;">${Number(r.latencyMs || 0)}ms</td>
                                </tr>
                            `).join('') : `<tr><td colspan="6" style="padding:0.7rem; text-align:center; color:#94a3b8;">아직 말하는 종합장 인식 이력이 없습니다.</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    async function loadAdminStudyNotebook() {
        const mount = document.getElementById('studyNotebookAdminMount');
        if (!mount) return;
        try {
            const res = await fetch('/api/admin/study/notebook', { credentials: 'same-origin' });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success !== false) {
                renderNotebookAdminPanel(data);
            }
        } catch (err) {
            console.warn('관리자 말하는 종합장 조회 실패:', err);
        }
    }

    async function saveAdminStudyNotebookSettings() {
        const enabled = Boolean(document.getElementById('chkAdminNotebookEnabled')?.checked);
        const dailyLimit = parseInt(document.getElementById('inpAdminNotebookLimit')?.value || '30', 10);
        try {
            const res = await fetch('/api/admin/study/notebook/settings', {
                method: 'PUT',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled, dailyLimit })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false) {
                toast(data.message || '설정을 저장하지 못했습니다.', true);
                return;
            }
            toast('말하는 종합장 설정을 저장했습니다.');
            loadAdminStudyNotebook();
        } catch (_) {
            toast('설정 저장 중 오류가 발생했습니다.', true);
        }
    }

    window.loadAdminStudyNotebook = loadAdminStudyNotebook;
    window.saveAdminStudyNotebookSettings = saveAdminStudyNotebookSettings;

    document.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('[data-subpane="subpane-study-missions"], [data-tab="study"]');
        if (btn) {
            setTimeout(() => {
                if (document.getElementById('studyNotebookAdminMount')) loadAdminStudyNotebook();
            }, 120);
        }
    });

    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => {
            if (document.getElementById('studyNotebookAdminMount')) loadAdminStudyNotebook();
        }, 500);
    });
})();
