/**
 * JG Portal 통합 관리자 센터 - 코어 유틸 & 내비게이션 모듈
 * admin-core.js
 */


// 5. 🗂️ 대메뉴별 서브메뉴(창) 설정 명세 (admin-tabs-config.js에서 로드)
const SUBTABS_CONFIG = window.ADMIN_SUBTABS_CONFIG || {};
let currentAdminTab = 'tab-overview';
let currentAdminSub = 'subpane-overview-home';

// 6. 관리자 좌측 사이드바 서브메뉴 제어
function toggleAdminSidebar(show) {
    const sidebar = document.getElementById('adminSidebar');
    const overlay = document.getElementById('adminSidebarOverlay');
    if (!sidebar || !overlay) return;
    const isOpen = sidebar.classList.contains('active');
    const shouldOpen = (typeof show === 'boolean') ? show : !isOpen;
    if (shouldOpen) {
        const groupKey = (currentAdminTab || 'tab-overview').replace('tab-', '');
        document.querySelectorAll('.admin-sidebar-group').forEach(grp => {
            grp.classList.toggle('expanded', grp.id === `sidebar-group-${groupKey}`);
        });
        sidebar.classList.add('active');
        overlay.classList.add('active');
    } else {
        sidebar.classList.remove('active');
        overlay.classList.remove('active');
    }
}

// 7. 사이드바 아코디언 그룹 토글 (PC 접힘 모드에서는 해당 탭 즉시 전환)
function toggleSidebarGroup(groupKey, fallbackTabId) {
    const targetTab = fallbackTabId || `tab-${groupKey}`;
    if (document.body.classList.contains('admin-sidebar-collapsed')) {
        if (document.getElementById(targetTab)) {
            switchAdminTab(targetTab, null, null, true);
        }
        return;
    }
    const groupEl = document.getElementById(`sidebar-group-${groupKey}`);
    if (!groupEl) return;
    const willExpand = !groupEl.classList.contains('expanded');
    document.querySelectorAll('.admin-sidebar-group').forEach(el => el.classList.remove('expanded'));
    if (willExpand) groupEl.classList.add('expanded');
}

// 9-0. 🧲 탭/서브탭 캡슐 버튼 컨테이너 내부 안전 자석 중앙 정렬 헬퍼
function scrollTabIntoCenter(container, button, smooth = true) {
    if (!container || !button) return;
    
    // 만약 전체 내용이 컨테이너 너비보다 작거나 같으면 스크롤 불필요 (맨 왼쪽 0 고정)
    if (container.scrollWidth <= container.clientWidth) {
        container.scrollTo({ left: 0, behavior: smooth ? 'smooth' : 'auto' });
        return;
    }

    // 만약 첫 번째 버튼이면 항상 맨 왼쪽(scrollLeft = 0)으로 고정
    if (button === container.firstElementChild) {
        container.scrollTo({ left: 0, behavior: smooth ? 'smooth' : 'auto' });
        return;
    }
    // 만약 마지막 버튼이면 항상 맨 오른쪽 끝으로 스크롤
    if (button === container.lastElementChild) {
        container.scrollTo({ left: Math.max(0, container.scrollWidth - container.clientWidth), behavior: smooth ? 'smooth' : 'auto' });
        return;
    }

    // 현재 버튼이 이미 화면 안에 온전히 다 보이고 있다면 굳이 스크롤 이동하지 않음
    const curScroll = container.scrollLeft;
    const contWidth = container.clientWidth;
    const btnLeft = button.offsetLeft;
    const btnRight = btnLeft + button.offsetWidth;
    if (btnLeft >= curScroll + 10 && btnRight <= curScroll + contWidth - 10) {
        return;
    }

    // 버튼이 가려져 있는 경우만 부드럽게 중심 정렬
    const targetScrollLeft = btnLeft - (contWidth / 2) + (button.offsetWidth / 2);
    container.scrollTo({
        left: Math.max(0, targetScrollLeft),
        behavior: smooth ? 'smooth' : 'auto'
    });
}

