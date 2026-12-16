/**
 * ==============================================================================
 * 🌙 JG 통합 알림 방해금지(DND) 프론트엔드 컨트롤러 (unified-nav-dnd.js)
 * ------------------------------------------------------------------------------
 * - 알림 센터 모달(#notificationModal) 설정 탭 상단의 방해금지 카드 제어
 * - 예약 시간표(매일 동일 / 평일·주말 분리, 자정 넘김) + 즉시 일시 방해금지
 * ==============================================================================
 */
(function () {
    'use strict';

    function getBaseUrl() {
        const origin = window.location.origin;
        if (window.JG_PORTAL_BASE) return window.JG_PORTAL_BASE;
        if (origin.includes('j-jg.cc') || origin.includes('3004')) return origin;
        return 'https://j-jg.cc';
    }

    function showFeedback(text, isError) {
        const el = document.getElementById('notifDndFeedback');
        if (!el) return;
        el.textContent = text || '';
        el.style.color = isError ? '#dc2626' : '#059669';
        el.style.display = text ? 'block' : 'none';
        if (text) {
            clearTimeout(el._hideTimer);
            el._hideTimer = setTimeout(() => {
                el.style.display = 'none';
            }, 3000);
        }
    }

    function renderDndState(dnd, status) {
        const cfg = dnd || {};
        const st = status || {};

        const enabledEl = document.getElementById('notifDndEnabled');
        const splitEl = document.getElementById('notifDndSplitWeekend');
        const wkStart = document.getElementById('notifDndWeekdayStart');
        const wkEnd = document.getElementById('notifDndWeekdayEnd');
        const weStart = document.getElementById('notifDndWeekendStart');
        const weEnd = document.getElementById('notifDndWeekendEnd');

        if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
        if (splitEl) splitEl.checked = Boolean(cfg.splitWeekend);
        if (wkStart && cfg.weekday && cfg.weekday.start) wkStart.value = cfg.weekday.start;
        if (wkEnd && cfg.weekday && cfg.weekday.end) wkEnd.value = cfg.weekday.end;
        if (weStart && cfg.weekend && cfg.weekend.start) weStart.value = cfg.weekend.start;
        if (weEnd && cfg.weekend && cfg.weekend.end) weEnd.value = cfg.weekend.end;

        syncDndScheduleVisibility();

        // 현재 적용 상태 배지
        const badge = document.getElementById('notifDndStatusBadge');
        if (badge) {
            if (st.active) {
                badge.textContent = st.label || '방해금지 적용 중';
                badge.classList.add('active');
                badge.style.display = 'inline-flex';
            } else {
                badge.textContent = '';
                badge.classList.remove('active');
                badge.style.display = 'none';
            }
        }

        // 가벼운 알림 팝업 헤더 방해금지 배지 동기화
        const popupBadge = document.getElementById('notifPopupDndBadge');
        if (popupBadge) {
            popupBadge.style.display = st.active ? 'inline-flex' : 'none';
            if (st.active) popupBadge.title = st.label || '방해금지 적용 중';
        }

        // 일시 방해금지 활성 배너 & 해제 버튼
        const quickBanner = document.getElementById('notifDndQuickActiveBar');
        const quickBannerText = document.getElementById('notifDndQuickActiveText');
        const isTempActive = Boolean(st.active && st.reason === 'temporary');
        if (quickBanner) {
            quickBanner.style.display = isTempActive ? 'flex' : 'none';
        }
        if (quickBannerText && isTempActive) {
            quickBannerText.textContent = `🔇 ${st.label || '일시 방해금지 중'}`;
        }
    }

    function syncDndScheduleVisibility() {
        const enabledEl = document.getElementById('notifDndEnabled');
        const splitEl = document.getElementById('notifDndSplitWeekend');
        const scheduleBox = document.getElementById('notifDndScheduleBox');
        const weekendRow = document.getElementById('notifDndWeekendRow');
        const weekdayLabel = document.getElementById('notifDndWeekdayLabel');

        const isEnabled = enabledEl ? enabledEl.checked : false;
        const isSplit = splitEl ? splitEl.checked : false;

        if (scheduleBox) {
            scheduleBox.style.display = isEnabled ? 'block' : 'none';
        }
        if (weekendRow) {
            weekendRow.style.display = isSplit ? 'flex' : 'none';
        }
        if (weekdayLabel) {
            weekdayLabel.textContent = isSplit ? '평일 (월~금)' : '매일';
        }
    }

    window.fetchDndSettings = async function () {
        if (!document.getElementById('notifGroupDnd')) return;
        try {
            const res = await fetch(`${getBaseUrl()}/api/notification/dnd`, { credentials: 'include' });
            if (!res.ok) return;
            const data = await res.json();
            if (data && data.success) {
                renderDndState(data.dnd, data.status);
            }
        } catch (e) {
            console.warn('[DND] 설정 조회 실패:', e);
        }
    };

    window.saveDndSettings = async function (silent) {
        const enabledEl = document.getElementById('notifDndEnabled');
        if (!enabledEl) return true;

        const splitEl = document.getElementById('notifDndSplitWeekend');
        const wkStart = document.getElementById('notifDndWeekdayStart');
        const wkEnd = document.getElementById('notifDndWeekdayEnd');
        const weStart = document.getElementById('notifDndWeekendStart');
        const weEnd = document.getElementById('notifDndWeekendEnd');

        const payload = {
            enabled: enabledEl.checked,
            splitWeekend: splitEl ? splitEl.checked : false,
            weekday: {
                start: (wkStart && wkStart.value) || '23:00',
                end: (wkEnd && wkEnd.value) || '07:00'
            },
            weekend: {
                start: (weStart && weStart.value) || '00:00',
                end: (weEnd && weEnd.value) || '09:00'
            }
        };

        try {
            const res = await fetch(`${getBaseUrl()}/api/notification/dnd`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (res.ok && data.success) {
                renderDndState(data.dnd, data.status);
                if (!silent) showFeedback('방해금지 설정이 저장되었습니다.', false);
                return true;
            }
            if (!silent) showFeedback(data.message || '방해금지 설정 저장 실패', true);
            return false;
        } catch (e) {
            if (!silent) showFeedback('방해금지 설정 저장 중 오류가 발생했습니다.', true);
            return false;
        }
    };

    window.onDndToggleChange = function () {
        syncDndScheduleVisibility();
        window.saveDndSettings(false);
    };

    window.onDndSplitChange = function () {
        syncDndScheduleVisibility();
        window.saveDndSettings(false);
    };

    window.onDndTimeChange = function () {
        window.saveDndSettings(false);
    };

    window.applyDndQuickMute = async function (preset) {
        try {
            const res = await fetch(`${getBaseUrl()}/api/notification/dnd/quick-mute`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ preset })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                renderDndState(data.dnd, data.status);
                showFeedback(data.message || '일시 방해금지가 적용되었습니다.', false);
            } else {
                showFeedback(data.message || '일시 방해금지 설정 실패', true);
            }
        } catch (e) {
            showFeedback('일시 방해금지 요청 중 오류가 발생했습니다.', true);
        }
    };

    window.clearDndQuickMute = async function () {
        try {
            const res = await fetch(`${getBaseUrl()}/api/notification/dnd/quick-mute`, {
                method: 'DELETE',
                credentials: 'include'
            });
            const data = await res.json();
            if (res.ok && data.success) {
                renderDndState(data.dnd, data.status);
                showFeedback('일시 방해금지가 해제되었습니다.', false);
            } else {
                showFeedback(data.message || '일시 방해금지 해제 실패', true);
            }
        } catch (e) {
            showFeedback('일시 방해금지 해제 중 오류가 발생했습니다.', true);
        }
    };
})();
