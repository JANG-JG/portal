/**
 * 데스크톱(>=1024px) 우측 보조 패널 하단 그룹(#jgAsideStickyGroup: 실시간 이슈 + 연관검색어)
 * 양방향 스마트 스티키 컨트롤러.
 * - 뷰포트보다 짧으면 헤더 아래에 상단 고정
 * - 뷰포트보다 길면 내부 스크롤바 없이 페이지와 함께 내려가다 하단 끝에서 고정, 위로 올리면 다시 상단 고정
 */
(function initSearchAsideSmartSticky() {
    'use strict';

    const DESKTOP_MQ = '(min-width: 1024px)';
    const HEADER_GAP = 16;
    const BOTTOM_GAP = 20;
    const FALLBACK_TOP = 164;

    function setup() {
        const stickyGroup = document.getElementById('jgAsideStickyGroup');
        if (!stickyGroup) return;

        const hero = document.querySelector('.jg-search-hero');
        const mql = window.matchMedia(DESKTOP_MQ);

        let lastScrollY = window.scrollY || 0;
        let currentTop = FALLBACK_TOP;
        let rafId = 0;

        const getTopBoundary = () => {
            if (!hero) return FALLBACK_TOP;
            const rect = hero.getBoundingClientRect();
            const bottom = Math.ceil(rect.bottom);
            return bottom > 40 ? bottom + HEADER_GAP : FALLBACK_TOP;
        };

        const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

        const update = (isScroll) => {
            rafId = 0;
            if (!mql.matches) {
                if (stickyGroup.style.top) stickyGroup.style.top = '';
                lastScrollY = window.scrollY || 0;
                return;
            }

            const topBoundary = getTopBoundary();
            const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
            const groupH = stickyGroup.offsetHeight;

            if (!groupH) {
                currentTop = topBoundary;
                stickyGroup.style.top = `${topBoundary}px`;
                lastScrollY = window.scrollY || 0;
                return;
            }

            const maxTop = topBoundary;
            const availableH = viewportH - topBoundary - BOTTOM_GAP;
            const scrollY = window.scrollY || 0;
            const delta = isScroll ? (scrollY - lastScrollY) : 0;
            lastScrollY = scrollY;

            if (groupH <= availableH) {
                currentTop = maxTop;
            } else {
                const minTop = viewportH - groupH - BOTTOM_GAP;
                if (scrollY <= 0) {
                    currentTop = maxTop;
                } else {
                    currentTop = clamp(currentTop - delta, minTop, maxTop);
                }
            }

            stickyGroup.style.top = `${Math.round(currentTop)}px`;
        };

        const scheduleUpdate = (isScroll) => {
            if (rafId) return;
            rafId = window.requestAnimationFrame(() => update(isScroll));
        };

        window.addEventListener('scroll', () => scheduleUpdate(true), { passive: true });
        window.addEventListener('resize', () => scheduleUpdate(false), { passive: true });

        if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', () => scheduleUpdate(false));
        }

        if (typeof ResizeObserver === 'function') {
            const ro = new ResizeObserver(() => scheduleUpdate(false));
            ro.observe(stickyGroup);
            if (hero) ro.observe(hero);
        }

        update(false);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setup);
    } else {
        setup();
    }
})();