// 9. 2단 서브탭 바 동적 렌더링
function renderSubTabs(tabId, activeSubId = null) {
    const nav = document.getElementById('adminSubtabsNav');
    if (!nav) return;
    const subs = SUBTABS_CONFIG[tabId] || [];
    const targetId = (activeSubId && activeSubId !== 'all') ? activeSubId : (subs[0] ? subs[0].id : '');

    nav.innerHTML = subs.map(sub => {
        if (sub.isModal) {
            return `
                <button type="button" class="admin-subtab-btn" onclick="openAdminPasswordModal()">
                    <span>${sub.icon}</span> <span>${sub.label}</span>
                </button>
            `;
        }
        const isActive = (sub.id === targetId);
        return `
            <button type="button" class="admin-subtab-btn ${isActive ? 'active' : ''}" data-sub="${sub.id}" onclick="switchAdminSubTab('${sub.id}', this, true)">
                <span>${sub.icon}</span> <span>${sub.label}</span>
            </button>
        `;
    }).join('');

    // 🧲 2단 서브탭 렌더링 직후 활성 서브탭 자석 중앙 정렬
    setTimeout(() => {
        const activeSubBtn = nav.querySelector('.admin-subtab-btn.active');
        if (activeSubBtn) {
            scrollTabIntoCenter(nav, activeSubBtn, true);
        }
    }, 40);
}

// 9-1. 관리자 페이지 상단 스크롤 헬퍼 (모바일/PC 지원)
function scrollAdminToTop(smooth = true) {
    try {
        window.scrollTo({
            top: 0,
            left: 0,
            behavior: smooth ? 'smooth' : 'auto'
        });
    } catch (e) {
        window.scrollTo(0, 0);
    }
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
}

