/**
 * 🧭 JG 통합 상단 내비게이션 바 - 메뉴·권한·드롭다운 컨트롤러 (unified-nav-menu.js)
 * - unified-nav.js에서 분리된 서비스 링크 최적화, 활성 하이라이트, 권한 마스킹, 데스크톱 드롭다운·반응형 레이아웃 동기화
 */
(function (global) {
    'use strict';

    function detectServiceByHostOrPort() {
        const host = window.location.hostname.toLowerCase();
        if (host.includes('blood')) return 'blood';
        if (host.includes('asset')) return 'asset';
        if (host.includes('news')) return 'news';
        if (host.includes('album')) return 'album';
        return '';
    }

    function optimizeInternalNavLinks() {
        const currentService = detectServiceByHostOrPort();
        if (!currentService || currentService === 'album') return;

        document.querySelectorAll(`.unav-header a[href*="/go/${currentService}"]`).forEach(link => {
            try {
                const u = new URL(link.href, window.location.origin);
                const targetPath = u.searchParams.get('path');
                link.href = targetPath || ((currentService === 'asset') ? '#tab-home' : '/');
            } catch (e) {}
        });

        document.querySelectorAll('.unav-header a[href^="#tab-"]').forEach(link => {
            if (link.__unavHashBound) return;
            link.__unavHashBound = true;
            link.addEventListener('click', function() {
                const targetHash = this.getAttribute('href');
                if (targetHash && targetHash.startsWith('#')) {
                    const tabId = targetHash.slice(1);
                    if (typeof window.switchTab === 'function') setTimeout(() => window.switchTab(tabId), 0);
                }
            });
        });
    }

    function highlightActiveMenu() {
        const host = window.location.hostname, path = window.location.pathname;
        const detectedSvc = detectServiceByHostOrPort();
        let activeKey = 'home';

        if (detectedSvc === 'blood' || path.includes('/go/blood') || path.includes('hospital') || path.includes('report')) activeKey = 'blood';
        else if (detectedSvc === 'asset' || path.includes('/go/asset')) activeKey = 'asset';
        else if (detectedSvc === 'news' || path.includes('/go/news') || path.includes('weather') || path.includes('breaking') || path.includes('economy')) activeKey = 'news';
        else if (detectedSvc === 'album' || path.includes('/go/album')) activeKey = 'album';
        else if (path.startsWith('/wiki')) activeKey = 'wiki';
        else if (path.startsWith('/study')) activeKey = 'study';
        else if (path.startsWith('/kindergarten')) activeKey = 'kindergarten';
        else if (path.startsWith('/ai')) activeKey = 'ai';
        else if (path.includes('admin')) activeKey = 'admin';
        else if (path.includes('calendar')) activeKey = 'calendar';
        else if (path.includes('memo')) activeKey = 'memo';
        else if (host === 'j-jg.cc' || host === 'localhost') activeKey = 'home';

        const lifeKeys = new Set(['calendar', 'memo', 'album', 'wiki', 'study', 'kindergarten']);
        document.querySelectorAll('.unav-link[data-nav]').forEach(el => {
            const key = el.getAttribute('data-nav');
            const isMatch = key === activeKey || (key === 'life' && lifeKeys.has(activeKey));
            el.classList.toggle('active', isMatch);
            if (key === activeKey) el.setAttribute('aria-current', 'page');
            else el.removeAttribute('aria-current');
        });
        document.querySelectorAll('.unav-sublink[data-nav]').forEach(el => {
            const isMatch = el.getAttribute('data-nav') === activeKey;
            el.classList.toggle('active', isMatch);
            if (isMatch) el.setAttribute('aria-current', 'page');
            else el.removeAttribute('aria-current');
        });
        document.querySelectorAll('.unav-m-group[data-nav]').forEach(group => {
            const btn = group.querySelector('.unav-m-title');
            const isMatch = group.getAttribute('data-nav') === activeKey;
            group.classList.toggle('expanded', isMatch);
            if (btn) btn.classList.toggle('active', isMatch);
        });
    }

    function applyUnifiedNavPermissions(notifBaseUrl) {
        try {
            const c = document.cookie || '';
            let role = '', allowed = '';
            const mRole = c.match(/(?:^|;\s*)jg_user_role=([^;]*)/);
            if (mRole) role = decodeURIComponent(mRole[1]);
            else role = localStorage.getItem('jg_user_role') || '';
            const mAllowed = c.match(/(?:^|;\s*)jg_allowed_services=([^;]*)/);
            if (mAllowed) allowed = decodeURIComponent(mAllowed[1]);
            else allowed = localStorage.getItem('jg_allowed_services') || '';

            const applyDom = (r, a) => {
                const hasSvc = (svc) => a.indexOf('all') !== -1 || a.indexOf(svc) !== -1;
                if (r === 'admin') {
                    document.documentElement.classList.remove('hide-blood', 'hide-asset', 'hide-ops');
                    document.documentElement.classList.add('role-admin');
                    document.querySelectorAll('.unav-admin-only').forEach(el => el.style.removeProperty('display'));
                } else {
                    document.querySelectorAll('.unav-admin-only').forEach(el => el.style.setProperty('display', 'none', 'important'));

                    if (r === 'family') {
                        document.documentElement.classList.add('role-family', 'hide-ops');
                        if (!hasSvc('blood')) {
                            document.documentElement.classList.add('hide-blood');
                            document.querySelectorAll('[data-service="blood"]').forEach(el => el.style.setProperty('display', 'none', 'important'));
                        } else {
                            document.documentElement.classList.remove('hide-blood');
                            document.querySelectorAll('[data-service="blood"]').forEach(el => el.style.removeProperty('display'));
                        }
                        if (!hasSvc('asset')) {
                            document.documentElement.classList.add('hide-asset');
                            document.querySelectorAll('[data-service="asset"]').forEach(el => el.style.setProperty('display', 'none', 'important'));
                        }
                        document.querySelectorAll('[data-service="ops"]').forEach(el => el.style.setProperty('display', 'none', 'important'));
                    } else {
                        document.documentElement.classList.add('hide-blood');
                        document.querySelectorAll('[data-service="blood"]').forEach(el => el.style.setProperty('display', 'none', 'important'));
                    }
                }
            };
            applyDom(role, allowed);
            syncUnavLayout();

            fetch(`${notifBaseUrl || ''}/api/me`, { credentials: 'include' })
                .then(res => res.json())
                .then(data => {
                    if (data && data.success) {
                        const newRole = data.role || 'family';
                        const newAllowed = (data.allowedServices || []).join(',');
                        try {
                            localStorage.setItem('jg_user_role', newRole);
                            localStorage.setItem('jg_allowed_services', newAllowed);
                        } catch (e) {}
                        applyDom(newRole, newAllowed);
                        syncUnavLayout();
                    }
                }).catch(() => {});
        } catch (e) {}
    }

    function ensureNotificationNavItems() {
        const menu = document.querySelector('.unav-menu');
        if (menu && !document.querySelector('.unav-notif-btn')) {
            const logoutItem = menu.querySelector('.unav-logout-btn')?.closest('.unav-item') || menu.lastElementChild;
            const notifItem = document.createElement('div');
            notifItem.className = 'unav-item';
            notifItem.innerHTML = `
                <button type="button" class="unav-link unav-notif-btn" onclick="handleUnifiedNotifClick(event)" title="통합 알림 센터" style="background: none; border: none; cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem; font-family: inherit; font-size: inherit; color: inherit;">
                    <span style="font-size: 1.15rem; line-height: 1;">🔔</span>
                    <span>알림</span>
                    <span class="unav-notif-badge" id="unavNotifBadge" style="display: none; background: #ef4444; color: white; border-radius: 10px; padding: 1px 6px; font-size: 0.72rem; font-weight: bold; line-height: 1.2;">0</span>
                </button>
            `;
            if (logoutItem) menu.insertBefore(notifItem, logoutItem);
            else menu.appendChild(notifItem);
        }

        const hamburgerBtn = document.getElementById('unavHamburgerBtn');
        let mobileNotifBtn = document.getElementById('unavMobileNotifBtn');
        if (hamburgerBtn && !mobileNotifBtn) {
            let actionsWrap = hamburgerBtn.closest('.unav-actions');
            if (!actionsWrap) {
                actionsWrap = document.createElement('div');
                actionsWrap.className = 'unav-actions';
                hamburgerBtn.parentNode.insertBefore(actionsWrap, hamburgerBtn);
                actionsWrap.appendChild(hamburgerBtn);
            }
            mobileNotifBtn = document.createElement('button');
            mobileNotifBtn.type = 'button';
            mobileNotifBtn.className = 'unav-mobile-notif-btn';
            mobileNotifBtn.id = 'unavMobileNotifBtn';
            mobileNotifBtn.onclick = window.handleUnifiedNotifClick;
            mobileNotifBtn.setAttribute('aria-label', '통합 알림 센터');
            mobileNotifBtn.setAttribute('title', '통합 알림 센터');
            mobileNotifBtn.innerHTML = `
                <span class="unav-mobile-notif-icon">🔔</span>
                <span class="unav-notif-badge unav-mobile-badge" id="unavMobileNotifBadge" style="display: none;">0</span>
            `;
            actionsWrap.insertBefore(mobileNotifBtn, hamburgerBtn);
        }

        const mList = document.querySelector('.unav-m-list');
        if (mList) {
            mList.querySelectorAll('.unav-m-notif-btn, #unavMNotifBadge').forEach(el => {
                const group = el.closest('.unav-m-group');
                if (group) group.remove();
                else el.remove();
            });
            mList.querySelectorAll('.unav-m-group').forEach(group => {
                if (group.textContent && group.textContent.includes('통합 알림 센터')) group.remove();
            });
        }
    }

    function closeAllDesktopDropdowns(exceptItem) {
        document.querySelectorAll('.unav-item.open').forEach(item => {
            if (item === exceptItem) return;
            item.classList.remove('open');
            const trigger = item.querySelector('.unav-dropdown-trigger');
            if (trigger) trigger.setAttribute('aria-expanded', 'false');
        });
    }

    function alignDropdownViewportEdge(item) {
        const dropdown = item && item.querySelector(':scope > .unav-dropdown');
        if (!dropdown) return;
        dropdown.classList.remove('align-right');
        const rect = dropdown.getBoundingClientRect();
        if (rect.right > window.innerWidth - 12) {
            dropdown.classList.add('align-right');
        }
    }

    function syncUnavLayout() {
        const header = document.querySelector('header.unav-header');
        const container = header && header.querySelector('.unav-container');
        const menu = header && header.querySelector('.unav-menu');
        if (!header || !container || !menu) return;

        if (window.innerWidth <= 1024) {
            header.classList.remove('unav-collapsed');
            closeAllDesktopDropdowns();
            return;
        }

        header.classList.add('unav-measuring');
        header.classList.remove('unav-collapsed');
        const overflows = container.scrollWidth > container.clientWidth + 2 || menu.scrollWidth > menu.clientWidth + 2;
        header.classList.toggle('unav-collapsed', overflows);
        if (overflows) closeAllDesktopDropdowns();

        requestAnimationFrame(() => {
            header.classList.remove('unav-measuring');
        });
    }

    function initDesktopDropdowns() {
        const header = document.querySelector('header.unav-header');
        if (!header) return;

        header.querySelectorAll('.unav-dropdown-trigger').forEach(trigger => {
            if (trigger.__unavTriggerBound) return;
            trigger.__unavTriggerBound = true;
            trigger.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const item = trigger.closest('.unav-item');
                if (!item) return;
                const willOpen = !item.classList.contains('open');
                closeAllDesktopDropdowns(willOpen ? item : null);
                item.classList.toggle('open', willOpen);
                trigger.setAttribute('aria-expanded', String(willOpen));
                if (willOpen) alignDropdownViewportEdge(item);
            });
        });

        header.querySelectorAll('.unav-item').forEach(item => {
            if (item.__unavHoverAlignBound) return;
            item.__unavHoverAlignBound = true;
            item.addEventListener('pointerenter', () => alignDropdownViewportEdge(item));
            item.addEventListener('focusin', () => alignDropdownViewportEdge(item));
        });

        if (!window.__unavDesktopDropdownDocBound) {
            window.__unavDesktopDropdownDocBound = true;
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.unav-item')) closeAllDesktopDropdowns();
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') closeAllDesktopDropdowns();
            });
            window.addEventListener('resize', () => {
                syncUnavLayout();
            });
        }

        if (typeof ResizeObserver === 'function' && !header.__unavResizeObserved) {
            header.__unavResizeObserved = true;
            let lastHeaderWidth = header.clientWidth;
            const ro = new ResizeObserver(() => {
                const w = header.clientWidth;
                if (Math.abs(w - lastHeaderWidth) > 1 || !header.classList.contains('unav-collapsed')) {
                    lastHeaderWidth = w;
                    syncUnavLayout();
                }
            });
            ro.observe(header);
            const menu = header.querySelector('.unav-menu');
            if (menu) ro.observe(menu);
        }
    }

    global.JGUnifiedNavMenu = {
        detectServiceByHostOrPort,
        optimizeInternalNavLinks,
        highlightActiveMenu,
        applyUnifiedNavPermissions,
        ensureNotificationNavItems,
        closeAllDesktopDropdowns,
        alignDropdownViewportEdge,
        syncUnavLayout,
        initDesktopDropdowns
    };
})(window);
