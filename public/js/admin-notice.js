/**
 * JG Portal 통합 관리자 센터 - 가족 한 줄 공지 / 점검 안내 배너 제어 모듈
 * admin-notice.js
 */
(function () {
    const TYPE_STYLES = {
        info: { icon: '📢', bg: '#eff6ff', bd: '#93c5fd', fg: '#1e3a8a', label: '일반 안내' },
        warning: { icon: '🛠️', bg: '#fffbeb', bd: '#fcd34d', fg: '#92400e', label: '점검 · 주의' },
        celebration: { icon: '🎉', bg: '#fdf2f8', bd: '#f9a8d4', fg: '#9d174d', label: '가족 축하 · 이벤트' }
    };

    function updateNoticePreview() {
        const previewEl = document.getElementById('adminNoticePreviewBox');
        if (!previewEl) return;

        const enabled = Boolean(document.getElementById('adminNoticeEnabled')?.checked);
        const type = document.getElementById('adminNoticeType')?.value || 'info';
        const message = (document.getElementById('adminNoticeMessage')?.value || '').trim();
        const linkUrl = (document.getElementById('adminNoticeLinkUrl')?.value || '').trim();
        const linkText = (document.getElementById('adminNoticeLinkText')?.value || '').trim();
        const style = TYPE_STYLES[type] || TYPE_STYLES.info;

        previewEl.style.background = style.bg;
        previewEl.style.borderColor = style.bd;
        previewEl.style.color = style.fg;
        previewEl.style.opacity = enabled ? '1' : '0.55';

        previewEl.innerHTML = '';
        const textSpan = document.createElement('span');
        textSpan.style.fontWeight = '600';
        textSpan.textContent = `${style.icon} ${message || '여기에 가족 공지 문구가 표시됩니다.'}`;
        previewEl.appendChild(textSpan);

        if (linkUrl) {
            const badge = document.createElement('span');
            badge.style.fontSize = '0.76rem';
            badge.style.fontWeight = '700';
            badge.style.textDecoration = 'underline';
            badge.textContent = linkText || '자세히 보기 →';
            previewEl.appendChild(badge);
        }
    }

    async function loadAdminNoticeConfig() {
        const statusEl = document.getElementById('adminNoticeStatusBadge');
        try {
            const res = await fetch('/api/admin/notice', { cache: 'no-store' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!data || !data.success || !data.notice) throw new Error('INVALID');

            const n = data.notice;
            const enabledEl = document.getElementById('adminNoticeEnabled');
            const typeEl = document.getElementById('adminNoticeType');
            const msgEl = document.getElementById('adminNoticeMessage');
            const urlEl = document.getElementById('adminNoticeLinkUrl');
            const linkTextEl = document.getElementById('adminNoticeLinkText');
            const expEl = document.getElementById('adminNoticeExpiresAt');

            if (enabledEl) enabledEl.checked = Boolean(n.enabled);
            if (typeEl) typeEl.value = n.type || 'info';
            if (msgEl) msgEl.value = n.message || '';
            if (urlEl) urlEl.value = n.linkUrl || '';
            if (linkTextEl) linkTextEl.value = n.linkText || '';
            if (expEl) expEl.value = n.expiresAt || '';

            if (statusEl) {
                if (data.isActiveNow) {
                    statusEl.textContent = `🟢 현재 포털 홈에 게시 중 (수정: ${n.updatedAt || '-'})`;
                    statusEl.style.color = '#15803d';
                } else if (n.enabled) {
                    statusEl.textContent = '🟡 게시 ON 상태이지만 만료 시각이 지났습니다.';
                    statusEl.style.color = '#b45309';
                } else {
                    statusEl.textContent = `⚪ 현재 숨김 (OFF)${n.updatedAt ? ` · 마지막 수정: ${n.updatedAt}` : ''}`;
                    statusEl.style.color = '#64748b';
                }
            }
            updateNoticePreview();
        } catch (e) {
            if (statusEl) {
                statusEl.textContent = '공지 설정을 불러오지 못했습니다.';
                statusEl.style.color = '#b91c1c';
            }
        }
    }

    async function saveAdminNoticeConfig(event) {
        if (event) event.preventDefault();
        const saveBtn = document.getElementById('adminNoticeSaveBtn');
        const payload = {
            enabled: Boolean(document.getElementById('adminNoticeEnabled')?.checked),
            type: document.getElementById('adminNoticeType')?.value || 'info',
            message: (document.getElementById('adminNoticeMessage')?.value || '').trim(),
            linkUrl: (document.getElementById('adminNoticeLinkUrl')?.value || '').trim(),
            linkText: (document.getElementById('adminNoticeLinkText')?.value || '').trim(),
            expiresAt: (document.getElementById('adminNoticeExpiresAt')?.value || '').trim()
        };

        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = '⏳ 저장 중...';
        }
        try {
            const res = await fetch('/api/admin/notice', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                if (typeof window.showAdminToast === 'function') {
                    window.showAdminToast(data.message || '공지 배너 설정이 저장되었습니다.', 'success');
                }
                loadAdminNoticeConfig();
            } else {
                const msg = data.message || '공지 배너 저장에 실패했습니다.';
                if (typeof window.showAdminToast === 'function') window.showAdminToast(msg, 'error');
                else alert(msg);
            }
        } catch (e) {
            if (typeof window.showAdminToast === 'function') {
                window.showAdminToast('공지 배너 저장 중 오류가 발생했습니다.', 'error');
            }
        } finally {
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.textContent = '💾 가족 공지 배너 저장';
            }
        }
    }

    window.updateNoticePreview = updateNoticePreview;
    window.loadAdminNoticeConfig = loadAdminNoticeConfig;
    window.saveAdminNoticeConfig = saveAdminNoticeConfig;
})();