// 10. 서브 창(카드 패널) 전환 핸들러
function switchAdminSubTab(subId, btn, shouldScroll = false, slideDirection = null) {
    if (shouldScroll) {
        scrollAdminToTop(true);
    }
    const subs = SUBTABS_CONFIG[currentAdminTab] || [];
    if (!subId || subId === 'all' || !subs.some(s => s.id === subId)) {
        subId = subs[0] ? subs[0].id : '';
    }
    currentAdminSub = subId;
    const currentPane = document.getElementById(currentAdminTab);
    if (!currentPane) return;

    const subPanes = currentPane.querySelectorAll('.admin-sub-pane');
    subPanes.forEach(pane => {
        pane.classList.remove('slide-from-right', 'slide-from-left');
        if (pane.id === subId) {
            pane.classList.remove('hidden-pane');
            if (slideDirection === 'right') {
                void pane.offsetWidth;
                pane.classList.add('slide-from-right');
            } else if (slideDirection === 'left') {
                void pane.offsetWidth;
                pane.classList.add('slide-from-left');
            }
        } else {
            pane.classList.add('hidden-pane');
        }
    });

    // 💻 로그 서브패널 전환 시 최신 로그(최하단) 자동 스크롤 보정
    if (subId === 'subpane-overview-logs' && typeof window.scrollPm2LogsToBottom === 'function') {
        setTimeout(window.scrollPm2LogsToBottom, 60);
    }

    // 상단 서브탭 버튼 active 갱신 및 🧲 서브탭 자석 스크롤 효과 (중앙 정렬)
    const subNav = document.getElementById('adminSubtabsNav');
    document.querySelectorAll('.admin-subtab-btn').forEach(b => {
        if (b.getAttribute('data-sub') === subId) {
            b.classList.add('active');
            if (subNav) scrollTabIntoCenter(subNav, b, true);
        } else {
            b.classList.remove('active');
        }
    });

    // 사이드바 서브링크 active 갱신
    document.querySelectorAll('.admin-sidebar-sublink').forEach(link => {
        const linkTab = link.getAttribute('data-tab');
        const linkSub = link.getAttribute('data-sub');
        if (linkTab === currentAdminTab && linkSub === subId) {
            link.classList.add('active');
        } else {
            link.classList.remove('active');
        }
    });

    // 브라우저 히스토리 동기화 (뒤로가기 시 이전 탭 복원)
    const nextHash = `#${currentAdminTab}:${subId}`;
    if (!window._adminHistoryLock && history.pushState && window.location.hash !== nextHash) {
        history.pushState({ tab: currentAdminTab, sub: subId }, '', nextHash);
    }

    // 마지막 선택 서브탭 저장
    try {
        localStorage.setItem('admin_last_sub', subId);
    } catch (e) {}

    // 서브패널 진입 시 실시간 데이터 로더 자동 호출
    const subLoaderMap = {
        'subpane-overview-home': 'loadOverviewHomeBriefing',
        'subpane-modules-search': 'loadAdminSearchStatus',
        'subpane-modules-widgets': 'loadDashboardWidgetsList',
        'subpane-modules-notice': 'loadAdminNoticeConfig',
        'subpane-security-policy': 'loadSecurityRuntimeStack',
        'subpane-security-push': 'loadAdminPushSubscriptions',
        'subpane-security-audit': 'loadAdminAuditLogs',
        'subpane-security-check': 'runAdminSecuritySelfCheck',
        'subpane-notify-server-alerts': 'loadServerAlertConfig',
        'subpane-notify-schedulers': 'loadAdminSchedulers',
        'subpane-blood-care': 'loadBloodCareSummary',
        'subpane-blood-events': 'loadBloodEvents',
        'subpane-asset-events': 'loadAssetEvents',
        'subpane-album-storage': 'loadAlbumStorageStatus',
        'subpane-news-weather': 'loadNewsWeatherOverview',
        'subpane-news-ai': 'loadNewsAiGovernance',
        'subpane-life-calendar': 'loadAdminLifeSummary',
        'subpane-life-memo': 'loadAdminLifeSummary',
        'subpane-life-kindergarten': 'loadAdminLifeSummary',
        'subpane-ai-status': 'checkAdminAiHealth',
        'subpane-ai-audit': 'loadAdminAiAuditLogs',
        'subpane-ai-ops': 'loadAdminAiOps',
        'subpane-wiki-governance': 'loadWikiGovernance',
        'subpane-study-overview': 'loadAdminStudyOverview',
        'subpane-study-profiles': 'loadAdminStudyOverview',
        'subpane-study-missions': 'loadAdminStudyMissionsTab',
        'subpane-study-plaza': 'loadAdminStudyPlazaTab',
        'subpane-study-creative': 'loadAdminStudyCreativeTab',
        'subpane-study-telegram': 'loadAdminStudyOverview',
        'subpane-study-kids': 'loadAdminStudyOverview'
    };
    if (subLoaderMap[subId] && typeof window[subLoaderMap[subId]] === 'function') {
        window[subLoaderMap[subId]]();
    }
    const svcLogSubMap = {
        'subpane-blood-logs': 'blood',
        'subpane-asset-logs': 'asset',
        'subpane-album-logs': 'album',
        'subpane-wiki-logs': 'wiki'
    };
    if (svcLogSubMap[subId] && typeof window.fetchServiceLogs === 'function') {
        window.fetchServiceLogs(svcLogSubMap[subId], true);
    }
}

// 사이드바에서 대메뉴 & 서브메뉴 동시 전환
function switchAdminTabAndSub(tabId, subId) {
    switchAdminTab(tabId, null, subId, true);
    toggleAdminSidebar(false);
    scrollAdminToTop(true);
}

function switchAdminTabAndClose(tabId) {
    switchAdminTab(tabId, null, null, true);
    toggleAdminSidebar(false);
    scrollAdminToTop(true);
}

function updateBottomNavActive(tabId) {
    document.querySelectorAll('.admin-bottom-nav-item').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
}

