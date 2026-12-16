/**
 * 데스크톱(>=1024px) 우측 보조 패널 하단 그룹(#jgAsideStickyGroup: 실시간 이슈 + 연관검색어)
 * 스마트 스티키 컨트롤러.
 * - 뷰포트 세로 공간이 충분하면 헤더 아래 상단 고정
 * - 세로 공간이 부족하면 일반 스크롤로 내려오다 연관검색어 하단 끝부분이 뷰포트 바닥에 닿을 때 고정
 */
(function initSearchAsideSmartSticky() {
    'use strict';

    const DESKTOP_MQ = '(min-width: 1024px)';
    const NAV_HEIGHT = 52;
    const HEADER_GAP = 16;
    const BOTTOM_GAP = 20;

    function setup() {
        const stickyGroup = document.getElementById('jgAsideStickyGroup');
        if (!stickyGroup) return;

        const hero = document.querySelector('.jg-search-hero');
        const mql = window.matchMedia(DESKTOP_MQ);

        let lastAppliedTop = null;
        let rafId = 0;

        const getTopBoundary = () => {
            if (hero) {
                const style = window.getComputedStyle(hero);
                if (style.position === 'sticky') {
                    const stickyTop = parseFloat(style.top);
                    const baseTop = Number.isFinite(stickyTop) ? stickyTop : NAV_HEIGHT;
                    const heroH = hero.offsetHeight || 0;
                    if (heroH > 0) return Math.ceil(baseTop + heroH + HEADER_GAP);
                }
            }
            return NAV_HEIGHT + HEADER_GAP;
        };

        const getBottomGap = () => {
            const ticker = document.getElementById('jg-global-ticker-bar');
            if (ticker) {
                const style = window.getComputedStyle(ticker);
                if (style.display !== 'none' && style.visibility !== 'hidden') {
                    const rect = ticker.getBoundingClientRect();
                    if (rect.height > 0) return Math.ceil(rect.height) + BOTTOM_GAP;
                }
            }
            return BOTTOM_GAP;
        };

        const update = () => {
            rafId = 0;
            if (!mql.matches) {
                if (lastAppliedTop !== null || stickyGroup.style.top) {
                    stickyGroup.style.top = '';
                    lastAppliedTop = null;
                }
                return;
            }

            const topBoundary = getTopBoundary();
            const bottomGap = getBottomGap();
            const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
            const groupH = stickyGroup.offsetHeight;
            const availableH = viewportH - topBoundary - bottomGap;

            const targetTop = (groupH > 0 && groupH > availableH)
                ? Math.round(viewportH - groupH - bottomGap)
                : Math.round(topBoundary);

            if (targetTop !== lastAppliedTop) {
                stickyGroup.style.top = `${targetTop}px`;
                lastAppliedTop = targetTop;
            }
        };

        const scheduleUpdate = () => {
            if (rafId) return;
            rafId = window.requestAnimationFrame(update);
        };

        window.addEventListener('resize', scheduleUpdate, { passive: true });
        window.addEventListener('load', scheduleUpdate, { passive: true });

        if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', scheduleUpdate);
        }

        let ro = null;
        if (typeof ResizeObserver === 'function') {
            ro = new ResizeObserver(scheduleUpdate);
            ro.observe(stickyGroup);
            if (hero) ro.observe(hero);
        }

        const observeTickerIfPresent = () => {
            const ticker = document.getElementById('jg-global-ticker-bar');
            if (!ticker) return false;
            if (ro) ro.observe(ticker);
            scheduleUpdate();
            return true;
        };

        if (!observeTickerIfPresent() && typeof MutationObserver === 'function' && document.body) {
            const mo = new MutationObserver(() => {
                if (observeTickerIfPresent()) mo.disconnect();
            });
            mo.observe(document.body, { childList: true });
        }

        update();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setup);
    } else {
        setup();
    }
})();
