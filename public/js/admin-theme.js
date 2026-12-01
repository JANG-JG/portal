/**
 * JG 통합 관리자 센터 - 테마(라이트/다크 관제 모드) & PC 사이드바 접기 제어
 * admin-theme.js (modern-web-guidance dark-mode-toggle 패턴 준수)
 */
(function () {
    'use strict';

    const THEME_STORAGE_KEY = 'admin_theme';
    const SIDEBAR_COLLAPSE_KEY = 'admin_sidebar_collapsed';

    function getMetaColorScheme() {
        return document.querySelector('meta[name="color-scheme"]');
    }

    function applyAdminTheme(theme, persist = false) {
        const normalized = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.adminTheme = normalized;
        const meta = getMetaColorScheme();
        if (meta) {
            meta.content = normalized;
        }
        const btn = document.getElementById('adminThemeToggleBtn');
        if (btn) {
            btn.setAttribute('aria-pressed', normalized === 'dark' ? 'true' : 'false');
            btn.title = normalized === 'dark' ? '라이트 모드로 전환' : '야간 다크 관제 모드로 전환';
        }
        if (persist) {
            try {
                localStorage.setItem(THEME_STORAGE_KEY, normalized);
            } catch (e) {}
        }
    }

    function toggleAdminTheme() {
        const current = document.documentElement.dataset.adminTheme === 'dark' ? 'dark' : 'light';
        applyAdminTheme(current === 'dark' ? 'light' : 'dark', true);
    }

    function applySidebarCollapsed(collapsed, persist = false) {
        document.body.classList.toggle('admin-sidebar-collapsed', Boolean(collapsed));
        const btn = document.getElementById('adminSidebarCollapseBtn');
        if (btn) {
            btn.textContent = collapsed ? '»' : '«';
            btn.title = collapsed ? '사이드바 펼치기' : '사이드바 접기';
            btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }
        if (persist) {
            try {
                localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? '1' : '0');
            } catch (e) {}
        }
    }

    function toggleAdminSidebarCollapse() {
        const isCollapsed = document.body.classList.contains('admin-sidebar-collapsed');
        applySidebarCollapsed(!isCollapsed, true);
    }

    window.addEventListener('storage', (e) => {
        if (e.key === THEME_STORAGE_KEY) {
            applyAdminTheme(e.newValue === 'dark' ? 'dark' : 'light', false);
        } else if (e.key === SIDEBAR_COLLAPSE_KEY) {
            applySidebarCollapsed(e.newValue === '1', false);
        }
    });

    document.addEventListener('DOMContentLoaded', () => {
        let savedTheme = 'light';
        let savedCollapsed = false;
        try {
            savedTheme = localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
            savedCollapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1';
        } catch (e) {}
        applyAdminTheme(savedTheme, false);
        applySidebarCollapsed(savedCollapsed, false);
    });

    window.applyAdminTheme = applyAdminTheme;
    window.toggleAdminTheme = toggleAdminTheme;
    window.toggleAdminSidebarCollapse = toggleAdminSidebarCollapse;
})();