// 12. 대메뉴 탭 전환 핸들러
function switchAdminTab(tabId, btn, targetSubId = null, shouldScroll = true) {
    const pane = document.getElementById(tabId);
    if (!pane) return;

    if (shouldScroll) scrollAdminToTop(true);

    const subs = SUBTABS_CONFIG[tabId] || [];
    const validTargetSubId = targetSubId && targetSubId !== 'all'
        ? targetSubId
        : (subs[0] ? subs[0].id : 'all');

    currentAdminTab = tabId;
    currentAdminSub = validTargetSubId;

    try {
        localStorage.setItem('admin_last_tab', tabId);
        localStorage.setItem('admin_last_sub', validTargetSubId);
    } catch (e) {}

    document.querySelectorAll('.admin-tab-pane').forEach(el => el.classList.remove('active'));
    pane.classList.add('active');

    updateBottomNavActive(tabId);
    renderSubTabs(tabId, validTargetSubId);
    switchAdminSubTab(validTargetSubId);

    // 사이드바 아코디언 & 헤더 현재 위치 뱃지 동기화
    const groupKey = tabId.replace('tab-', '');
    const crumbEl = document.getElementById('adminActiveTabBadge');
    document.querySelectorAll('.admin-sidebar-group').forEach(grp => {
        const parentBtn = grp.querySelector('.admin-sidebar-parent');
        const isMatch = grp.id === `sidebar-group-${groupKey}`;
        if (isMatch) {
            grp.classList.add('expanded');
            if (parentBtn) {
                parentBtn.classList.add('active');
                if (crumbEl) {
                    const labelEl = parentBtn.querySelector('.admin-sidebar-parent-left');
                    if (labelEl) crumbEl.textContent = labelEl.textContent.trim();
                }
            }
        } else {
            grp.classList.remove('expanded');
            if (parentBtn) parentBtn.classList.remove('active');
        }
    });

    // 데이터 로드 디스패치
    if (tabId === 'tab-overview') {
        if (typeof window.loadOverviewData === 'function') window.loadOverviewData();
        if (typeof window.fetchPm2Logs === 'function') window.fetchPm2Logs();
    } else if (tabId === 'tab-notify') {
        if (typeof window.loadAdminPushSubscriptions === 'function') window.loadAdminPushSubscriptions();
        if (typeof window.loadServerAlertConfig === 'function') window.loadServerAlertConfig();
    } else if (tabId === 'tab-blood') {
        if (typeof window.loadBloodData === 'function') window.loadBloodData();
        if (typeof window.fetchBloodConfigs === 'function') window.fetchBloodConfigs();
    } else if (tabId === 'tab-asset') {
        if (typeof window.loadAssetData === 'function') window.loadAssetData();
    } else if (tabId === 'tab-news') {
        if (typeof window.loadNewsData === 'function') window.loadNewsData();
        if (typeof window.loadNewsLogs === 'function') window.loadNewsLogs();
        if (typeof window.fetchNewsFileLogs === 'function') window.fetchNewsFileLogs();
    } else if (tabId === 'tab-album') {
        if (typeof window.loadAlbumAdminStats === 'function') window.loadAlbumAdminStats();
        if (typeof window.loadAlbumAdminPhotos === 'function') window.loadAlbumAdminPhotos();
        if (typeof window.loadAlbumAdminMembers === 'function') window.loadAlbumAdminMembers();
        if (typeof window.loadAlbumAiLogs === 'function') window.loadAlbumAiLogs();
    } else if (tabId === 'tab-wiki') {
        if (typeof window.loadWikiAdminOverview === 'function') window.loadWikiAdminOverview();
        if (typeof window.loadWikiAdminRoutines === 'function') window.loadWikiAdminRoutines();
        if (typeof window.loadWikiAdminDdays === 'function') window.loadWikiAdminDdays();
        if (typeof window.loadWikiAdminConfigs === 'function') window.loadWikiAdminConfigs();
        if (typeof window.loadWikiAdminPages === 'function') window.loadWikiAdminPages();
    } else if (tabId === 'tab-backup') {
        if (typeof window.loadBackupAdminStatus === 'function') window.loadBackupAdminStatus();
        if (typeof window.loadBackupAdminLogs === 'function') window.loadBackupAdminLogs();
    } else if (tabId === 'tab-database') {
        if (typeof window.initDbManager === 'function') window.initDbManager();
    } else if (tabId === 'tab-security') {
        if (typeof window.loadSecurityLogs === 'function') window.loadSecurityLogs();
    }
}

