/**
 * 🔔 JG 전용 알림 센터 페이지 컨트롤러 (notifications-page.js)
 * - /notifications 전용 페이지의 탭 전환, 변경 감지 플로팅 저장 바, 초기 데이터 로드를 관리합니다.
 */
(function() {
    'use strict';

    let isDirty = false;
    let currentTab = 'history';

    function setDirty(flag) {
        isDirty = Boolean(flag);
        const bar = document.getElementById('notifFloatingSaveBar');
        if (!bar) return;
        bar.style.display = (isDirty && currentTab === 'settings') ? 'block' : 'none';
    }

    window.markNotifSettingsDirty = function() {
        setDirty(true);
    };

    window.__onNotifSettingsSaved = function() {
        setDirty(false);
    };

    window.discardNotifSettingsChanges = async function() {
        if (typeof window.fetchNotificationSettings === 'function') {
            await window.fetchNotificationSettings();
        }
        setDirty(false);
    };

    window.switchNotifPageTab = function(tab, skipUrlUpdate) {
        const isSet = tab === 'settings';
        currentTab = isSet ? 'settings' : 'history';

        const sView = document.getElementById('notifMainViewSettings');
        const hView = document.getElementById('notifMainViewHistory');
        const sTab = document.getElementById('notifMainTabSettings');
        const hTab = document.getElementById('notifMainTabHistory');

        if (sView) sView.style.display = isSet ? 'block' : 'none';
        if (hView) hView.style.display = isSet ? 'none' : 'block';
        if (sTab) {
            sTab.classList.toggle('active', isSet);
            sTab.setAttribute('aria-selected', isSet ? 'true' : 'false');
        }
        if (hTab) {
            hTab.classList.toggle('active', !isSet);
            hTab.setAttribute('aria-selected', !isSet ? 'true' : 'false');
        }

        if (!skipUrlUpdate && window.history && window.history.replaceState) {
            const url = new URL(window.location.href);
            url.searchParams.set('tab', currentTab);
            window.history.replaceState({}, '', url.toString());
        }

        const bar = document.getElementById('notifFloatingSaveBar');
        if (bar) bar.style.display = (isDirty && isSet) ? 'block' : 'none';

        if (typeof window.updateBrowserPermissionUI === 'function') {
            window.updateBrowserPermissionUI();
        }
        document.querySelectorAll('#notificationModal').forEach((m) => m.remove());
        if (!isSet && typeof window.fetchNotificationHistory === 'function') {
            window.fetchNotificationHistory(false);
        }
        if (isSet && typeof window.fetchDndSettings === 'function') {
            window.fetchDndSettings();
        }
    };

    function bindDirtyListeners() {
        const scopes = document.querySelectorAll('[data-dirty-scope="settings"]');
        scopes.forEach((scope) => {
            scope.addEventListener('change', (e) => {
                if (e.target && e.target.tagName === 'INPUT') {
                    // 시간 추가용 임시 입력 필드는 추가 버튼 클릭 시에만 dirty 처리
                    if (['inputTelegramBriefingTime', 'inputWeekdayMedTime', 'inputWeekdayBpTime', 'inputWeekendMedTime', 'inputWeekendBpTime'].includes(e.target.id)) {
                        return;
                    }
                    setDirty(true);
                }
            });
            scope.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('.np-btn-add, .time-chip button') : null;
                if (btn) setDirty(true);
            });
        });
    }

    function waitForModulesAndInit() {
        const start = Date.now();
        const timer = setInterval(async () => {
            const ready = typeof window.fetchNotificationSettings === 'function'
                && typeof window.fetchNotificationHistory === 'function';
            if (!ready && Date.now() - start < 5000) return;
            clearInterval(timer);

            bindDirtyListeners();

            const params = new URLSearchParams(window.location.search);
            const initialTab = params.get('tab') === 'settings' ? 'settings' : 'history';
            window.switchNotifPageTab(initialTab, true);

            if (typeof window.updateBrowserPermissionUI === 'function') {
                window.updateBrowserPermissionUI();
            }
            if (typeof window.fetchNotificationSettings === 'function') {
                await window.fetchNotificationSettings();
            }
            if (typeof window.fetchDndSettings === 'function') {
                await window.fetchDndSettings();
            }
            if (typeof window.fetchNotificationHistory === 'function') {
                await window.fetchNotificationHistory(false);
            }
            setDirty(false);
        }, 60);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', waitForModulesAndInit);
    } else {
        waitForModulesAndInit();
    }
})();
