/**
 * JG Portal 통합 관리자 센터 - 유틸리티, 비밀번호 모달 & UI 제스처 모듈
 * admin-utils.js
 */

// 1. 토스트 알림 표시
function showToast(msg, isError = false) {
    const toast = document.getElementById('adminToast');
    if (!toast) return;
    toast.textContent = msg;
    toast.style.background = isError ? '#dc2626' : '#0f172a';
    toast.classList.add('show');
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3500);
}

// 2. HTML 특수문자 이스케이프 유틸리티
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
}

// 3. 터미널 ANSI 색상 이스케이프 코드 제거 유틸리티
function stripAnsi(str) {
    if (!str) return '';
    return String(str).replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');
}

// 4. 텍스트 클립보드 원클릭 복사 유틸리티
function copyText(text, msg) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => {
            showToast(msg || '클립보드에 복사되었습니다.');
        }).catch(() => {
            fallbackCopyText(text, msg);
        });
    } else {
        fallbackCopyText(text, msg);
    }
}

function fallbackCopyText(text, msg) {
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast(msg || '클립보드에 복사되었습니다.');
    } catch (e) {
        showToast('클립보드 복사 실패: ' + e.message, true);
    }
}

// 5. 🔑 관리자 마스터 비밀번호 모달 제어
function openAdminPasswordModal() {
    const modal = document.getElementById('adminPasswordModal');
    if (!modal) return;
    modal.style.display = 'flex';
    document.documentElement.classList.add('modal-open');
    document.body.classList.add('modal-open');
    setTimeout(() => {
        const passInput = document.getElementById('currentPassInput');
        if (passInput) passInput.focus();
    }, 50);
}

function closeAdminPasswordModal() {
    const modal = document.getElementById('adminPasswordModal');
    if (!modal) return;
    modal.style.display = 'none';
    const hasOpenModal = Array.from(document.querySelectorAll('.admin-modal-backdrop')).some(el => {
        return (el !== modal) && (el.style.display === 'flex' || el.classList.contains('active'));
    });
    if (!hasOpenModal) {
        document.documentElement.classList.remove('modal-open');
        document.body.classList.remove('modal-open');
    }
    const c = document.getElementById('currentPassInput');
    const n = document.getElementById('newPassInput');
    const f = document.getElementById('confirmPassInput');
    if (c) c.value = '';
    if (n) n.value = '';
    if (f) f.value = '';
}

function handlePasswordModalBackdropClick(e) {
    if (e.target && e.target.id === 'adminPasswordModal') {
        closeAdminPasswordModal();
    }
}