// 14. URL 해시·히스토리 기반 탭 전환
function handleHashTab(stateObj) {
    const st = stateObj && stateObj.tab ? stateObj : null;
    const rawHash = (window.location.hash || '').substring(1);
    const [hTab, hSub] = rawHash ? rawHash.split(':') : ['', ''];
    const targetTab = (st && st.tab) || hTab;
    const targetSub = (st && st.sub) || hSub;
    if (!targetTab || !document.getElementById(targetTab)) return false;
    window._adminHistoryLock = true;
    try { switchAdminTab(targetTab, null, targetSub && targetSub !== 'all' ? targetSub : null, false); }
    finally { window._adminHistoryLock = false; }
    return true;
}

// 전역 window 바인딩
Object.assign(window, {
    toggleAdminSidebar, toggleSidebarGroup, renderSubTabs, scrollAdminToTop,
    switchAdminSubTab, switchAdminTabAndSub, switchAdminTabAndClose,
    updateBottomNavActive, switchAdminTab, handleHashTab
});

// 15. 이벤트 리스너 등록 (뒤로가기/앞으로가기 시 이전 탭 복원)
window.addEventListener('popstate', (e) => { handleHashTab(e.state); });
window.addEventListener('hashchange', () => { handleHashTab(); });

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('adminPasswordModal');
        if (modal && modal.style.display === 'flex') closeAdminPasswordModal();
        else toggleAdminSidebar(false);
    }
});

// 17. 초기 로드: 명시적 해시 -> 마지막 저장된 탭 -> 기본 관제 홈 순으로 복원
document.addEventListener('DOMContentLoaded', () => {
    window._adminHistoryLock = true;
    try {
        const switchedByHash = handleHashTab();
        if (!switchedByHash) {
            let initialTab = 'tab-overview', initialSub = null;
            try {
                const savedTab = localStorage.getItem('admin_last_tab');
                const savedSub = localStorage.getItem('admin_last_sub');
                if (savedTab && document.getElementById(savedTab)) initialTab = savedTab;
                if (savedSub && savedSub !== 'all') initialSub = savedSub;
            } catch (e) {}
            switchAdminTab(initialTab, null, initialSub, false);
        }
        if (history.replaceState) {
            history.replaceState({ tab: currentAdminTab, sub: currentAdminSub }, '', `#${currentAdminTab}:${currentAdminSub}`);
        }
    } finally {
        window._adminHistoryLock = false;
    }

    try {
        if (localStorage.getItem('admin_selected_server_tab') === 'secondary' && typeof window.switchServerTab === 'function') {
            window.switchServerTab('secondary');
        }
    } catch (e) {}

    if (currentAdminTab !== 'tab-overview' && typeof window.loadOverviewData === 'function') window.loadOverviewData();
    if (typeof window.startOverviewPolling === 'function') window.startOverviewPolling();
    initAdminSwipeGestures();
    setTimeout(() => {
        const activeSub = document.querySelector('.admin-subtab-btn.active');
        const subNav = document.getElementById('adminSubtabsNav');
        if (activeSub && subNav) scrollTabIntoCenter(subNav, activeSub, false);
    }, 100);

    adjustTickerPosition();
    setTimeout(adjustTickerPosition, 300);
    setTimeout(adjustTickerPosition, 1000);
});
