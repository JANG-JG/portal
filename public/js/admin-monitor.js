/**
 * JG Portal 통합 관리자 센터 - 서버 관제 & PM2 모니터링 모듈
 * admin-monitor.js
 */

// 1. 전체 개요 및 PM2 프로세스 로드 (실시간 모니터링)
async function loadOverviewData() {
    try {
        const res = await fetch('/api/admin/overview');
        const data = await res.json();
        if (!data.success) throw new Error(data.message);
        // 1) 상단 통계 갱신
        const onlineCount = data.processes.filter(p => p.status === 'online').length;
        const activeProcEl = document.getElementById('activeProcessCount');
        const sysUptimeEl = document.getElementById('systemUptime');
        if (activeProcEl) activeProcEl.textContent = `${onlineCount} / ${data.processes.length}`;
        if (sysUptimeEl) sysUptimeEl.textContent = data.system.uptimeStr;
        // 2) 주 서버 리소스 수치 계산
        const cpuPct = data.system.cpu ? data.system.cpu.percentNum : 0;
        const memPct = data.system.memory ? data.system.memory.percentNum : 0;
        const memUsed = data.system.memory ? data.system.memory.used : '-';
        const memTotal = data.system.memory ? data.system.memory.total : '-';
        const diskPct = data.system.disk ? data.system.disk.percentNum : 0;
        const diskUsed = data.system.disk ? data.system.disk.used : '-';
        const diskTotal = data.system.disk ? data.system.disk.total : '-';

        // CPU 온도 (주 서버 요약 카드 & 배너)
        const tempEl = document.getElementById('gaugeCpuTemp');
        const primaryPaneTempEl = document.getElementById('primaryPaneCpuTemp');
        if (data.system.cpu) {
            const tVal = data.system.cpu.temp || '측정 불가';
            const tStatus = data.system.cpu.tempStatus || 'normal';
            if (tempEl) {
                tempEl.textContent = '🌡️ ' + tVal;
                tempEl.className = 'temp-badge temp-badge-' + tStatus;
            }
            if (primaryPaneTempEl) {
                primaryPaneTempEl.textContent = '🌡️ ' + tVal;
                primaryPaneTempEl.className = 'temp-badge temp-badge-' + tStatus;
            }
        }

        // 3) 보조 서버 리소스 수치 계산
        const sec = (data.dualServers && data.dualServers.secondary) || {};
        const isSecOnline = !!sec.online;
        const secCpuPct = sec.cpu ? (sec.cpu.percentNum !== undefined ? sec.cpu.percentNum : (parseFloat(sec.cpu.percent) || 0)) : 0;
        const secMemPct = sec.memory ? (sec.memory.percentNum !== undefined ? sec.memory.percentNum : (parseFloat(sec.memory.percent) || 0)) : 0;
        const secMemUsed = sec.memory && sec.memory.used ? sec.memory.used : '--';
        const secMemTotal = sec.memory && sec.memory.total ? sec.memory.total : '--';
        const secDiskPct = sec.disk ? (sec.disk.percentNum !== undefined ? sec.disk.percentNum : (parseFloat(sec.disk.percent) || 0)) : 0;
        const secDiskUsed = sec.disk && sec.disk.used ? sec.disk.used : '--';
        const secDiskTotal = sec.disk && sec.disk.total ? sec.disk.total : '--';

        // 4) 📈 uPlot 듀얼 서버 4개 시리즈 실시간 시계열 차트 데이터 푸시
        updateUPlotData(cpuPct, memPct, secCpuPct, secMemPct, isSecOnline);

        // 5) 💾 신규 듀얼 메모리 & 저장공간 자원 현황 카드 갱신
        // 메모리 카드
        const dualMemPVal = document.getElementById('dualMemPrimaryVal');
        const dualMemPBar = document.getElementById('dualMemPrimaryBar');
        const dualMemSVal = document.getElementById('dualMemSecVal');
        const dualMemSBar = document.getElementById('dualMemSecBar');
        if (dualMemPVal) dualMemPVal.textContent = `${memUsed} / ${memTotal} (${memPct}%)`;
        if (dualMemPBar) dualMemPBar.style.width = Math.min(100, Math.max(0, memPct)) + '%';
        if (dualMemSVal) {
            const hasSecMem = isSecOnline && secMemUsed !== '--' && secMemTotal !== '--';
            dualMemSVal.textContent = hasSecMem ? `${secMemUsed} / ${secMemTotal} (${secMemPct}%)` : (isSecOnline ? '조회 불가' : '오프라인 (조회 불가)');
            dualMemSVal.style.color = hasSecMem ? '#0f172a' : '#64748b';
        }
        if (dualMemSBar) dualMemSBar.style.width = isSecOnline ? Math.min(100, Math.max(0, secMemPct)) + '%' : '0%';

        // 저장공간 카드
        const dualDiskPVal = document.getElementById('dualDiskPrimaryVal');
        const dualDiskPBar = document.getElementById('dualDiskPrimaryBar');
        const dualDiskSVal = document.getElementById('dualDiskSecVal');
        const dualDiskSBar = document.getElementById('dualDiskSecBar');
        if (dualDiskPVal) dualDiskPVal.textContent = `${diskUsed} / ${diskTotal} (${diskPct}%)`;
        if (dualDiskPBar) dualDiskPBar.style.width = Math.min(100, Math.max(0, diskPct)) + '%';
        if (dualDiskSVal) {
            const hasSecDisk = isSecOnline && secDiskUsed !== '--' && secDiskTotal !== '--';
            dualDiskSVal.textContent = hasSecDisk ? `${secDiskUsed} / ${secDiskTotal} (${secDiskPct}%)` : (isSecOnline ? '조회 불가' : '오프라인 (조회 불가)');
            dualDiskSVal.style.color = hasSecDisk ? '#0f172a' : '#64748b';
        }
        if (dualDiskSBar) dualDiskSBar.style.width = isSecOnline ? Math.min(100, Math.max(0, secDiskPct)) + '%' : '0%';

        // 카드 3: ⚡ 가동 상태 & 데몬 요약 듀얼 반영
        const secProcList = sec.processes || [];
        const secOnlineProcs = secProcList.filter(p => p.status === 'online').length;
        const secUpEl = document.getElementById('secServerUptimeSummary');
        const secProcEl = document.getElementById('secActiveProcessCountSummary');
        const secBadge = document.getElementById('secondaryServerBadge');
        const overallBadge = document.getElementById('dualDaemonOverallBadge');
        const secTempEl = document.getElementById('gaugeSecCpuTemp');
        const secPaneTempEl = document.getElementById('secPaneCpuTemp');

        const primaryBoxBadge = document.getElementById('primaryBoxStatusBadge');
        const primaryServerBadge = document.getElementById('primaryServerBadge');
        const totalProcs = Array.isArray(data.processes) ? data.processes.length : 0;
        const onlineProcs = onlineCount;
        if (primaryBoxBadge) {
            const allPOnline = totalProcs > 0 && onlineProcs === totalProcs;
            primaryBoxBadge.className = allPOnline ? 'badge-online' : 'badge-stopped';
            primaryBoxBadge.textContent = allPOnline ? '운영 중' : `점검 필요 (${onlineProcs}/${totalProcs})`;
        }
        if (primaryServerBadge) {
            const allPOnline = totalProcs > 0 && onlineProcs === totalProcs;
            primaryServerBadge.className = allPOnline ? 'badge-online' : 'badge-stopped';
            primaryServerBadge.textContent = allPOnline ? '🟢 메인 운영' : `🟡 일부 중지 (${onlineProcs}/${totalProcs})`;
        }

        if (secUpEl) {
            secUpEl.textContent = sec.uptimeStr || (isSecOnline ? '조회 불가' : '오프라인');
        }
        if (secProcEl) {
            secProcEl.textContent = secProcList.length > 0
                ? (isSecOnline ? `${secOnlineProcs} / ${secProcList.length}` : `0 / ${secProcList.length}`)
                : '- / -';
        }
        if (secBadge) {
            secBadge.className = isSecOnline ? 'badge-online' : 'badge-stopped';
            secBadge.textContent = isSecOnline ? `🟢 ${sec.latency || '연결됨'}` : '🔴 대기 중';
        }

        // 보조 서버 CPU 온도 반영
        if (secTempEl || secPaneTempEl) {
            const rawTVal = sec.cpu && sec.cpu.temp ? sec.cpu.temp : (isSecOnline ? '측정 대기' : '대기 중');
            const formattedTVal = rawTVal.includes('°C') ? `🌡️ ${rawTVal}` : `🌡️ ${rawTVal}°C`;
            const tStatus = (sec.cpu && sec.cpu.tempStatus) || 'normal';
            if (secTempEl) {
                secTempEl.textContent = formattedTVal;
                secTempEl.className = 'temp-badge temp-badge-' + (isSecOnline ? tStatus : 'normal');
            }
            if (secPaneTempEl) {
                secPaneTempEl.textContent = formattedTVal;
                secPaneTempEl.className = 'temp-badge temp-badge-' + (isSecOnline ? tStatus : 'normal');
            }
        }
        if (overallBadge) {
            if (onlineCount === data.processes.length && isSecOnline) {
                overallBadge.className = 'badge-online';
                overallBadge.textContent = '🟢 듀얼 정상';
            } else if (onlineCount === data.processes.length) {
                overallBadge.className = 'badge-online';
                overallBadge.textContent = '🟢 주 정상 (보조 대기)';
            } else {
                overallBadge.className = 'badge-stopped';
                overallBadge.textContent = `⚠️ 프로세스 점검 (${onlineCount}/${data.processes.length})`;
            }
        }
        // 6) 동적 DB 스토리지 및 자동 감지 현황 실시간 렌더링
        renderOverviewDbList(data.dbList || []);
        // 4) 프로세스 카드 목록 렌더링 (시작 / 중지 / 재기동 3버튼 제어 및 실시간 상태 동기화)
        const container = document.getElementById('processListContainer');
        if (container) {
            const existingCards = container.querySelectorAll('.process-item-card');
            if (existingCards.length === data.processes.length) {
                data.processes.forEach(p => {
                    const memEl = document.getElementById(`proc-mem-${p.name}`);
                    const cpuEl = document.getElementById(`proc-cpu-${p.name}`);
                    const restartsEl = document.getElementById(`proc-restarts-${p.name}`);
                    const badgeEl = document.getElementById(`proc-badge-${p.name}`);
                    const btnStart = document.getElementById(`btn-start-${p.name}`);
                    const btnStop = document.getElementById(`btn-stop-${p.name}`);
                    const btnRestart = document.getElementById(`btn-restart-${p.name}`);

                    if (memEl) memEl.textContent = p.memory;
                    if (cpuEl) cpuEl.textContent = p.cpu;
                    if (restartsEl) restartsEl.textContent = `${p.restarts}회`;
                    if (badgeEl) {
                        const isOnline = p.status === 'online';
                        badgeEl.className = isOnline ? 'badge-online' : 'badge-stopped';
                        badgeEl.textContent = isOnline ? '온라인' : p.status;
                        if (btnStart) btnStart.disabled = isOnline;
                        if (btnStop) btnStop.disabled = !isOnline;
                        if (btnRestart) btnRestart.disabled = !isOnline;
                    }
                });
            } else {
                container.innerHTML = data.processes.map(p => {
                    const isOnline = p.status === 'online';
                    const badgeClass = isOnline ? 'badge-online' : 'badge-stopped';
                    const badgeText = isOnline ? '온라인' : p.status;

                    return `
                        <div class="process-item-card" id="proc-card-${p.name}">
                            <div class="process-info">
                                <h4>
                                    ${p.displayName || p.name}
                                    <span id="proc-badge-${p.name}" class="${badgeClass}">${badgeText}</span>
                                </h4>
                                <div class="process-meta">
                                    <span>PID: ${p.pid || '-'}</span>
                                    <span>메모리: <strong id="proc-mem-${p.name}">${p.memory}</strong></span>
                                    <span>CPU: <strong id="proc-cpu-${p.name}">${p.cpu}</strong></span>
                                    <span>재기동: <span id="proc-restarts-${p.name}">${p.restarts}회</span></span>
                                    <span>포트: ${p.port || '-'}</span>
                                </div>
                            </div>
                            <div class="process-actions">
                                <button class="btn-admin-xs btn-action-start" id="btn-start-${p.name}" ${isOnline ? 'disabled' : ''} onclick="executePm2Action('start', '${p.name}')" title="프로세스 시작">
                                    ▶️ 시작
                                </button>
                                <button class="btn-admin-xs btn-action-stop" id="btn-stop-${p.name}" ${!isOnline ? 'disabled' : ''} onclick="executePm2Action('stop', '${p.name}')" title="프로세스 중지">
                                    ⏹️ 중지
                                </button>
                                <button class="btn-admin-xs btn-action-restart" id="btn-restart-${p.name}" ${!isOnline ? 'disabled' : ''} onclick="executePm2Action('restart', '${p.name}')" title="프로세스 재기동">
                                    🔄 재기동
                                </button>
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }

        // 5) 듀얼 서버 인프라 상태 (주 서버 & 보조 서버) 갱신
        if (data.dualServers) {
            const p = data.dualServers.primary;
            if (p) {
                const upEl = document.getElementById('primaryServerUptime');
                const cpuEl = document.getElementById('primaryServerCpu');
                const memEl = document.getElementById('primaryServerMem');
                if (upEl) upEl.textContent = p.uptime || '-';
                if (cpuEl) cpuEl.textContent = p.cpu || '-%';
                if (memEl) memEl.textContent = p.mem || '-%';
            }
            if (data.dualServers.secondary) {
                updateSecondaryServerUI(data.dualServers.secondary);
            }
        }

        // 6) RAM(메모리) 상위 점유 프로세스 (TOP 10) 테이블 갱신
        const topMemBody = document.getElementById('topMemProcessTableBody');
        if (topMemBody && data.topMemoryProcesses) {
            if (data.topMemoryProcesses.length === 0) {
                topMemBody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:1.5rem; color:#64748b;">수집된 프로세스 정보가 없습니다.</td></tr>';
            } else {
                topMemBody.innerHTML = data.topMemoryProcesses.map((proc, idx) => `
                    <tr style="border-bottom:1px solid #e2e8f0;">
                        <td style="padding:0.55rem 0.75rem; font-weight:700; color:#64748b;">${idx + 1}</td>
                        <td style="padding:0.55rem 0.75rem; font-family:monospace; color:#334155;">${proc.pid}</td>
                        <td style="padding:0.55rem 0.75rem;">
                            <div style="font-weight:700; color:#0f172a;">${escapeHtml(proc.name || proc.command)}</div>
                            <div style="font-size:0.72rem; color:#64748b; font-family:monospace;" title="${escapeHtml(proc.fullCommand)}">${escapeHtml(proc.fullCommand)}</div>
                        </td>
                        <td style="padding:0.55rem 0.75rem; text-align:right; font-weight:700; color:#2563eb;">${proc.rss}</td>
                        <td style="padding:0.55rem 0.75rem; text-align:right; font-weight:700; color:#0f172a;">${proc.mem}</td>
                        <td style="padding:0.55rem 0.75rem; text-align:right; font-weight:600; color:#475569;">${proc.cpu}</td>
                    </tr>
                `).join('');
            }
        }
    } catch (err) {
        console.error('관리자 상태 로드 오류:', err);
    }
}

// 4-1. 🗄️ 동적 감지된 모든 SQLite DB 스토리지 현황 렌더링
function renderOverviewDbList(dbList) {
    const container = document.getElementById('overviewDbContainer');
    if (!container || !Array.isArray(dbList) || !dbList.length) return;
    const subTitle = document.getElementById('dbOverviewSubtitle');
    if (subTitle) subTitle.textContent = `총 ${dbList.length}개 SQLite DB 실시간 자동 감지 및 용량`;

    container.innerHTML = dbList.map(db => {
        const isAuto = db.isAutoDiscovered;
        const tagText = db.isRemote ? '🌐 HP보조' : (isAuto ? '✨ 자동감지' : '🟢 정상');
        const tagColor = db.isRemote ? '#7c3aed' : (isAuto ? '#0284c7' : '#16a34a');
        const tagBg = db.isRemote ? '#f3e8ff' : (isAuto ? '#e0f2fe' : '#dcfce7');
        const dbName = typeof escapeHtml === 'function' ? escapeHtml(db.name) : db.name;
        return `<div class="db-overview-card" onclick="if(window.DbManager){DbManager.switchDb('${db.key}');} if(typeof switchAdminTab==='function') switchAdminTab('tab-database');" style="cursor:pointer; background:#f8fafc; border:1px solid #e2e8f0; border-radius:0.5rem; padding:0.65rem 0.8rem; display:flex; flex-direction:column; justify-content:space-between;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.4rem; margin-bottom:0.35rem;">
                <strong style="font-size:0.82rem; color:#1e293b; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${dbName}">${dbName}</strong>
                <span style="font-size:0.68rem; font-weight:700; color:${tagColor}; background:${tagBg}; padding:1px 5px; border-radius:4px; white-space:nowrap;">${tagText}</span>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.75rem; color:#64748b;">
                <span>용량: <strong style="color:#0f172a;">${db.size}</strong></span>
                <span style="font-size:0.72rem; color:#3b82f6;">관리 ↗</span>
            </div>
        </div>`;
    }).join('');
}

// 5. 10초 주기 실시간 자동 갱신 폴링
let overviewPollTimer = null;
function startOverviewPolling() {
    if (overviewPollTimer) clearInterval(overviewPollTimer);
    overviewPollTimer = setInterval(() => {
        const overviewPane = document.getElementById('tab-overview');
        if (overviewPane && overviewPane.classList.contains('active')) {
            loadOverviewData();
        }
    }, 10000);
}

// 6. PM2 프로세스 개별 제어 (시작, 중지, 재기동)
async function executePm2Action(action, procName) {
    const actionLabels = {
        'start': '시작',
        'stop': '중지',
        'restart': '재기동'
    };
    const label = actionLabels[action] || action;
    if (!confirm(`[${procName}] 프로세스를 ${label}하시겠습니까?`)) return;

    try {
        showToast(`[${procName}] ${label} 요청 중...`);
        const res = await fetch('/api/admin/pm2/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, processName: procName })
        });
        const data = await res.json();
        if (data.success) {
            showToast(data.message);
            loadOverviewData();
            setTimeout(fetchPm2Logs, 1500);
        } else {
            showToast(data.message, true);
        }
    } catch (err) {
        showToast(`명령 전송 실패: ${err.message}`, true);
    }
}

// 기존 restartPm2Process 호환 래퍼
function restartPm2Process(procName) {
    executePm2Action('restart', procName);
}
// PM2 로그, 텔레그램 테스트, 전체 DB 일괄 다운로드 기능은 admin-monitor-logs.js 로 분리됨

// 전역 window 바인딩
Object.assign(window, {
    loadOverviewData, startOverviewPolling, executePm2Action,
    restartPm2Process
});
