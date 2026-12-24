// ==============================================================================
// 💾 JG 관리자 통합 백업 센터 제어 엔진 (admin-backup.js)
// ==============================================================================

/**
 * 2-1. 정기 백업 상태 및 아카이브 목록 조회
 */
async function loadBackupAdminStatus() {
    const esc = (str) => {
        if (typeof escapeHtml === 'function') return escapeHtml(str);
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    };
    try {
        const res = await fetch('/api/admin/backup/status');
        const data = await res.json();

        if (data && data.success) {
            const s = data.status || {};
            const sec = data.secondary_server || {};

            const elLastDate = document.getElementById('backupStatLastDate');
            const elArchiveSize = document.getElementById('backupStatArchiveSize');
            const elSecStatus = document.getElementById('backupStatSecondaryStatus');
            const elIntegrity = document.getElementById('backupStatIntegrity');

            if (elLastDate) {
                if (s.last_backup_date && s.last_backup_date !== '기록 없음' && !s.last_backup_date.includes('대기')) {
                    const cleanDate = s.last_backup_date.replace('T', ' ');
                    const parts = cleanDate.split(' ');
                    if (parts.length === 2) {
                        elLastDate.innerHTML = `<span style="font-size:0.86rem; display:block; font-weight:700; line-height:1.2;">${parts[0]}</span><span style="font-size:0.75rem; color:#64748b; font-weight:600; display:block; margin-top:2px;">${parts[1]}</span>`;
                    } else {
                        elLastDate.textContent = cleanDate;
                    }
                } else {
                    elLastDate.textContent = '기록 없음';
                }
            }
            if (elArchiveSize) {
                elArchiveSize.textContent = s.archive_size || '-';
            }
            if (elSecStatus) {
                if (sec.online) {
                    elSecStatus.innerHTML = '<span class="admin-badge admin-badge-success" title="HP 15-g008au (500GB HDD 백업 스토리지)">정상 연결 (HP)</span>';
                } else {
                    elSecStatus.innerHTML = '<span class="admin-badge admin-badge-warning">연결 대기</span>';
                }
            }
            if (elIntegrity) {
                const dbCount = Array.isArray(s.included_dbs) && s.included_dbs.length > 0
                    ? s.included_dbs.length
                    : (typeof s.included_db_count === 'number' && s.included_db_count > 0 ? s.included_db_count : null);
                const dbLabel = dbCount ? `${dbCount}대 DB` : 'DB';
                if (s.integrity_verified === true) {
                    elIntegrity.innerHTML = `<span class="admin-badge admin-badge-success">✅ ${dbLabel} 정상</span>`;
                } else if (s.integrity_verified === false) {
                    elIntegrity.innerHTML = '<span class="admin-badge admin-badge-danger">⚠️ 무결성 주의</span>';
                } else {
                    elIntegrity.innerHTML = '<span class="admin-badge admin-badge-warning">확인 기록 없음</span>';
                }
            }

            const elSsd = document.getElementById('backupStatExternalSsd');
            if (elSsd) {
                const ext = sec.external_ssd || s.external_ssd;
                if (sec.online && ext && ext.mounted === true) {
                    elSsd.innerHTML = `<span class="admin-badge admin-badge-success" title="${esc(ext.mountPath || '/media/external_ssd')} (${esc(ext.used || '--')}/${esc(ext.total || '--')})">정상 보관 (SSD)</span>`;
                } else if (sec.online && ext && ext.mounted === false) {
                    elSsd.innerHTML = '<span class="admin-badge admin-badge-warning" title="외장 SSD 마운트 상태 확인 필요">마운트 해제</span>';
                } else if (sec.online) {
                    elSsd.innerHTML = '<span class="admin-badge admin-badge-warning" title="외장 SSD 상태 정보 미수신">상태 확인 불가</span>';
                } else {
                    elSsd.innerHTML = '<span class="admin-badge admin-badge-warning" title="보조 서버 오프라인">오프라인</span>';
                }
            }

            // 아카이브 목록 테이블 렌더링
            const tbody = document.getElementById('backupArchivesTableBody');
            if (tbody) {
                if (Array.isArray(data.archives) && data.archives.length > 0) {
                    tbody.innerHTML = data.archives.map(a => {
                        const dateStr = a.created_at ? (typeof formatAdminKst === 'function' ? formatAdminKst(a.created_at) : new Date(a.created_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })) : '-';
                        return `
                            <tr>
                                <td class="font-mono" style="font-weight:600; color:#1e293b;">${esc(a.filename)}</td>
                                <td class="font-mono text-muted">${a.size_mb}</td>
                                <td class="text-muted" style="font-size:0.82rem;">${dateStr}</td>
                                <td style="text-align:right;">
                                    <div class="backup-row-actions">
                                        ${a.filename.toLowerCase().endsWith('.age')
                                            ? '<span class="admin-badge admin-badge-warning" title="암호화 백업은 HP17에서 복호화 후 검증합니다.">암호화됨</span>'
                                            : `<button type="button" class="btn-admin btn-admin-outline btn-admin-xs" data-backup-verify="${esc(a.filename)}">🔍 검증</button>`}
                                        <a href="/api/admin/backup/download/${encodeURIComponent(a.filename)}" class="btn-admin btn-admin-outline btn-admin-xs" style="text-decoration:none;" download>
                                            ⬇️ 다운로드
                                        </a>
                                    </div>
                                </td>
                            </tr>
                        `;
                    }).join('');
                } else {
                    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:2rem 0; color:#94a3b8;">저장된 백업 파일이 없습니다.</td></tr>';
                }
            }

            // 실행 중 상태일 때 버튼 피드백
            const btnRun = document.getElementById('btnTriggerManualBackup');
            if (btnRun) {
                if (data.is_running) {
                    btnRun.disabled = true;
                    btnRun.textContent = '⏳ 백업 작업 실행 중...';
                } else {
                    btnRun.disabled = false;
                    btnRun.textContent = '⚡ 지금 전체 백업 실행';
                }
            }
        }
    } catch (e) {
        console.error('백업 상태 조회 실패:', e);
    }
}
window.loadBackupAdminStatus = loadBackupAdminStatus;

