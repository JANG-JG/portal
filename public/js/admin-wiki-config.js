/**
 * ==============================================================================
 * 관리자 페이지 가족 위키 설정 & 문서 보관함 모듈 (admin-wiki-config.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 일상 친화적인 한국어 인터페이스 준수
 * [규칙 3] 파일당 500줄 이하 모듈화 준수
 * ==============================================================================
 */

let cachedWikiPages = [];
let removeQrPending = false;

// ------------------------------------------------------------------------------
// 4. 위키 설정 (Wi-Fi / 비상 의료 정보) (subpane-wiki-config)
// ------------------------------------------------------------------------------
async function loadWikiAdminConfigs() {
    removeQrPending = false;
    try {
        const [wifiRes, medRes] = await Promise.all([
            fetch('/api/wiki/wifi').then(r => r.json()).catch(() => ({})),
            fetch('/api/wiki/medical').then(r => r.json()).catch(() => ({}))
        ]);

        if (wifiRes && wifiRes.success) {
            if (document.getElementById('cfgWifiSsid5g')) document.getElementById('cfgWifiSsid5g').value = wifiRes.wifi_ssid_5g || '';
            if (document.getElementById('cfgWifiSsid2g')) document.getElementById('cfgWifiSsid2g').value = wifiRes.wifi_ssid_2g || '';
            if (document.getElementById('cfgWifiPw')) document.getElementById('cfgWifiPw').value = wifiRes.wifi_pw || '';

            const preview = document.getElementById('cfgWifiQrPreview');
            if (preview) {
                if (wifiRes.wifi_qr_img) {
                    preview.innerHTML = `<img src="${wifiRes.wifi_qr_img}" style="width:100%; height:100%; object-fit:contain;" alt="QR">`;
                } else {
                    preview.innerHTML = '<span style="font-size:0.75rem; color:#94a3b8; text-align:center;">미등록</span>';
                }
            }
        }

        if (medRes && medRes.success && medRes.data) {
            const d = medRes.data;
            if (document.getElementById('cfgMedPediatricName')) document.getElementById('cfgMedPediatricName').value = d.pediatric?.name || '';
            if (document.getElementById('cfgMedPediatricPhone')) document.getElementById('cfgMedPediatricPhone').value = d.pediatric?.phone || '';
            if (document.getElementById('cfgMedPediatricDesc')) document.getElementById('cfgMedPediatricDesc').value = d.pediatric?.desc || '';
            if (document.getElementById('cfgMedEmergencyName')) document.getElementById('cfgMedEmergencyName').value = d.emergency?.name || '';
            if (document.getElementById('cfgMedEmergencyPhone')) document.getElementById('cfgMedEmergencyPhone').value = d.emergency?.phone || '';
            if (document.getElementById('cfgMedEmergencyDesc')) document.getElementById('cfgMedEmergencyDesc').value = d.emergency?.desc || '';
            if (document.getElementById('cfgMedCabinetLoc')) document.getElementById('cfgMedCabinetLoc').value = d.cabinet_loc || '';
        }
    } catch (err) {
        console.error('[위키 설정 로드 실패]', err);
    }
}

function removeWifiQrImage() {
    removeQrPending = true;
    const preview = document.getElementById('cfgWifiQrPreview');
    if (preview) preview.innerHTML = '<span style="font-size:0.75rem; color:#dc2626;">삭제 대기</span>';
    showToast('저장 시 QR 이미지가 삭제됩니다.');
}

async function submitSaveWikiWifi(e) {
    e.preventDefault();
    const ssid5g = document.getElementById('cfgWifiSsid5g')?.value.trim();
    const ssid2g = document.getElementById('cfgWifiSsid2g')?.value.trim();
    const pw = document.getElementById('cfgWifiPw')?.value.trim();
    const fileInput = document.getElementById('cfgWifiQrFile');

    const formData = new FormData();
    formData.append('wifi_ssid_5g', ssid5g);
    formData.append('wifi_ssid_2g', ssid2g);
    formData.append('wifi_pw', pw);
    if (removeQrPending) formData.append('remove_qr_img', '1');
    if (fileInput && fileInput.files && fileInput.files[0]) {
        formData.append('qr_image', fileInput.files[0]);
    }

    try {
        const res = await fetch('/api/wiki/wifi/update', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) {
            showToast('✅ Wi-Fi 설정이 성공적으로 저장되었습니다!');
            removeQrPending = false;
            if (fileInput) fileInput.value = '';
            await loadWikiAdminConfigs();
        } else {
            alert(data.message || '저장 실패');
        }
    } catch (err) {
        alert('저장 중 서버 오류가 발생했습니다.');
    }
}

