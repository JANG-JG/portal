/**
 * JG 통합 관리자 센터 - 빠른 메뉴·기능 검색 팔레트 (Ctrl+K)
 * admin-quick-jump.js (native <dialog> + closedby="any" progressive fallback)
 */
(function () {
    'use strict';

    const TAB_META = {
        'tab-overview': { label: '통합 관제 홈', section: '관제 & 지능 허브', icon: '🖥️', keywords: '서버 모니터링 cpu ram pm2 로그 노트9 hp 보조서버' },
        'tab-ai': { label: 'AI & 통합검색', section: '관제 & 지능 허브', icon: '🤖', keywords: 'ai 비서 프롬프트 ollama exaone 감사 통합검색 웹봇 시드 rss' },
        'tab-notify': { label: '알림 & 텔레그램 허브', section: '관제 & 지능 허브', icon: '🔔', keywords: '웹푸시 푸시 기기 텔레그램 봇 화이트리스트 서버알림 장애알림' },
        'tab-blood': { label: '건강 관리', section: '우리 가족 서비스', icon: '💊', keywords: '혈압 건강 약 복약 체온 해열 병원 csv 백업 ocr 기준치' },
        'tab-asset': { label: '자산·금융 관리', section: '우리 가족 서비스', icon: '💰', keywords: '주식 계좌 포트폴리오 배당 체결 알림 ocr 시세 ai 진단' },
        'tab-news': { label: '뉴스·날씨 브리핑', section: '우리 가족 서비스', icon: '📰', keywords: '뉴스 수집 기사 요약 속보 날씨 레이더 기상특보 텔레그램' },
        'tab-album': { label: '가족 사진첩', section: '우리 가족 서비스', icon: '📸', keywords: '사진 앨범 스토리지 ssd 캐시 구성원 ai 분석' },
        'tab-wiki': { label: '가족 위키', section: '우리 가족 서비스', icon: '📖', keywords: '위키 퀵카드 루틴 할일 dday 소모품 와이파이 wifi 의료 문서' },
        'tab-study': { label: '아이 학습실', section: '우리 가족 서비스', icon: '🎒', keywords: '학습지 아이 태블릿 도장 오답 미션 포켓몬 광장 색칠 계정' },
        'tab-life': { label: '생활·가족 도구', section: '우리 가족 서비스', icon: '🗓️', keywords: '캘린더 일정 알림 메모 장보기 유치원 사진 수집기' },
        'tab-modules': { label: '서비스·위젯 관리', section: '데이터 & 보안', icon: '🧩', keywords: '모듈 플러그인 위젯 배치 대시보드 공지 배너' },
        'tab-backup': { label: '통합 백업 센터', section: '데이터 & 보안', icon: '💾', keywords: '백업 zip 정기백업 db 복원 로그' },
        'tab-database': { label: '데이터베이스', section: '데이터 & 보안', icon: '🗄️', keywords: 'sqlite db 테이블 sql 쿼리 콘솔 스키마 브라우징' },
        'tab-security': { label: '계정 & 보안', section: '데이터 & 보안', icon: '🛡️', keywords: '가족 계정 권한 rbac 로그인 이력 sso 비밀번호 감사' }
    };

    let selectedIdx = 0;
    let filteredItems = [];

    function escapeHtml(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
        return String(str || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }

    function buildIndex() {
        const items = [];
        const cfg = window.ADMIN_SUBTABS_CONFIG || {};
        Object.entries(TAB_META).forEach(([tabId, meta]) => {
            const subs = cfg[tabId] || [];
            subs.forEach(sub => {
                items.push({
                    tabId,
                    subId: sub.id,
                    isModal: Boolean(sub.isModal),
                    icon: sub.icon || meta.icon,
                    title: sub.label,
                    parentLabel: meta.label,
                    section: meta.section,
                    searchText: `${meta.section} ${meta.label} ${sub.label} ${meta.keywords}`.toLowerCase()
                });
            });
        });
        return items;
    }

    function renderResults(query) {
        const listEl = document.getElementById('adminQuickJumpList');
        if (!listEl) return;
        const q = String(query || '').trim().toLowerCase();
        const all = buildIndex();
        filteredItems = q
            ? all.filter(item => q.split(/\s+/).every(tok => item.searchText.includes(tok)))
            : all.slice(0, 14);
        selectedIdx = 0;

        if (!filteredItems.length) {
            listEl.innerHTML = '<div style="padding:1.5rem; text-align:center; color:var(--adm-text-muted); font-size:0.84rem;">일치하는 메뉴나 설정이 없습니다.</div>';
            return;
        }

        listEl.innerHTML = filteredItems.map((item, idx) => `
            <button type="button" class="admin-quickjump-item ${idx === 0 ? 'is-selected' : ''}" data-qj-idx="${idx}">
                <span class="admin-quickjump-item-left">
                    <span>${escapeHtml(item.icon)}</span>
                    <span class="admin-quickjump-item-title">${escapeHtml(item.title)}</span>
                </span>
                <span class="admin-quickjump-item-meta">${escapeHtml(item.section)} · ${escapeHtml(item.parentLabel)}</span>
            </button>
        `).join('');

        listEl.querySelectorAll('.admin-quickjump-item').forEach(btn => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-qj-idx'));
                executeItem(filteredItems[idx]);
            });
        });
    }

    function updateSelection() {
        const listEl = document.getElementById('adminQuickJumpList');
        if (!listEl) return;
        const buttons = listEl.querySelectorAll('.admin-quickjump-item');
        buttons.forEach((btn, idx) => {
            const active = idx === selectedIdx;
            btn.classList.toggle('is-selected', active);
            if (active) btn.scrollIntoView({ block: 'nearest' });
        });
    }

    function executeItem(item) {
        if (!item) return;
        closeAdminQuickJump();
        if (item.isModal && typeof window.openAdminPasswordModal === 'function') {
            window.openAdminPasswordModal();
            return;
        }
        if (typeof window.switchAdminTabAndSub === 'function') {
            window.switchAdminTabAndSub(item.tabId, item.subId);
        }
    }

    function openAdminQuickJump() {
        const dialog = document.getElementById('adminQuickJumpDialog');
        const input = document.getElementById('adminQuickJumpInput');
        if (!dialog || typeof dialog.showModal !== 'function') return;
        if (input) input.value = '';
        renderResults('');
        if (!dialog.open) dialog.showModal();
        if (input) input.focus();
    }

    function closeAdminQuickJump() {
        const dialog = document.getElementById('adminQuickJumpDialog');
        if (dialog && dialog.open) dialog.close();
    }

    function installClosedByFallback(dialog) {
        if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
        const isOutside = (e) => {
            const r = dialog.getBoundingClientRect();
            return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
        dialog.addEventListener('pointerup', (e) => {
            if (pressedOutside && isOutside(e) && dialog.open) dialog.close();
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        const dialog = document.getElementById('adminQuickJumpDialog');
        const input = document.getElementById('adminQuickJumpInput');
        installClosedByFallback(dialog);

        if (input) {
            input.addEventListener('input', () => renderResults(input.value));
            input.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (filteredItems.length) {
                        selectedIdx = (selectedIdx + 1) % filteredItems.length;
                        updateSelection();
                    }
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    if (filteredItems.length) {
                        selectedIdx = (selectedIdx - 1 + filteredItems.length) % filteredItems.length;
                        updateSelection();
                    }
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    executeItem(filteredItems[selectedIdx]);
                }
            });
        }

        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (dialog && dialog.open) closeAdminQuickJump();
                else openAdminQuickJump();
            }
        });
    });

    window.openAdminQuickJump = openAdminQuickJump;
    window.closeAdminQuickJump = closeAdminQuickJump;
})();