// 6. 관리자 비밀번호 변경 API 호출
async function changeAdminPassword(e) {
    if (e) e.preventDefault();
    const currentPassword = document.getElementById('currentPassInput').value;
    const newPassword = document.getElementById('newPassInput').value;
    const confirmPassword = document.getElementById('confirmPassInput').value;

    if (newPassword !== confirmPassword) {
        return alert('새 비밀번호와 확인 비밀번호가 일치하지 않습니다.');
    }
    if (newPassword.length < 6) {
        return alert('비밀번호는 최소 6자 이상으로 설정해주세요.');
    }

    try {
        const res = await fetch('/api/admin/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await res.json();
        if (data.success) {
            showToast(data.message);
            closeAdminPasswordModal();
        } else {
            showToast(data.message, true);
        }
    } catch (err) {
        showToast('비밀번호 변경 실패: ' + err.message, true);
    }
}

// 7. 관리자 페이지 전용: 하단 뉴스 티커 & 긴급 속보 배너 숨김 처리
function adjustTickerPosition() {
    const ticker = document.getElementById('jg-global-ticker-bar');
    const breaking = document.getElementById('jg-global-breaking-bar');
    const bottomNav = document.getElementById('adminBottomNav');

    if (ticker) {
        ticker.style.setProperty('display', 'none', 'important');
        ticker.style.setProperty('visibility', 'hidden', 'important');
        ticker.style.setProperty('height', '0px', 'important');
    }
    if (breaking) {
        breaking.style.setProperty('display', 'none', 'important');
        breaking.style.setProperty('visibility', 'hidden', 'important');
        breaking.style.setProperty('height', '0px', 'important');
    }
    if (bottomNav) {
        bottomNav.style.setProperty('display', 'none', 'important');
    }
    document.body.style.setProperty('padding-bottom', '1.5rem', 'important');
}

// 8. 📱 서브메뉴 내 좌우 터치 스와이프 제스처 핸들러
function initAdminSwipeGestures() {
    const mainContainer = document.querySelector('.admin-main-container');
    if (!mainContainer) return;

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let isTouchCancelled = false;
    let scrollableAncestors = [];

    const SWIPE_BLOCK_SELECTOR = '.pm2-console, .admin-nav-sticky-wrapper, .admin-sidebar, .admin-modal-backdrop, input, textarea, select, canvas, #uplotPrimary, #secUplot';
    const SWIPE_MIN_DISTANCE = 65;

    function collectHorizontalScrollables(startEl) {
        const list = [];
        let node = startEl;
        while (node && node !== mainContainer && node !== document.body) {
            if (node.nodeType === 1) {
                const style = window.getComputedStyle(node);
                const overflowX = style ? style.overflowX : '';
                const canScrollX = (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay')
                    && node.scrollWidth > node.clientWidth + 1;
                if (canScrollX) {
                    list.push({ el: node, startScrollLeft: node.scrollLeft });
                }
            }
            node = node.parentElement;
        }
        return list;
    }

    mainContainer.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) {
            isTouchCancelled = true;
            scrollableAncestors = [];
            return;
        }

        const targetEl = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
        // 터미널 콘솔, 상단 탭바, 모달, 사이드바, 폼 입력, 차트 내부 터치는 서브탭 스와이프 완전 제외
        if (!targetEl || targetEl.closest(SWIPE_BLOCK_SELECTOR)) {
            isTouchCancelled = true;
            scrollableAncestors = [];
            return;
        }

        scrollableAncestors = collectHorizontalScrollables(targetEl);
        isTouchCancelled = false;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
    }, { passive: true });

    mainContainer.addEventListener('touchcancel', () => {
        isTouchCancelled = true;
        scrollableAncestors = [];
    }, { passive: true });

    mainContainer.addEventListener('touchend', (e) => {
        if (isTouchCancelled || !e.changedTouches || e.changedTouches.length === 0) return;

        const endX = e.changedTouches[0].clientX;
        const endY = e.changedTouches[0].clientY;
        const diffX = endX - touchStartX;
        const diffY = endY - touchStartY;
        const elapsed = Date.now() - touchStartTime;

        // 600ms 이내의 제스처, 최소 65px 이동, 세로 스크롤보다 1.4배 이상 가로 지배적인 경우만 스와이프
        if (elapsed < 600 && Math.abs(diffX) >= SWIPE_MIN_DISTANCE && Math.abs(diffX) > Math.abs(diffY) * 1.4) {
            // 표·가로 스크롤 영역 내부라면: 실제 스크롤이 발생했거나, 터치 시작 시점에 해당 방향 끝단이 아니었다면 스와이프 차단
            const blockedByScrollable = scrollableAncestors.some(({ el, startScrollLeft }) => {
                if (Math.abs(el.scrollLeft - startScrollLeft) > 1) return true;
                if (diffX < 0) {
                    // 왼쪽 스와이프(다음 탭): 터치 시작 시 이미 오른쪽 끝단에 도달해 있어야 허용
                    return startScrollLeft + el.clientWidth < el.scrollWidth - 2;
                }
                // 오른쪽 스와이프(이전 탭): 터치 시작 시 이미 왼쪽 끝단에 도달해 있어야 허용
                return startScrollLeft > 2;
            });
            if (blockedByScrollable) return;

            if (typeof SUBTABS_CONFIG === 'undefined' || typeof currentAdminTab === 'undefined') return;
            const subs = (SUBTABS_CONFIG[currentAdminTab] || []).filter(s => !s.isModal);
            if (subs.length <= 1) return;

            const currIdx = subs.findIndex(s => s.id === currentAdminSub);
            if (currIdx === -1) return;

            if (diffX < 0) {
                // 👈 왼쪽으로 스와이프: 다음 서브탭으로 이동 (우측에서 슬라이드 진입)
                if (currIdx < subs.length - 1) {
                    const nextSub = subs[currIdx + 1];
                    if (typeof window.switchAdminSubTab === 'function') {
                        window.switchAdminSubTab(nextSub.id, null, false, 'right');
                    }
                }
            } else {
                // 👉 오른쪽으로 스와이프: 이전 서브탭으로 이동 (좌측에서 슬라이드 진입)
                if (currIdx > 0) {
                    const prevSub = subs[currIdx - 1];
                    if (typeof window.switchAdminSubTab === 'function') {
                        window.switchAdminSubTab(prevSub.id, null, false, 'left');
                    }
                }
            }
        }
    }, { passive: true });
}

