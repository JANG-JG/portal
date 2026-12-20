/**
 * 🔍 백업 복구 리허설(Dry-Run) 및 2차 확인 안전 복구 UI 모듈 (admin-backup-restore.js)
 * - 네이티브 <dialog> showModal() 기반 2차 확인 (취소 버튼 autofocus, ESC 기본 닫기 지원)
 * - 이벤트 위임으로 인라인 onclick 및 문자열 이스케이프 오류 원천 차단
 */
(function () {
    'use strict';

    let lastReport = null;
    let pendingRestore = null;

    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(msg, isError) {
        if (typeof window.showToast === 'function') {
            window.showToast(msg, Boolean(isError));
        } else if (isError) {
            console.error(msg);
        }
    }

    function fmtBytes(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n <= 0) return '-';
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function fmtDelta(delta) {
        if (delta === null || delta === undefined || Number.isNaN(Number(delta))) return '-';
        const n = Number(delta);
        if (n === 0) return '0';
        return n > 0 ? `+${n.toLocaleString()}` : n.toLocaleString();
    }

    function renderTargetStatusBadge(target) {
        if (target.status === 'ok') {
            return '<span class="admin-badge admin-badge-success">정상</span>';
        }
        if (target.status === 'missing') {
            return '<span class="admin-badge admin-badge-warning">미포함</span>';
        }
        return '<span class="admin-badge admin-badge-danger">손상 의심</span>';
    }

    function renderReport(report) {
        lastReport = report;
        const card = document.getElementById('backupVerifyReportCard');
        const meta = document.getElementById('backupVerifyReportMeta');
        const tbody = document.getElementById('backupVerifyTableBody');
        const detailsArea = document.getElementById('backupVerifyDetailsArea');
        if (!card || !meta || !tbody) return;

        const sum = report.summary || {};
        const overallBadge = report.allIntegrityOk
            ? '<span class="admin-badge admin-badge-success">전수 무결성 통과</span>'
            : '<span class="admin-badge admin-badge-danger">확인 필요</span>';

        meta.innerHTML = [
            `<div class="backup-verify-meta-row">`,
            overallBadge,
            `<span class="font-mono" style="font-weight:700; word-break:break-all;">${esc(report.filename)}</span>`,
            `<span class="ai-ops-sub">검증 ${esc(report.verifiedAt || '-')} · ${Number(report.elapsedMs || 0)}ms · 정상 ${Number(sum.okCount || 0)} / 누락 ${Number(sum.missingCount || 0)} / 오류 ${Number(sum.failedCount || 0)}</span>`,
            `</div>`
        ].join('');

        const targets = Array.isArray(report.targets) ? report.targets : [];
        if (targets.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1rem; color:#64748b;">검증 가능한 DB 항목이 없습니다.</td></tr>';
        } else {
            tbody.innerHTML = targets.map((t) => {
                const liveText = t.liveAvailable ? `${Number(t.liveTotalRows || 0).toLocaleString()}건` : '비교 불가';
                const deltaText = t.liveAvailable ? fmtDelta(t.rowDelta) : '-';
                const deltaStyle = t.rowDelta && t.rowDelta !== 0 ? 'font-weight:700; color:#b45309;' : 'color:#64748b;';
                const canRestore = t.status === 'ok';
                return `
                    <tr>
                        <td>
                            <div style="font-weight:700;">${esc(t.label)}</div>
                            <div class="ai-ops-sub font-mono">${esc(t.archiveDb)} · ${esc(fmtBytes(t.backupSizeBytes))}</div>
                        </td>
                        <td><span class="badge-admin-chip">${esc(t.hostLabel || t.host)}</span></td>
                        <td>${renderTargetStatusBadge(t)}</td>
                        <td class="font-mono">${t.status === 'missing' ? '-' : `${Number(t.backupTotalRows || 0).toLocaleString()}건`}</td>
                        <td class="font-mono">${esc(liveText)}</td>
                        <td class="font-mono" style="${deltaStyle}">${esc(deltaText)}</td>
                        <td style="text-align:right;">
                            <div class="backup-row-actions">
                                ${t.tables && t.tables.length > 0
                                    ? `<button type="button" class="btn-admin btn-admin-outline btn-admin-xs" data-backup-detail="${esc(t.id)}">테이블</button>`
                                    : ''}
                                ${canRestore
                                    ? `<button type="button" class="btn-admin btn-admin-danger btn-admin-xs" data-backup-restore="${esc(t.id)}">♻️ 복구</button>`
                                    : ''}
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');
        }

        if (detailsArea) {
            detailsArea.hidden = true;
            detailsArea.innerHTML = '';
        }
        card.hidden = false;
    }

    function toggleTableDetails(targetId) {
        if (!lastReport || !Array.isArray(lastReport.targets)) return;
        const detailsArea = document.getElementById('backupVerifyDetailsArea');
        if (!detailsArea) return;

        if (!detailsArea.hidden && detailsArea.dataset.targetId === targetId) {
            detailsArea.hidden = true;
            detailsArea.dataset.targetId = '';
            return;
        }

        const t = lastReport.targets.find((item) => item.id === targetId);
        if (!t || !Array.isArray(t.tables) || t.tables.length === 0) return;

        const rowsHtml = t.tables.map((r) => {
            const b = r.backupRows === null ? '-' : Number(r.backupRows).toLocaleString();
            const l = r.liveRows === null ? '-' : Number(r.liveRows).toLocaleString();
            const d = fmtDelta(r.delta);
            const cls = r.delta && r.delta !== 0 ? 'font-weight:700; color:#b45309;' : 'color:#64748b;';
            return `<tr><td class="font-mono">${esc(r.name)}</td><td class="font-mono">${esc(b)}</td><td class="font-mono">${esc(l)}</td><td class="font-mono" style="${cls}">${esc(d)}</td></tr>`;
        }).join('');

        detailsArea.dataset.targetId = targetId;
        detailsArea.innerHTML = `
            <div class="backup-detail-header">
                <strong>${esc(t.label)} (${esc(t.archiveDb)}) 테이블별 행 수 비교</strong>
                <span class="ai-ops-sub">총 ${Number(t.totalTableCount || 0)}개 중 차이 ${Number(t.changedTableCount || 0)}개 (상위 ${t.tables.length}개 표시)</span>
            </div>
            <div class="table-responsive" style="margin-top:0.5rem;">
                <table class="admin-table">
                    <thead><tr><th>테이블명</th><th>백업</th><th>운영</th><th>차이</th></tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        `;
        detailsArea.hidden = false;
    }

    async function runBackupDryRunVerify(filename, triggerBtn) {
        if (!filename) return;
        const card = document.getElementById('backupVerifyReportCard');
        const meta = document.getElementById('backupVerifyReportMeta');
        const tbody = document.getElementById('backupVerifyTableBody');

        const prevText = triggerBtn ? triggerBtn.textContent : '';
        if (triggerBtn) {
            triggerBtn.disabled = true;
            triggerBtn.textContent = '검증 중...';
        }
        if (card && meta && tbody) {
            card.hidden = false;
            meta.textContent = `${filename} 아카이브를 임시 폴더에 풀어 무결성과 테이블 행 수를 비교하고 있습니다...`;
            tbody.innerHTML = '';
        }

        try {
            const res = await fetch('/api/admin/backup/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                const msg = (data && data.message) || '백업 검증에 실패했습니다.';
                if (meta) meta.textContent = msg;
                notify(msg, true);
                return;
            }
            renderReport(data.report);
            notify(data.report.allIntegrityOk ? '백업 복구 리허설 검증이 정상 통과했습니다.' : '일부 DB에서 무결성 확인이 필요합니다.', !data.report.allIntegrityOk);
        } catch (_) {
            if (meta) meta.textContent = '검증 요청 중 네트워크 오류가 발생했습니다.';
            notify('백업 검증 요청 중 오류가 발생했습니다.', true);
        } finally {
            if (triggerBtn) {
                triggerBtn.disabled = false;
                triggerBtn.textContent = prevText || '🔍 검증';
            }
        }
    }

    function openRestoreDialog(targetId) {
        if (!lastReport || !Array.isArray(lastReport.targets)) return;
        const target = lastReport.targets.find((t) => t.id === targetId);
        if (!target || target.status !== 'ok') return;

        const dialog = document.getElementById('backupRestoreConfirmDialog');
        const summaryBox = document.getElementById('backupRestoreSummaryBox');
        const expectedEl = document.getElementById('backupRestoreExpectedId');
        const input = document.getElementById('backupRestoreConfirmInput');
        const errEl = document.getElementById('backupRestoreConfirmError');
        const submitBtn = document.getElementById('backupRestoreSubmitBtn');
        if (!dialog || !summaryBox || !expectedEl || !input || !errEl || !submitBtn) return;

        pendingRestore = { filename: lastReport.filename, target };
        expectedEl.textContent = target.id;
        input.value = '';
        input.removeAttribute('aria-invalid');
        errEl.textContent = '';
        submitBtn.disabled = false;
        submitBtn.textContent = '♻️ 스냅샷 저장 후 복구 실행';

        const diffText = target.liveAvailable
            ? `백업 ${Number(target.backupTotalRows || 0).toLocaleString()}건 / 운영 ${Number(target.liveTotalRows || 0).toLocaleString()}건 (차이 ${fmtDelta(target.rowDelta)})`
            : `백업 ${Number(target.backupTotalRows || 0).toLocaleString()}건 (운영 비교 불가)`;

        summaryBox.innerHTML = [
            `<div><strong>백업 파일:</strong> <span class="font-mono">${esc(lastReport.filename)}</span></div>`,
            `<div><strong>복구 대상:</strong> ${esc(target.label)} (${esc(target.hostLabel)} · <span class="font-mono">${esc(target.archiveDb)}</span>)</div>`,
            `<div><strong>행 수 정보:</strong> ${esc(diffText)}</div>`,
            target.delayedReload
                ? '<div class="ai-ops-sub" style="margin-top:0.25rem;">※ 포털은 응답 완료 후 약 1.5초 뒤 자동으로 다시 시작됩니다.</div>'
                : ''
        ].join('');

        dialog.showModal();
    }

    async function handleRestoreSubmit(event) {
        event.preventDefault();
        if (!pendingRestore) return;

        const dialog = document.getElementById('backupRestoreConfirmDialog');
        const input = document.getElementById('backupRestoreConfirmInput');
        const errEl = document.getElementById('backupRestoreConfirmError');
        const submitBtn = document.getElementById('backupRestoreSubmitBtn');
        if (!dialog || !input || !errEl || !submitBtn) return;

        const typed = input.value.trim();
        if (typed !== pendingRestore.target.id) {
            errEl.textContent = `확인 입력이 일치하지 않습니다. '${pendingRestore.target.id}'를 정확히 입력해 주세요.`;
            input.setAttribute('aria-invalid', 'true');
            input.focus();
            return;
        }

        errEl.textContent = '';
        input.removeAttribute('aria-invalid');
        submitBtn.disabled = true;
        submitBtn.textContent = '복구 실행 중...';

        try {
            const res = await fetch('/api/admin/backup/restore', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename: pendingRestore.filename,
                    targetId: pendingRestore.target.id,
                    confirmTargetId: typed
                })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                const msg = (data && data.message) || '백업 복구에 실패했습니다.';
                errEl.textContent = msg;
                notify(msg, true);
                submitBtn.disabled = false;
                submitBtn.textContent = '♻️ 스냅샷 저장 후 복구 실행';
                return;
            }

            dialog.close('restored');
            notify(data.message || '복구가 완료되었습니다.', false);
            if (typeof window.loadBackupAdminStatus === 'function') {
                setTimeout(() => window.loadBackupAdminStatus(), data.result && data.result.delayedReload ? 3500 : 1200);
            }
        } catch (_) {
            errEl.textContent = '복구 요청 중 네트워크 오류가 발생했습니다.';
            notify('복구 요청 중 오류가 발생했습니다.', true);
            submitBtn.disabled = false;
            submitBtn.textContent = '♻️ 스냅샷 저장 후 복구 실행';
        }
    }

    function bindEvents() {
        const archiveBody = document.getElementById('backupArchivesTableBody');
        if (archiveBody && !archiveBody.dataset.restoreBound) {
            archiveBody.dataset.restoreBound = '1';
            archiveBody.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-backup-verify]');
                if (!btn) return;
                runBackupDryRunVerify(btn.dataset.backupVerify, btn);
            });
        }

        const reportCard = document.getElementById('backupVerifyReportCard');
        if (reportCard && !reportCard.dataset.restoreBound) {
            reportCard.dataset.restoreBound = '1';
            reportCard.addEventListener('click', (e) => {
                const detailBtn = e.target.closest('[data-backup-detail]');
                if (detailBtn) {
                    toggleTableDetails(detailBtn.dataset.backupDetail);
                    return;
                }
                const restoreBtn = e.target.closest('[data-backup-restore]');
                if (restoreBtn) {
                    openRestoreDialog(restoreBtn.dataset.backupRestore);
                }
            });
        }

        const closeBtn = document.getElementById('backupVerifyCloseBtn');
        if (closeBtn && !closeBtn.dataset.restoreBound) {
            closeBtn.dataset.restoreBound = '1';
            closeBtn.addEventListener('click', () => {
                const card = document.getElementById('backupVerifyReportCard');
                if (card) card.hidden = true;
            });
        }

        const dialog = document.getElementById('backupRestoreConfirmDialog');
        const cancelBtn = document.getElementById('backupRestoreCancelBtn');
        const form = document.getElementById('backupRestoreForm');
        const input = document.getElementById('backupRestoreConfirmInput');
        const errEl = document.getElementById('backupRestoreConfirmError');

        if (cancelBtn && dialog && !cancelBtn.dataset.restoreBound) {
            cancelBtn.dataset.restoreBound = '1';
            cancelBtn.addEventListener('click', () => dialog.close('cancel'));
        }
        if (dialog && !dialog.dataset.restoreBound) {
            dialog.dataset.restoreBound = '1';
            dialog.addEventListener('close', () => {
                dialog.returnValue = '';
                pendingRestore = null;
            });
        }
        if (form && !form.dataset.restoreBound) {
            form.dataset.restoreBound = '1';
            form.addEventListener('submit', handleRestoreSubmit);
        }
        if (input && errEl && !input.dataset.restoreBound) {
            input.dataset.restoreBound = '1';
            input.addEventListener('input', () => {
                errEl.textContent = '';
                input.removeAttribute('aria-invalid');
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEvents);
    } else {
        bindEvents();
    }
    window.runBackupDryRunVerify = runBackupDryRunVerify;
})();