/**
 * 2-2. 지금 전체 백업 즉시 실행 (수동 트리거)
 */
async function triggerManualBackup() {
    if (!confirm('지금 즉시 전체 데이터베이스 및 시스템 로그 백업을 실행하시겠습니까?\n작업은 백그라운드에서 안전하게 진행됩니다.')) {
        return;
    }

    const btn = document.getElementById('btnTriggerManualBackup');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ 백업 시작 요청 중...';
    }

    try {
        const res = await fetch('/api/admin/backup/run', { method: 'POST' });
        const data = await res.json();
        if (data && data.success) {
            showToast('🚀 백업 작업이 시작되었습니다. 잠시 후 완료됩니다.');
            setTimeout(() => {
                loadBackupAdminStatus();
                loadBackupAdminLogs();
            }, 3000);
        } else {
            showToast(data.message || '백업 실행 요청 실패', true);
            if (btn) {
                btn.disabled = false;
                btn.textContent = '⚡ 지금 전체 백업 실행';
            }
        }
    } catch (e) {
        showToast('백업 요청 중 오류가 발생했습니다.', true);
        if (btn) {
            btn.disabled = false;
            btn.textContent = '⚡ 지금 전체 백업 실행';
        }
    }
}
window.triggerManualBackup = triggerManualBackup;

/**
 * 2-3. 실시간 백업 로그 콘솔 텍스트 로드
 */
async function loadBackupAdminLogs() {
    const pre = document.getElementById('adminBackupLogConsole');
    if (!pre) return;

    try {
        const res = await fetch('/api/admin/backup/logs');
        const data = await res.json();
        if (data && data.success) {
            pre.textContent = data.logs || '기록된 로그가 없습니다.';
            pre.scrollTop = pre.scrollHeight;
        } else {
            pre.textContent = '로그를 불러오지 못했습니다.';
        }
    } catch (e) {
        pre.textContent = '로그 로드 중 네트워크 오류가 발생했습니다.';
    }
}
window.loadBackupAdminLogs = loadBackupAdminLogs;