async function submitSaveWikiMedical(e) {
    e.preventDefault();
    const payload = {
        medical_pediatric_name: document.getElementById('cfgMedPediatricName')?.value.trim() || '',
        medical_pediatric_phone: document.getElementById('cfgMedPediatricPhone')?.value.trim() || '',
        medical_pediatric_desc: document.getElementById('cfgMedPediatricDesc')?.value.trim() || '',
        medical_emergency_name: document.getElementById('cfgMedEmergencyName')?.value.trim() || '',
        medical_emergency_phone: document.getElementById('cfgMedEmergencyPhone')?.value.trim() || '',
        medical_emergency_desc: document.getElementById('cfgMedEmergencyDesc')?.value.trim() || '',
        medical_cabinet_loc: document.getElementById('cfgMedCabinetLoc')?.value.trim() || ''
    };

    try {
        const res = await fetch('/api/wiki/medical/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.success) {
            showToast('✅ 비상 의료 정보가 안전하게 저장되었습니다!');
            await loadWikiAdminConfigs();
        } else {
            alert(data.message || '저장 실패');
        }
    } catch (err) {
        alert('저장 중 서버 오류가 발생했습니다.');
    }
}

// ------------------------------------------------------------------------------
// 5. 위키 문서 보관함 & 관리 (subpane-wiki-pages)
// ------------------------------------------------------------------------------
async function loadWikiAdminPages() {
    const tableBody = document.getElementById('wikiPagesTableBody');
    if (!tableBody) return;

    try {
        const res = await fetch('/api/wiki/pages/list');
        const data = await res.json();
        if (data.success && Array.isArray(data.items)) {
            cachedWikiPages = data.items;
            renderWikiPagesTable();
        } else {
            tableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#ef4444;">${data.message || '위키 문서를 불러오지 못했습니다.'}</td></tr>`;
        }
    } catch (err) {
        console.error('[위키 문서 로드 실패]', err);
        tableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#ef4444;">서버와 통신할 수 없습니다.</td></tr>`;
    }
}

function renderWikiPagesTable() {
    const tableBody = document.getElementById('wikiPagesTableBody');
    if (!tableBody) return;

    if (cachedWikiPages.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="5" style="text-align:center; padding:2rem; color:#64748b;">
                    등록된 위키 문서가 없습니다. 우측 상단의 <strong>[✍️ 새 문서 작성 ↗]</strong>을 눌러 문서를 작성해 보세요!
                </td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = cachedWikiPages.map(page => `
        <tr>
            <td>
                <span style="font-size:0.75rem; font-weight:700; padding:2px 8px; border-radius:9999px; background:#f1f5f9; color:#475569;">
                    ${escapeHtml(page.category || '생활')}
                </span>
            </td>
            <td>
                <div style="font-weight:700; color:#1e293b; font-size:0.92rem;">
                    ${escapeHtml(page.title)}
                </div>
            </td>
            <td style="font-size:0.8rem; font-family:monospace; color:#2563eb;">
                /wiki/${escapeHtml(page.slug)}
            </td>
            <td style="font-size:0.8rem; color:#64748b;">
                ${escapeHtml(page.updated_at || '-')}
            </td>
            <td style="text-align:center;">
                <div style="display:flex; gap:4px; justify-content:center;">
                    <a href="/wiki/${encodeURIComponent(page.slug)}" target="_blank" rel="noopener" class="btn-admin btn-admin-outline btn-admin-sm" style="padding:2px 8px; font-size:0.75rem; text-decoration:none;">
                        열기 ↗
                    </a>
                    <button type="button" class="btn-admin btn-admin-danger btn-admin-sm" style="padding:2px 8px; font-size:0.75rem;" onclick="deleteWikiPage('${escapeHtml(page.slug)}', '${escapeHtml(page.title)}')">
                        삭제
                    </button>
                </div>
            </td>
        </tr>
    `).join('');
}

async function deleteWikiPage(slug, title) {
    if (!confirm(`[${title}] 위키 문서를 정말로 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`)) return;
    try {
        const res = await fetch(`/wiki/delete/${encodeURIComponent(slug)}`, { method: 'POST' });
        showToast('🗑️ 위키 문서가 삭제되었습니다.');
        await loadWikiAdminPages();
    } catch (e) {
        alert('삭제 중 서버 오류가 발생했습니다.');
    }
}

window.loadWikiAdminConfigs = loadWikiAdminConfigs;
window.removeWifiQrImage = removeWifiQrImage;
window.submitSaveWikiWifi = submitSaveWikiWifi;
window.submitSaveWikiMedical = submitSaveWikiMedical;
window.loadWikiAdminPages = loadWikiAdminPages;
window.deleteWikiPage = deleteWikiPage;
