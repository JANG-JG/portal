/**
 * ==============================================================================
 * 아이 학습실 · 암호화 텔레그램 · 아이 계정 관리 모듈 (admin-study.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 & XSS 방어
 * [규칙 8] API 키/텔레그램 ID 평문 미노출 | [규칙 11] 관리자 통합 제어
 * ==============================================================================
 */

// 렌더링 헬퍼(escStudyAdmin, studyToast, renderStudy* 등)는 admin-study-render.js 로 분리됨

let latestStudyChildren = [];
let latestStudyKidAccounts = [];

async function loadAdminStudyOverview() {
    try {
        const res = await fetch('/api/admin/study/overview', { credentials: 'same-origin' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '조회 실패');

        latestStudyChildren = data.children || [];
        latestStudyKidAccounts = data.kidAccounts || [];
        if (typeof window.renderStudyPreGenPanel === 'function') window.renderStudyPreGenPanel(data.pregen);
        renderStudyStatusCards(data);
        renderStudyConfigForm(data.config || {});
        populateStudyProfileSelectors(latestStudyChildren, latestStudyKidAccounts);
        renderStudyChildrenCards(latestStudyChildren, latestStudyKidAccounts);
        renderStudyRecentSheets(data.recentSheets || []);
        renderStudyTelegramUsers(data.telegramUsers || []);
        renderStudyTelegramLogs(data.telegramLogs || []);
        renderStudyKidAccounts(latestStudyKidAccounts);
    } catch (err) {
        studyToast(err.message || '학습실 현황을 불러오지 못했습니다.', true);
    }
}

function toggleAddStudyProfileForm() {
    const form = document.getElementById('adminStudyAddProfileForm');
    if (!form) return;
    const isHidden = form.style.display === 'none' || !form.style.display;
    form.style.display = isHidden ? 'grid' : 'none';
}

function onKidProfileModeChange() {
    const mode = document.getElementById('kidProfileModeSelect')?.value || 'create_new';
    const yearWrap = document.getElementById('kidBirthYearWrap');
    const linkWrap = document.getElementById('kidLinkProfileWrap');
    if (yearWrap) yearWrap.style.display = mode === 'create_new' ? 'block' : 'none';
    if (linkWrap) linkWrap.style.display = mode === 'link_existing' ? 'block' : 'none';
}

async function saveAdminStudyConfig(event) {
    event.preventDefault();
    const dailyLimit = Number(document.getElementById('studyDailyLimitInput')?.value || 200);
    const geminiModel = String(document.getElementById('studyGeminiModelInput')?.value || '').trim();
    const parentPin = String(document.getElementById('studyParentPinInput')?.value || '').trim();
    const clearParentPin = Boolean(document.getElementById('studyClearParentPinChk')?.checked);

    try {
        const res = await fetch('/api/admin/study/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ dailyLimit, geminiModel, parentPin, clearParentPin })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '저장 실패');
        studyToast(data.message || '설정이 저장되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '설정 저장에 실패했습니다.', true);
    }
}

async function createAdminStudyProfile(event) {
    event.preventDefault();
    const payload = {
        avatarEmoji: document.getElementById('newStudyEmojiInput')?.value || '🐣',
        displayName: document.getElementById('newStudyNameInput')?.value || '',
        birthYear: Number(document.getElementById('newStudyBirthYearInput')?.value || 2023),
        targetReward: document.getElementById('newStudyRewardInput')?.value || '',
        linkedUsername: document.getElementById('newStudyLinkKidSelect')?.value || ''
    };
    try {
        const res = await fetch('/api/admin/study/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '프로필 추가 실패');
        studyToast(data.message || '새 학습 프로필이 추가되었습니다.');
        document.getElementById('adminStudyAddProfileForm')?.reset();
        const form = document.getElementById('adminStudyAddProfileForm');
        if (form) form.style.display = 'none';
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '프로필 추가 중 오류가 발생했습니다.', true);
    }
}

async function createProfileFromKidAccount(username, nickname, emoji) {
    try {
        const res = await fetch('/api/admin/study/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
                displayName: nickname || username,
                avatarEmoji: emoji || '🧒',
                birthYear: 2022,
                linkedUsername: username
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '학습 프로필 생성 실패');
        studyToast(data.message || '학습 프로필이 생성되어 연결되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '학습 프로필 생성 실패', true);
    }
}

async function saveAdminStudyProfile(event, childId) {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = {
        avatarEmoji: form.avatarEmoji?.value || '',
        displayName: form.displayName?.value || '',
        birthYear: form.birthYear?.value || '',
        targetReward: form.targetReward?.value || '',
        linkedUsername: form.linkedUsername ? form.linkedUsername.value : undefined
    };
    try {
        const res = await fetch(`/api/admin/study/profile/${encodeURIComponent(childId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '프로필 저장 실패');
        studyToast(data.message || '프로필이 저장되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '프로필 저장 중 오류가 발생했습니다.', true);
    }
}

async function deleteAdminStudyProfile(childId, name) {
    if (!confirm(`'${name}' 학습 프로필을 삭제할까요? (생성된 학습지 이력은 DB에 보존됩니다)`)) return;
    try {
        const res = await fetch(`/api/admin/study/profile/${encodeURIComponent(childId)}`, {
            method: 'DELETE',
            credentials: 'same-origin'
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '삭제 실패');
        studyToast(data.message || '학습 프로필이 삭제되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '프로필 삭제 실패', true);
    }
}

async function addAdminTelegramUser(event) {
    event.preventDefault();
    const telegramId = String(document.getElementById('tgUserIdInput')?.value || '').trim();
    const label = String(document.getElementById('tgUserLabelInput')?.value || '').trim();
    const portalUsername = String(document.getElementById('tgPortalUsernameInput')?.value || '').trim();
    const role = document.getElementById('tgUserRoleSelect')?.value === 'admin' ? 'admin' : 'family';

    try {
        const res = await fetch('/api/admin/study/telegram/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ telegramId, label, portalUsername, role })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '등록 실패');
        studyToast(data.message || '텔레그램 ID가 암호화 등록되었습니다.');
        document.getElementById('studyTelegramAddForm')?.reset();
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '텔레그램 사용자 등록 실패', true);
    }
}

async function updateAdminTelegramUserRole(id, btnEl) {
    const role = document.getElementById(`tgUserRoleSelect_${Number(id)}`)?.value === 'admin' ? 'admin' : 'family';
    if (btnEl) btnEl.disabled = true;
    try {
        const res = await fetch(`/api/admin/study/telegram/users/${encodeURIComponent(id)}/role`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ role })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '권한 변경 실패');
        studyToast(data.message || '권한이 변경되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '권한 변경 실패', true);
    } finally {
        if (btnEl) btnEl.disabled = false;
    }
}

async function toggleAdminTelegramUser(id, enabled) {
    try {
        const res = await fetch(`/api/admin/study/telegram/users/${encodeURIComponent(id)}/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ enabled })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '상태 변경 실패');
        studyToast(data.message || '상태가 변경되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '상태 변경 실패', true);
    }
}

async function deleteAdminTelegramUser(id) {
    if (!confirm('이 텔레그램 허용 사용자를 목록에서 삭제할까요?')) return;
    try {
        const res = await fetch(`/api/admin/study/telegram/users/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            credentials: 'same-origin'
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '삭제 실패');
        studyToast(data.message || '삭제되었습니다.');
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '삭제 실패', true);
    }
}

async function createAdminKidAccount(event) {
    event.preventDefault();
    const username = String(document.getElementById('kidUsernameInput')?.value || '').trim();
    const nickname = String(document.getElementById('kidNicknameInput')?.value || '').trim();
    const initialPin = String(document.getElementById('kidPinInput')?.value || '').trim();
    const emoji = String(document.getElementById('kidEmojiInput')?.value || '🎒').trim();
    const profileMode = String(document.getElementById('kidProfileModeSelect')?.value || 'create_new').trim();
    const birthYear = Number(document.getElementById('kidBirthYearInput')?.value || 2022);
    const linkChildId = String(document.getElementById('kidLinkProfileSelect')?.value || '').trim();

    try {
        const res = await fetch('/api/admin/study/kid-account', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ username, nickname, initialPin, emoji, profileMode, birthYear, linkChildId })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || '계정 발급 실패');

        const resultBox = document.getElementById('adminStudyInviteResult');
        if (resultBox) {
            resultBox.style.display = 'block';
            resultBox.innerHTML = `
                <div style="font-weight:700; margin-bottom:0.35rem;">🎉 ${escStudyAdmin(data.message)}</div>
                <div style="word-break:break-all; margin-bottom:0.5rem;">초대 링크: <code>${escStudyAdmin(data.inviteUrl)}</code></div>
                <div style="display:flex; gap:0.4rem; flex-wrap:wrap;"><button type="button" class="btn-admin btn-admin-outline btn-admin-sm" onclick="copyStudyInviteUrl('${escStudyAdmin(data.inviteUrl)}')">📋 초대 링크 복사</button></div>
            `;
        }
        studyToast('아이 전용 태블릿 계정이 발급되었습니다!');
        document.getElementById('studyKidAccountForm')?.reset();
        onKidProfileModeChange();
        await loadAdminStudyOverview();
    } catch (err) {
        studyToast(err.message || '계정 발급에 실패했습니다.', true);
    }
}

async function copyStudyInviteUrl(url) {
    try { await navigator.clipboard.writeText(url); studyToast('링크가 클립보드에 복사되었습니다.'); }
    catch (e) { prompt('아래 링크를 복사해 주세요:', url); }
}

Object.assign(window, {
    loadAdminStudyOverview, toggleAddStudyProfileForm, onKidProfileModeChange,
    createAdminStudyProfile, createProfileFromKidAccount, saveAdminStudyConfig,
    saveAdminStudyProfile, deleteAdminStudyProfile, addAdminTelegramUser,
    updateAdminTelegramUserRole, toggleAdminTelegramUser, deleteAdminTelegramUser,
    createAdminKidAccount, copyStudyInviteUrl
});
