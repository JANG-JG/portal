/**
 * 관리자 페이지 가족 구성원 모달 및 계정 액션 스크립트 (admin-family-modals.js)
 */

/**
 * 3. 가족 초대 링크 생성 모달
 */
function openAddFamilyModal() {
    const modal = document.getElementById('addFamilyModal');
    const form = document.getElementById('addFamilyForm');
    if (!modal || !form) return;
    form.reset();

    const defaultServices = (cachedModuleList && cachedModuleList.length > 0)
        ? cachedModuleList.filter(m => m.defaultFamilyAllowed).map(m => m.id)
        : ['album', 'wiki', 'news'];
    renderModuleCheckboxes('addFamilyServiceCheckboxList', defaultServices, 'chkAdd');

    modal.style.display = 'flex';
    modal.classList.add('active');
    const nickInput = document.getElementById('inputAddNickname');
    if (nickInput) setTimeout(() => nickInput.focus(), 150);
}

function closeAddFamilyModal() {
    const modal = document.getElementById('addFamilyModal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

async function submitAddFamily(e) {
    e.preventDefault();
    const nickname = document.getElementById('inputAddNickname').value.trim();
    const allowedServices = collectSelectedServicesFromContainer('addFamilyServiceCheckboxList');

    if (!nickname) {
        alert('관리용 명칭(가족 호칭)을 입력해 주세요.');
        return;
    }

    try {
        const res = await fetch('/api/admin/family/members', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nickname, allowedServices })
        });
        const data = await res.json();

        if (data.success) {
            closeAddFamilyModal();
            const inviteUrl = data.member?.inviteUrl;
            if (inviteUrl) {
                copyFamilyInviteUrl(inviteUrl, nickname);
            } else {
                showToast(data.message || '가족 초대 링크가 생성되었습니다.');
            }
            await loadFamilyMembers();
        } else {
            alert(data.message || '초대 링크 생성에 실패했습니다.');
        }
    } catch (err) {
        alert('초대 링크 생성 중 서버 오류가 발생했습니다.');
    }
}

/**
 * 4. 가족 정보 수정 모달
 */
function openEditFamilyModal(username) {
    const member = cachedFamilyMembers.find(m => m.username === username);
    if (!member) return;

    document.getElementById('editFamilyTargetUsername').value = member.username;
    const memoInput = document.getElementById('inputEditAdminMemo');
    if (memoInput) memoInput.value = member.adminMemo || member.nickname;
    document.getElementById('inputEditNickname').value = member.nickname || '';
    document.getElementById('inputEditEmail').value = member.email || '';
    document.getElementById('inputEditBirthdate').value = member.birthdate || '';

    const services = member.allowedServices || ['album', 'news'];
    renderModuleCheckboxes('editFamilyServiceCheckboxList', services, 'chkEdit');

    const modal = document.getElementById('editFamilyModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
}

function closeEditFamilyModal() {
    const modal = document.getElementById('editFamilyModal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

async function submitEditFamily(e) {
    e.preventDefault();
    const username = document.getElementById('editFamilyTargetUsername').value;
    const adminMemo = (document.getElementById('inputEditAdminMemo')?.value || '').trim();
    const nickname = (document.getElementById('inputEditNickname')?.value || '').trim() || adminMemo;
    const email = document.getElementById('inputEditEmail').value.trim();
    const birthdate = document.getElementById('inputEditBirthdate').value.trim();
    const allowedServices = collectSelectedServicesFromContainer('editFamilyServiceCheckboxList');

    try {
        const res = await fetch(`/api/admin/family/members/${username}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ adminMemo, nickname, email, birthdate, allowedServices })
        });
        const data = await res.json();
        if (data.success) {
            closeEditFamilyModal();
            showToast('가족 정보가 성공적으로 수정되었습니다.');
            await loadFamilyMembers();
        } else {
            alert(data.message || '수정에 실패했습니다.');
        }
    } catch (err) {
        alert('가족 정보 수정 중 오류가 발생했습니다.');
    }
}

/**
 * 5. 임시 PIN 재설정 모달
 */
function openResetPinModal(username, nickname) {
    document.getElementById('resetPinTargetUsername').value = username;
    document.getElementById('resetPinTargetNameDisplay').textContent = nickname;
    document.getElementById('inputResetNewPin').value = '123456';

    const modal = document.getElementById('resetPinModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
}

function closeResetPinModal() {
    const modal = document.getElementById('resetPinModal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

async function submitResetPin(e) {
    e.preventDefault();
    const username = document.getElementById('resetPinTargetUsername').value;
    const newPin = document.getElementById('inputResetNewPin').value.trim();

    if (!/^\d{6}$/.test(newPin)) {
        alert('새 임시 PIN은 숫자 6자리로 입력해 주세요.');
        return;
    }

    try {
        const res = await fetch(`/api/admin/family/members/${username}/reset-pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newPin })
        });
        const data = await res.json();
        if (data.success) {
            closeResetPinModal();
            showToast(data.message || 'PIN이 재설정되었습니다.');
            await loadFamilyMembers();
        } else {
            alert(data.message || 'PIN 재설정에 실패했습니다.');
        }
    } catch (err) {
        alert('PIN 재설정 중 오류가 발생했습니다.');
    }
}

