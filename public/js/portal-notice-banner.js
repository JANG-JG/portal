/**
 * JG Portal 메인 홈 - 가족 한 줄 공지 / 점검 안내 배너 렌더러
 * 모든 동적 텍스트는 textContent로 안전 렌더링 (XSS 원천 차단)
 */
(function () {
    const ICONS = {
        info: '📢',
        warning: '🛠️',
        celebration: '🎉'
    };

    function isSafeLink(url) {
        if (typeof url !== 'string' || !url) return false;
        if (url.startsWith('/') && !url.startsWith('//')) return true;
        return /^https:\/\//i.test(url);
    }

    async function loadPortalNoticeBanner() {
        const container = document.getElementById('jgPortalNoticeBanner');
        if (!container) return;

        try {
            const res = await fetch('/api/portal/notice', { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();
            const notice = data && data.success ? data.notice : null;
            if (!notice || !notice.message) {
                container.hidden = true;
                return;
            }

            const dismissKey = `jg_notice_dismissed_${notice.updatedAt || 'v1'}`;
            try {
                if (sessionStorage.getItem(dismissKey) === '1') {
                    container.hidden = true;
                    return;
                }
            } catch (e) {}

            container.className = 'jg-portal-notice-banner';
            if (notice.type === 'warning') container.classList.add('notice-warning');
            else if (notice.type === 'celebration') container.classList.add('notice-celebration');

            container.innerHTML = '';

            const content = document.createElement('div');
            content.className = 'jg-portal-notice-content';

            const iconSpan = document.createElement('span');
            iconSpan.setAttribute('aria-hidden', 'true');
            iconSpan.textContent = ICONS[notice.type] || ICONS.info;
            content.appendChild(iconSpan);

            const textSpan = document.createElement('span');
            textSpan.className = 'jg-portal-notice-text';
            textSpan.textContent = notice.message;
            content.appendChild(textSpan);

            if (isSafeLink(notice.linkUrl)) {
                const link = document.createElement('a');
                link.className = 'jg-portal-notice-link';
                link.href = notice.linkUrl;
                link.textContent = notice.linkText || '자세히 보기 →';
                if (/^https:\/\//i.test(notice.linkUrl)) {
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                }
                content.appendChild(link);
            }

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'jg-portal-notice-close';
            closeBtn.setAttribute('aria-label', '공지 배너 닫기');
            closeBtn.textContent = '✕';
            closeBtn.addEventListener('click', () => {
                container.hidden = true;
                try { sessionStorage.setItem(dismissKey, '1'); } catch (e) {}
            });

            container.appendChild(content);
            container.appendChild(closeBtn);
            container.hidden = false;
        } catch (e) {
            // 네트워크 일시 오류 시 조용히 숨김 유지
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', loadPortalNoticeBanner);
    } else {
        loadPortalNoticeBanner();
    }
})();
