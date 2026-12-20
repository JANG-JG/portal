/**
 * 🖥️ HP17 Ollama 실시간 제어 UI 모듈 (admin-ai-ollama.js)
 * - 실시간 연결/지연 ms/VRAM 상주 모델 조회, 1클릭 워밍업·메모리 해제, 즉시 폴백 전환
 */
(function () {
    'use strict';

    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function setTxt(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    }

    function notify(msg, isError) {
        const statusEl = document.getElementById('ollamaControlStatus');
        if (statusEl) statusEl.textContent = msg;
        if (typeof window.showToast === 'function') {
            window.showToast(msg, Boolean(isError));
        }
    }

    function formatExpiry(raw) {
        if (!raw) return '';
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });
    }

    function renderFallbackSwitch(forceFallback) {
        const btn = document.getElementById('ollamaFallbackSwitchBtn');
        const notice = document.getElementById('ollamaFallbackNotice');
        const isOn = Boolean(forceFallback);
        if (btn) {
            btn.dataset.forced = isOn ? '1' : '0';
            btn.setAttribute('aria-checked', isOn ? 'true' : 'false');
            btn.classList.toggle('is-fallback-on', isOn);
            btn.textContent = isOn ? '⚡ 즉시 폴백: 켜짐' : '즉시 폴백: 꺼짐';
        }
        if (notice) notice.hidden = !isOn;
    }

    function renderLive(live) {
        if (!live || typeof live !== 'object') return;
        renderFallbackSwitch(live.forceFallback);

        const online = Boolean(live.online);
        setTxt('ollamaLiveStatus', online ? '정상 연결' : '연결 안 됨');
        setTxt('ollamaLiveLatency', online && live.latencyMs ? `응답 ${live.latencyMs}ms` : (live.errorMessage || '꺼짐/절전 상태'));

        const loaded = Array.isArray(live.loadedModels) ? live.loadedModels : [];
        const installed = Array.isArray(live.installedModels) ? live.installedModels : [];
        setTxt('ollamaLiveLoadedCount', `${loaded.length}개`);
        setTxt('ollamaLiveCheckedAt', live.checkedAt ? `확인 ${String(live.checkedAt).slice(11, 19)}` : '-');
        setTxt('ollamaLiveVramTotal', loaded.length > 0 ? `${Number(live.totalVramMb || 0).toLocaleString()} MB` : '0 MB');
        setTxt('ollamaLiveInstalledCount', `${installed.length}개`);
        setTxt('ollamaLiveHost', live.hostLabel || '-');

        const listEl = document.getElementById('ollamaLoadedModelsList');
        if (listEl) {
            if (!online) {
                listEl.innerHTML = `<div class="ai-ops-sub">${esc(live.errorMessage || 'HP17 Ollama 서버에 연결되지 않았습니다.')}</div>`;
            } else if (loaded.length === 0) {
                listEl.innerHTML = '<div class="ai-ops-sub">현재 VRAM에 올라온 모델이 없습니다. 아래에서 바로 워밍업할 수 있습니다.</div>';
            } else {
                listEl.innerHTML = loaded.map((m) => {
                    const exp = formatExpiry(m.expiresAt);
                    const metaParts = [
                        `VRAM ${Number(m.vramMb || 0).toLocaleString()} MB (${Number(m.vramPercent || 0)}%)`,
                        m.parameterSize || '',
                        exp ? `${exp}까지 유지` : ''
                    ].filter(Boolean);
                    return `
                        <div class="ollama-model-row">
                            <div class="ollama-model-info">
                                <div class="ollama-model-name font-mono">${esc(m.name)}</div>
                                <div class="ai-ops-sub">${esc(metaParts.join(' · '))}</div>
                            </div>
                            <button type="button" class="btn-admin btn-admin-outline btn-admin-xs" data-ollama-unload="${esc(m.name)}">
                                ⏏️ 메모리 해제
                            </button>
                        </div>
                    `;
                }).join('');
            }
        }

        const selectEl = document.getElementById('ollamaWarmupModelSelect');
        if (selectEl) {
            const prevVal = selectEl.value;
            if (installed.length === 0) {
                const cfg = live.configuredModels || {};
                const fallbackNames = Array.from(new Set([cfg.chat, cfg.balanced, cfg.gemma4b].filter(Boolean)));
                selectEl.innerHTML = fallbackNames.length > 0
                    ? fallbackNames.map((n) => `<option value="${esc(n)}">${esc(n)} (설정값)</option>`).join('')
                    : '<option value="">연결된 모델 없음</option>';
            } else {
                selectEl.innerHTML = installed.map((m) => {
                    const tag = m.isLoaded ? ' [상주중]' : '';
                    return `<option value="${esc(m.name)}">${esc(m.name)} (${Math.round(Number(m.sizeMb || 0))} MB)${tag}</option>`;
                }).join('');
                if (prevVal && installed.some((m) => m.name === prevVal)) {
                    selectEl.value = prevVal;
                }
            }
        }
    }

    async function loadOllamaLiveStatus() {
        try {
            const res = await fetch('/api/admin/ai/ops/live', { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.message || '조회 실패');
            }
            renderLive(data.live);
        } catch (err) {
            setTxt('ollamaLiveStatus', '조회 오류');
            setTxt('ollamaLiveLatency', err.message || '네트워크 오류');
        }
    }

    async function toggleFallbackMode() {
        const btn = document.getElementById('ollamaFallbackSwitchBtn');
        if (!btn || btn.disabled) return;
        const nextForced = btn.dataset.forced !== '1';
        btn.disabled = true;
        try {
            const res = await fetch('/api/admin/ai/ops/fallback', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ forceFallback: nextForced })
            });
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.message || '변경 실패');
            renderFallbackSwitch(data.forceFallback);
            notify(data.message || '즉시 폴백 모드를 변경했습니다.', false);
        } catch (err) {
            notify(`즉시 폴백 변경 실패: ${err.message}`, true);
        } finally {
            btn.disabled = false;
        }
    }

    async function handleUnloadModel(model, btn) {
        if (!model || !btn || btn.disabled) return;
        btn.disabled = true;
        btn.textContent = '해제 중...';
        try {
            const res = await fetch('/api/admin/ai/ops/unload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model })
            });
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.message || '해제 실패');
            if (data.live) renderLive(data.live);
            notify(data.message || `${model} 모델을 내렸습니다.`, false);
        } catch (err) {
            notify(`메모리 해제 실패: ${err.message}`, true);
            btn.disabled = false;
            btn.textContent = '⏏️ 메모리 해제';
        }
    }

    async function handleWarmupSubmit(event) {
        event.preventDefault();
        const selectEl = document.getElementById('ollamaWarmupModelSelect');
        const keepEl = document.getElementById('ollamaWarmupKeepAlive');
        const btn = document.getElementById('ollamaWarmupSubmitBtn');
        const model = selectEl ? selectEl.value.trim() : '';
        const keepAlive = keepEl ? keepEl.value : '15m';
        if (!model) {
            notify('워밍업할 모델을 먼저 선택해 주세요.', true);
            return;
        }
        if (btn) {
            btn.disabled = true;
            btn.textContent = '워밍업 중...';
        }
        try {
            const res = await fetch('/api/admin/ai/ops/warmup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model, keepAlive })
            });
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.message || '워밍업 실패');
            if (data.live) renderLive(data.live);
            notify(data.message || `${model} 워밍업이 완료되었습니다.`, false);
        } catch (err) {
            notify(`모델 워밍업 실패: ${err.message}`, true);
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🔥 모델 워밍업';
            }
        }
    }

    function bindEvents() {
        const refreshBtn = document.getElementById('ollamaLiveRefreshBtn');
        if (refreshBtn && !refreshBtn.dataset.ollamaBound) {
            refreshBtn.dataset.ollamaBound = '1';
            refreshBtn.addEventListener('click', loadOllamaLiveStatus);
        }
        const fbBtn = document.getElementById('ollamaFallbackSwitchBtn');
        if (fbBtn && !fbBtn.dataset.ollamaBound) {
            fbBtn.dataset.ollamaBound = '1';
            fbBtn.addEventListener('click', toggleFallbackMode);
        }
        const listEl = document.getElementById('ollamaLoadedModelsList');
        if (listEl && !listEl.dataset.ollamaBound) {
            listEl.dataset.ollamaBound = '1';
            listEl.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-ollama-unload]');
                if (!btn) return;
                handleUnloadModel(btn.dataset.ollamaUnload, btn);
            });
        }
        const form = document.getElementById('ollamaWarmupForm');
        if (form && !form.dataset.ollamaBound) {
            form.dataset.ollamaBound = '1';
            form.addEventListener('submit', handleWarmupSubmit);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEvents);
    } else {
        bindEvents();
    }
    window.loadOllamaLiveStatus = loadOllamaLiveStatus;
})();