/**
 * 6. 오류 잠금 해제
 */
async function unlockFamilyMember(username) {
    if (!confirm(`[${username}] 계정의 로그인 제한(잠금)을 즉시 해제할까요?`)) return;

    try {
        const res = await fetch(`/api/admin/family/members/${username}/unlock`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showToast('잠금이 해제되었습니다.');
            await loadFamilyMembers();
        } else {
            alert(data.message || '잠금 해제 실패');
        }
    } catch (err) {
        alert('잠금 해제 처리 중 오류가 발생했습니다.');
    }
}

/**
 * 6-1. 모든 기기 세션 강제 해제
 */
async function revokeFamilySessions(username, nickname) {
    if (!confirm(`'${nickname}' (${username}) 계정의 모든 기기 로그인 세션을 즉시 해제할까요?\n해당 계정은 모든 서비스에서 다시 로그인해야 합니다.`)) return;

    try {
        const res = await fetch(`/api/admin/family/members/${encodeURIComponent(username)}/revoke-sessions`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showToast(data.message || '모든 기기 세션이 해제되었습니다.');
        } else {
            alert(data.message || '세션 해제 실패');
        }
    } catch (err) {
        alert('세션 해제 처리 중 오류가 발생했습니다.');
    }
}

/**
 * 7. 가족 구성원 삭제
 */
async function deleteFamilyMember(username, nickname) {
    if (!confirm(`정말로 가족 '${nickname}' (${username}) 계정을 삭제하시겠습니까?\n삭제 후에는 해당 계정으로 로그인할 수 없습니다.`)) return;

    try {
        const res = await fetch(`/api/admin/family/members/${username}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showToast('가족 계정이 삭제되었습니다.');
            await loadFamilyMembers();
        } else {
            alert(data.message || '삭제에 실패했습니다.');
        }
    } catch (err) {
        alert('삭제 처리 중 오류가 발생했습니다.');
    }
}

window.openAddFamilyModal = openAddFamilyModal;
window.closeAddFamilyModal = closeAddFamilyModal;
window.submitAddFamily = submitAddFamily;
window.openEditFamilyModal = openEditFamilyModal;
window.closeEditFamilyModal = closeEditFamilyModal;
window.submitEditFamily = submitEditFamily;
window.openResetPinModal = openResetPinModal;
window.closeResetPinModal = closeResetPinModal;
window.submitResetPin = submitResetPin;
window.unlockFamilyMember = unlockFamilyMember;
window.revokeFamilySessions = revokeFamilySessions;
window.deleteFamilyMember = deleteFamilyMember;
