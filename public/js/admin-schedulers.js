/**
 * JG Portal 통합 관리자 센터 - 백그라운드 스케줄러 통합 관제 모듈
 * admin-schedulers.js
 */
(function () {
    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    async function loadAdminSchedulers() {
        const listEl = document.getElementById('adminSchedulersList');
        const metaEl = document.getElementById('adminSchedulersMeta');
        if (!listEl) return;

        try {
            const res = await fetch('/api/admin/schedulers', { cache: 'no-store' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!data || !data.success) throw new Error('INVALID_RESPONSE');

            if (metaEl) {
                const wb = data.webBotInfo
                    ? ` · 웹봇 활성 시드 ${data.webBotInfo.enabledSeeds}개 (누적 ${data.webBotInfo.totalDocs}건)`
                    : '';
                metaEl.textContent = `기준 시각: ${data.serverTime || '-'}${wb}`;
            }

            const jobs = Array.isArray(data.jobs) ? data.jobs : [];
            if (jobs.length === 0) {
                listEl.innerHTML = '<div style="padding:1rem; text-align:center; color:#64748b;">등록된 스케줄러가 없습니다.</div>';
                return;
            }

            listEl.innerHTML = jobs.map((job) => {
                const statusBadge = job.running
                    ? '<span style="background:#fef3c7; color:#92400e; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700;">⏳ 실행 중</span>'
                    : job.lastStatus === 'error'
                        ? '<span style="background:#fee2e2; color:#991b1b; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700;">⚠️ 최근 오류</span>'
                        : '<span style="background:#dcfce7; color:#166534; padding:2px 8px; border-radius:999px; font-size:0.72rem; font-weight:700;">🟢 대기/가동 중</span>';

                const lastRunHtml = job.lastManualRunAt
                    ? `<div style="margin-top:0.4rem; font-size:0.76rem; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:0.45rem; padding:0.4rem 0.6rem;">최근 수동 실행: <strong>${esc(job.lastManualRunAt)}</strong> (${job.lastDurationMs ?? 0}ms) — ${esc(job.lastResult || '')}</div>`
                    : '';

                const actionBtn = job.canRunNow
                    ? `<button type="button" class="btn-admin btn-admin-primary btn-admin-sm" style="min-height:36px; white-space:nowrap;" ${job.running ? 'disabled' : ''} onclick="runAdminSchedulerJob('${esc(job.id)}', this)">${job.running ? '⏳ 실행 중...' : '▶️ 지금 실행'}</button>`
                    : `<span style="font-size:0.75rem; color:#64748b; font-weight:600; white-space:nowrap;">상시 자동 감시</span>`;

                return (
                    `<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.85rem; flex-wrap:wrap; padding:0.9rem; border:1px solid #e2e8f0; border-radius:0.75rem; background:#ffffff; margin-bottom:0.65rem; box-sizing:border-box;">` +
                    `<div style="flex:1 1 240px; min-width:0;">` +
                    `<div style="display:flex; align-items:center; gap:0.45rem; flex-wrap:wrap;">` +
                    `<span style="font-size:0.7rem; font-weight:700; color:#4f46e5; background:#eef2ff; padding:2px 7px; border-radius:999px;">${esc(job.category)}</span>` +
                    `<strong style="font-size:0.92rem; color:#0f172a;">${esc(job.name)}</strong>` +
                    statusBadge +
                    `</div>` +
                    `<div style="margin-top:0.35rem; font-size:0.8rem; color:#475569;">${esc(job.description)}</div>` +
                    `<div style="margin-top:0.25rem; font-size:0.75rem; color:#64748b;">⏱️ 주기: <strong>${esc(job.schedule)}</strong></div>` +
                    lastRunHtml +
                    `</div>` +
                    `<div style="display:flex; align-items:center;">${actionBtn}</div>` +
                    `</div>`
                );
            }).join('');
        } catch (err) {
            listEl.innerHTML = '<div style="padding:1rem; text-align:center; color:#b91c1c;">스케줄러 상태를 불러오지 못했습니다.</div>';
        }
    }

    async function runAdminSchedulerJob(jobId, btnEl) {
        if (!jobId) return;
        const origText = btnEl ? btnEl.textContent : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = '⏳ 실행 중...';
        }
        try {
            const res = await fetch(`/api/admin/schedulers/${encodeURIComponent(jobId)}/run`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                if (typeof window.showAdminToast === 'function') {
                    window.showAdminToast(data.message || '스케줄러 작업이 완료되었습니다.', 'success');
                }
            } else {
                const msg = data.message || '스케줄러 실행에 실패했습니다.';
                if (typeof window.showAdminToast === 'function') window.showAdminToast(msg, 'error');
                else alert(msg);
            }
        } catch (e) {
            if (typeof window.showAdminToast === 'function') {
                window.showAdminToast('스케줄러 실행 요청 중 오류가 발생했습니다.', 'error');
            }
        } finally {
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.textContent = origText;
            }
            loadAdminSchedulers();
        }
    }

    window.loadAdminSchedulers = loadAdminSchedulers;
    window.runAdminSchedulerJob = runAdminSchedulerJob;
})();
