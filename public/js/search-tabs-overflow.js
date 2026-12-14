/* ==========================================================================
   🖥️ JG 통합 검색 PC 분야 선택 탭 '⋯ 더보기' 오버플로우 드롭다운
   - PC(>=768px): 가로 스크롤 대신 한 줄에 들어가는 탭만 표시하고,
     나머지 분야는 '⋯ 더보기' 버튼 클릭 시 아래로 열리는 팝오버 메뉴로 이동
   - 모바일(<768px): 모든 탭을 원래 #jgSearchTabs에 유지해 기존 터치 스와이프 보존
   ========================================================================== */
(function () {
    'use strict';

    const DESKTOP_MQ = window.matchMedia('(min-width: 768px)');
    const SUPPORTS_POPOVER = Object.hasOwn(HTMLElement.prototype, 'popover');
    const SUPPORTS_ANCHOR = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('position-area: block-end');
    const SUPPORTS_FOCUSGROUP = 'focusGroup' in HTMLElement.prototype;
    const SUPPORTS_INVOKER = 'commandForElement' in HTMLButtonElement.prototype;

    function initSearchTabsOverflow() {
        const nav = document.getElementById('jgSearchTabs');
        const trigger = document.getElementById('jgSearchTabsMoreTrigger');
        const popover = document.getElementById('jgSearchTabsMorePopover');
        const list = document.getElementById('jgSearchTabsMoreList');
        const labelEl = document.getElementById('jgSearchTabsMoreLabel');
        if (!nav || !trigger || !popover || !list) return;

        // 원래 DOM 순서 보존
        const allTabs = Array.from(nav.querySelectorAll('.jg-tab-btn'));
        if (!allTabs.length) return;

        let enterOnOpen = false;
        let pointerDownOnTrigger = false;

        const isOpen = () => {
            if (SUPPORTS_POPOVER) {
                try { return popover.matches(':popover-open'); } catch (_) { return false; }
            }
            return popover.classList.contains('is-open');
        };

        const positionFallback = () => {
            if (SUPPORTS_ANCHOR) return;
            const rect = trigger.getBoundingClientRect();
            const menuW = Math.min(240, window.innerWidth - 24);
            let left = rect.right - menuW;
            if (left < 12) left = Math.max(12, rect.left);
            if (left + menuW > window.innerWidth - 12) left = window.innerWidth - menuW - 12;
            const top = Math.min(rect.bottom + 6, window.innerHeight - 160);
            popover.style.left = `${Math.round(left)}px`;
            popover.style.top = `${Math.round(top)}px`;
        };

        const closeMenu = (restoreFocus = false) => {
            if (!isOpen()) return;
            if (SUPPORTS_POPOVER) {
                try { popover.hidePopover(); } catch (_) {}
            } else {
                popover.classList.remove('is-open');
                trigger.setAttribute('aria-expanded', 'false');
            }
            if (restoreFocus) trigger.focus({ preventScroll: true });
        };

        const openMenu = () => {
            if (isOpen()) return;
            if (SUPPORTS_POPOVER) {
                try { popover.showPopover({ source: trigger }); } catch (_) {
                    try { popover.showPopover(); } catch (__) {}
                }
            } else {
                popover.classList.add('is-open');
                trigger.setAttribute('aria-expanded', 'true');
                positionFallback();
            }
        };

        // native focusgroup 미지원 브라우저용 ARIA 및 방향키 폴백
        if (!SUPPORTS_FOCUSGROUP) {
            list.setAttribute('role', 'menu');
            list.addEventListener('keydown', (event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                const items = Array.from(list.querySelectorAll('.jg-tab-btn:not([disabled])'));
                if (!items.length) return;
                const idx = items.indexOf(document.activeElement);
                const next = event.key === 'Home' ? 0
                    : event.key === 'End' ? items.length - 1
                    : (idx + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
                event.preventDefault();
                items[next].focus({ preventScroll: true });
            });
        }

        // 트리거 이벤트 (Invoker commands 미지원 브라우저 폴백 포함)
        trigger.addEventListener('pointerdown', () => {
            pointerDownOnTrigger = true;
        });

        trigger.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                enterOnOpen = true;
                if (!isOpen()) openMenu();
                else {
                    const first = list.querySelector('.jg-tab-btn');
                    if (first) first.focus({ preventScroll: true });
                }
            } else if (event.key === 'Enter' || event.key === ' ') {
                enterOnOpen = true;
            }
        });

        if (!SUPPORTS_INVOKER || !SUPPORTS_POPOVER) {
            trigger.addEventListener('click', (event) => {
                event.stopPropagation();
                if (isOpen()) closeMenu(false);
                else {
                    if (!pointerDownOnTrigger) enterOnOpen = true;
                    openMenu();
                }
                pointerDownOnTrigger = false;
            });
        } else {
            trigger.addEventListener('click', () => {
                pointerDownOnTrigger = false;
            });
        }

        if (SUPPORTS_POPOVER) {
            popover.addEventListener('toggle', (event) => {
                const opened = event.newState === 'open';
                trigger.setAttribute('aria-expanded', opened ? 'true' : 'false');
                if (opened) {
                    positionFallback();
                    if (enterOnOpen) {
                        const first = list.querySelector('.jg-tab-btn');
                        if (first) first.focus({ preventScroll: true });
                    }
                    enterOnOpen = false;
                }
            });
        } else {
            // 비지원 브라우저 바깥 클릭 닫기
            document.addEventListener('click', (event) => {
                if (isOpen() && !popover.contains(event.target) && !trigger.contains(event.target)) {
                    closeMenu(false);
                }
            });
        }

        popover.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeMenu(true);
            } else if (event.key === 'Tab') {
                closeMenu(false);
            }
        });

        // 더보기 버튼에 숨겨진 활성 탭 표시 업데이트
        function syncMoreTriggerState() {
            const activeInOverflow = list.querySelector('.jg-tab-btn.active');
            trigger.classList.toggle('has-active-tab', Boolean(activeInOverflow));
            if (labelEl) {
                if (activeInOverflow) {
                    const textNode = Array.from(activeInOverflow.childNodes)
                        .find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
                    labelEl.textContent = textNode ? textNode.textContent.trim() : '더보기';
                } else {
                    labelEl.textContent = '더보기';
                }
            }
        }

        // 탭 클릭 시 팝오버 자동 닫기 + 트리거 라벨 동기화
        allTabs.forEach((btn) => {
            btn.addEventListener('click', () => {
                if (list.contains(btn)) closeMenu(false);
                requestAnimationFrame(syncMoreTriggerState);
            });
        });

        // PC 화면 폭에 따라 넘치는 탭만 '⋯ 더보기' 메뉴로 이동
        function layoutTabs() {
            closeMenu(false);

            // 먼저 모든 탭을 원래 순서대로 nav의 trigger 앞쪽으로 복귀
            allTabs.forEach((btn) => {
                if (!SUPPORTS_FOCUSGROUP) btn.removeAttribute('role');
                nav.insertBefore(btn, trigger);
            });

            if (!DESKTOP_MQ.matches) {
                trigger.classList.remove('is-visible', 'has-active-tab');
                return;
            }

            // 숨김 상태(검색 홈)면 측정 스킵
            const navWidth = nav.clientWidth;
            if (!navWidth) return;

            // 먼저 전부 한 줄에 들어가는지 확인
            let totalWidth = 0;
            const gap = 3;
            const widths = allTabs.map((btn) => {
                const w = Math.ceil(btn.getBoundingClientRect().width) + gap;
                totalWidth += w;
                return w;
            });

            if (totalWidth <= navWidth) {
                trigger.classList.remove('is-visible', 'has-active-tab');
                return;
            }

            // 넘치는 경우 '⋯ 더보기' 버튼 공간 예약
            trigger.classList.add('is-visible');
            const moreBtnWidth = Math.max(92, Math.ceil(trigger.getBoundingClientRect().width) + 14);
            const maxInlineWidth = Math.max(120, navWidth - moreBtnWidth);

            let used = 0;
            allTabs.forEach((btn, idx) => {
                const w = widths[idx];
                // 최소 첫 2개 탭(통합검색·웹문서)은 유지하고, 넘치는 탭은 팝오버로 이동
                if (idx >= 2 && used + w > maxInlineWidth) {
                    if (!SUPPORTS_FOCUSGROUP) btn.setAttribute('role', 'menuitem');
                    list.appendChild(btn);
                } else {
                    used += w;
                }
            });

            syncMoreTriggerState();
        }

        let rafId = 0;
        const scheduleLayout = () => {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
                rafId = 0;
                layoutTabs();
            });
        };

        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(scheduleLayout);
            ro.observe(nav);
        } else {
            window.addEventListener('resize', scheduleLayout);
        }

        // #jgSearchTabs display 토글 및 활성 탭 변경 감지
        const mo = new MutationObserver(scheduleLayout);
        mo.observe(nav, { attributes: true, attributeFilter: ['style', 'class'] });

        const mqHandler = () => scheduleLayout();
        if (DESKTOP_MQ.addEventListener) DESKTOP_MQ.addEventListener('change', mqHandler);
        else DESKTOP_MQ.addListener(mqHandler);

        scheduleLayout();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSearchTabsOverflow);
    } else {
        initSearchTabsOverflow();
    }
})();