// 전역 window 바인딩
window.showToast = showToast;
window.escapeHtml = escapeHtml;
window.stripAnsi = stripAnsi;
window.copyText = copyText;
window.fallbackCopyText = fallbackCopyText;
window.openAdminPasswordModal = openAdminPasswordModal;
window.closeAdminPasswordModal = closeAdminPasswordModal;
window.handlePasswordModalBackdropClick = handlePasswordModalBackdropClick;
window.changeAdminPassword = changeAdminPassword;
window.adjustTickerPosition = adjustTickerPosition;
window.initAdminSwipeGestures = initAdminSwipeGestures;

window.addEventListener('resize', adjustTickerPosition);
window.addEventListener('load', adjustTickerPosition);

// 동적 티커 마운트 감지용 MutationObserver
if (typeof MutationObserver !== 'undefined') {
    const tickerObserver = new MutationObserver(() => {
        adjustTickerPosition();
    });
    if (document.body) {
        tickerObserver.observe(document.body, { childList: true });
    }
}

// 🔒 관리자 페이지 전역 모달 감지 및 배경 스크롤 락 동기화
function syncAdminModalScrollState() {
    const hasOpenModal = Array.from(document.querySelectorAll('.admin-modal-backdrop')).some(el => {
        return el.classList.contains('active') || (el.style.display && el.style.display !== 'none');
    });
    if (hasOpenModal) {
        document.documentElement.classList.add('modal-open');
        document.body.classList.add('modal-open');
    } else {
        document.documentElement.classList.remove('modal-open');
        document.body.classList.remove('modal-open');
    }
}

if (typeof MutationObserver !== 'undefined') {
    const adminModalObserver = new MutationObserver(() => {
        syncAdminModalScrollState();
    });
    const attachModalWatcher = () => {
        document.querySelectorAll('.admin-modal-backdrop').forEach(modalEl => {
            adminModalObserver.observe(modalEl, { attributes: true, attributeFilter: ['style', 'class'] });
        });
    };
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', attachModalWatcher);
    } else {
        attachModalWatcher();
    }
}

// 🕒 대한민국 표준시(KST, Asia/Seoul) 통합 시각 포맷 유틸리티
const _adminKstFmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
});

function formatAdminKst(raw, mode = 'full') {
    if (raw === null || raw === undefined || raw === '') return '-';
    let kstStr = '';
    if (typeof raw === 'number' || raw instanceof Date) {
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return String(raw);
        kstStr = _adminKstFmt.format(d);
    } else {
        const s = String(raw).trim();
        if (!s || s === '-') return '-';
        // ISO-8601 UTC(Z) 또는 명시적 오프셋(±HH:MM) 문자열은 Asia/Seoul 표준시로 변환
        if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
            const d = new Date(s);
            kstStr = Number.isNaN(d.getTime()) ? s.replace('T', ' ') : _adminKstFmt.format(d);
        } else {
            kstStr = s.replace('T', ' ');
        }
    }
    if (mode === 'minute') return kstStr.slice(0, 16);
    if (mode === 'short') return kstStr.length >= 19 ? kstStr.slice(5, 19) : kstStr.slice(5);
    if (mode === 'short-min') return kstStr.slice(5, 16);
    if (mode === 'compact') return kstStr.replace(/[-:\s]/g, '').slice(0, 14);
    return kstStr.slice(0, 19);
}
window.formatAdminKst = formatAdminKst;
