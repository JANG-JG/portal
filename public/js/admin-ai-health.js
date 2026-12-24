/**
 * 🤖 관리자 AI 비서 상태 진단 및 자동 상주 제어 모듈 (admin-ai-health.js)
 */
(function () {
    'use strict';

    /**
     * AI 서버 상태 실시간 진단
     */
    async function checkAdminAiHealth() {
        const statusBadge = document.getElementById('adminAiStatusBadge');
        const latencyEl = document.getElementById('adminAiStatusLatency');
        if (statusBadge) statusBadge.textContent = '🟡 진단 중...';

        const startTime = Date.now();
        loadAdminAiWarmupStatus();
        try {
            const res = await fetch('/api/admin/ai/health', {
                headers: { 'Accept': 'application/json' }
            });
            const latency = Date.now() - startTime;
            const data = await res.json();

            const vramEl = document.getElementById('adminAiVramSummary');
            const loadedSubEl = document.getElementById('adminAiLoadedModelSub');
            const loadedBox = document.getElementById('adminAiLoadedModelsBox');
            const installedBox = document.getElementById('adminAiInstalledModelsBox');

            if (res.ok && data.success && data.health && (data.health.healthy || data.health.online)) {
                const h = data.health;
                if (statusBadge) {
                    statusBadge.textContent = '🟢 정상 가동 중 (온라인)';
                    statusBadge.style.color = '#10b981';
                }
                if (latencyEl) {
                    latencyEl.textContent = `지연 시간: ${h.latencyMs || latency}ms (응답 양호)`;
                }
                const loaded = Array.isArray(h.loadedModels) ? h.loadedModels : [];
                const installed = Array.isArray(h.installedModels) ? h.installedModels : [];
                if (vramEl) {
                    vramEl.textContent = loaded.length > 0
                        ? `적재 ${loaded.length}개 · 메모리 ${(h.totalLoadedMb || 0).toLocaleString()}MB`
                        : '대기 상태 (0MB)';
                }
                if (loadedSubEl) {
                    loadedSubEl.textContent = loaded.length > 0
                        ? `VRAM 점유: ${(h.totalVramMb || 0).toLocaleString()}MB · 상주 모델: ${loaded.map(m => m.name).join(', ')}`
                        : '질문 유입 시 즉시 메모리에 자동 적재됩니다.';
                }
                const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(String(s || '')) : String(s || '').replace(/[&<>"']/g, ''));
                if (loadedBox) {
                    loadedBox.innerHTML = loaded.length > 0
                        ? loaded.map(m => `<div style="display:flex; justify-content:space-between; gap:0.5rem; padding:0.35rem 0; border-bottom:1px dashed #e2e8f0; flex-wrap:wrap;"><strong>${esc(m.name)}</strong><span style="color:#2563eb; font-weight:600;">메모리 ${m.sizeMb.toLocaleString()}MB (VRAM ${m.vramMb.toLocaleString()}MB${m.contextLength ? ` · 컨텍스트 ${m.contextLength.toLocaleString()}` : ''})</span></div>`).join('')
                        : '<span style="color:#64748b;">현재 메모리에 올라와 있는 모델이 없습니다 (유휴 절전).</span>';
                }
                if (installedBox) {
                    installedBox.innerHTML = installed.length > 0
                        ? installed.map(m => `<span style="display:inline-block; background:#fff; border:1px solid #cbd5e1; border-radius:999px; padding:0.2rem 0.6rem; margin:0.15rem; font-size:0.76rem; color:#1e293b;"><strong>${esc(m.name)}</strong> (${m.sizeMb.toLocaleString()}MB${m.parameterSize ? ` · ${esc(m.parameterSize)}` : ''})</span>`).join('')
                        : '<span style="color:#64748b;">설치된 모델 정보가 없습니다.</span>';
                }
            } else {
                if (statusBadge) {
                    statusBadge.textContent = '🔴 연결 지연 또는 오프라인';
                    statusBadge.style.color = '#ef4444';
                }
                if (latencyEl) {
                    latencyEl.textContent = `확인 필요: 로컬 PC Ollama 데몬 상태를 점검하세요.`;
                }
                if (vramEl) vramEl.textContent = '오프라인';
            }
        } catch (err) {
            if (statusBadge) {
                statusBadge.textContent = '🔴 점검 오류';
                statusBadge.style.color = '#ef4444';
            }
            if (latencyEl) {
                latencyEl.textContent = `네트워크 오류: ${err.message}`;
            }
        }
    }

    async function loadAdminAiWarmupStatus() {
        const box = document.getElementById('adminAiWarmupBox');
        const metaEl = document.getElementById('adminAiWarmupMeta');
        const toggleBtn = document.getElementById('adminAiWarmupToggleBtn');
        if (!box) return;
        try {
            const res = await fetch('/api/admin/ai/warmup-status', { headers: { 'Accept': 'application/json' } });
            const data = await res.json();
            if (!res.ok || !data.success || !data.status) return;
            const st = data.status;
            const esc = (s) => (typeof window.escapeHtml === 'function' ? window.escapeHtml(String(s || '')) : String(s || '').replace(/[&<>"']/g, ''));

            if (toggleBtn) {
                toggleBtn.textContent = st.enabled ? '자동 상주: ON ✅' : '자동 상주: OFF ⏸️';
                toggleBtn.dataset.enabled = st.enabled ? '1' : '0';
            }
            if (metaEl && st.lastState) {
                const lastTime = st.lastState.lastRunAt ? new Date(st.lastState.lastRunAt).toLocaleTimeString('ko-KR') : '대기';
                metaEl.textContent = `상태: ${st.lastState.lastResult || '대기 중'} (${lastTime}) · 기준: ${st.vramBudgetDesc || ''}`;
            }

            const targets = Array.isArray(st.recommendedTargets) ? st.recommendedTargets : [];
            const ranking = (st.usageStats && Array.isArray(st.usageStats.ranking)) ? st.usageStats.ranking : [];
            const targetHtml = targets.length > 0
                ? targets.map(t => `<span style="display:inline-block; background:#dbeafe; color:#1d4ed8; font-weight:700; border-radius:999px; padding:0.15rem 0.55rem; margin-right:0.35rem; margin-bottom:0.25rem; font-size:0.75rem;">${esc(t.name)} (${t.sizeMb.toLocaleString()}MB)</span>`).join('')
                : '<span style="color:#64748b;">선정된 모델 없음</span>';

            const rankHtml = ranking.length > 0
                ? ranking.slice(0, 5).map(r => `<div style="display:flex; justify-content:space-between; gap:0.5rem; padding:0.25rem 0; border-bottom:1px dashed #e2e8f0; flex-wrap:wrap;"><span><strong>${esc(r.model)}</strong></span><span style="color:#334155;">${r.sharePercent}% (${r.count.toLocaleString()}회)</span></div>`).join('')
                : '<div style="color:#64748b; padding:0.2rem 0;">최근 7일 호출 기록이 없어 기본 설정 모델이 우선 탑재됩니다.</div>';

            box.innerHTML = `<div style="margin-bottom:0.5rem;"><strong>추천 상주 모델:</strong> ${targetHtml}</div><div style="background:#fff; border:1px solid #e2e8f0; border-radius:0.5rem; padding:0.5rem 0.7rem;">${rankHtml}</div>`;
        } catch (err) {
            box.textContent = `자동 상주 상태를 불러오지 못했습니다: ${err.message}`;
        }
    }

    async function toggleAdminAiWarmup() {
        const toggleBtn = document.getElementById('adminAiWarmupToggleBtn');
        const currentEnabled = toggleBtn && toggleBtn.dataset.enabled === '1';
        try {
            const res = await fetch('/api/admin/ai/warmup-toggle', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: !currentEnabled })
            });
            const data = await res.json();
            if (data.success) {
                await loadAdminAiWarmupStatus();
            } else {
                alert(data.message || '설정 변경 실패');
            }
        } catch (err) {
            alert('통신 오류: ' + err.message);
        }
    }

    async function runAdminAiWarmupNow() {
        const btn = document.getElementById('adminAiWarmupNowBtn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '⏳ 탑재 중...';
        }
        try {
            const res = await fetch('/api/admin/ai/warmup-now', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
            const data = await res.json();
            await checkAdminAiHealth();
            if (!data.success) {
                alert(data.message || '최적화 탑재 실패');
            }
        } catch (err) {
            alert('통신 오류: ' + err.message);
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🚀 지금 최적화 탑재';
            }
        }
    }

    window.checkAdminAiHealth = checkAdminAiHealth;
    window.loadAdminAiWarmupStatus = loadAdminAiWarmupStatus;
    window.toggleAdminAiWarmup = toggleAdminAiWarmup;
    window.runAdminAiWarmupNow = runAdminAiWarmupNow;
})();
