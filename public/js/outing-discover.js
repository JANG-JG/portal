/**
 * 🔍 우리 가족 나들이·맛집 '오늘 뭐 하지' 탐색 컨트롤러 (outing-discover.js)
 * - 기본 도시 + 30~60분 근교 자동 묶음 원터치 테마 추천 (5종)
 * - 자유 지역·메뉴 검색 및 2차 코스(주변 맛집 / 근처 카페) 이어 찾기
 * - 1탭 즉시 찜/해제 (입력 폼 없음) + 네이버 후기·카카오맵·네이버지도 심플 링크
 */
(function () {
    'use strict';

    const state = {
        theme: 'food',
        query: '',
        items: [],
        nearbySource: null, // { name, lat, lng, kind }
        scope: null,
        loading: false
    };

    const INDOOR_BADGES = { indoor: '🏠 실내', outdoor: '☀️ 야외', both: '🌤️ 실내외' };

    function app() {
        return window.OutingApp || {};
    }

    function esc(str) {
        return app().escapeHtml
            ? app().escapeHtml(str)
            : String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function toast(msg) {
        if (app().showToast) app().showToast(msg);
    }

    async function api(url, opts) {
        if (app().apiFetch) return app().apiFetch(url, opts);
        const res = await fetch(url, {
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', ...(opts?.headers || {}) },
            ...opts
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || '요청 처리 중 오류가 발생했습니다.');
        return data;
    }

    function formatDriveBadge(item) {
        if (!Number.isFinite(item.distance_km)) return '';
        const distTxt = item.distance_km < 1
            ? `${Math.max(100, Math.round(item.distance_km * 1000))}m`
            : `${item.distance_km.toFixed(1)}km`;
        if (state.nearbySource) return `거리 ${distTxt}`;
        return Number.isFinite(item.drive_min) ? `차 약 ${item.drive_min}분 · ${distTxt}` : distTxt;
    }

    function renderLoading() {
        const grid = document.getElementById('discoverGrid');
        const empty = document.getElementById('discoverEmpty');
        if (!grid) return;
        if (empty) empty.hidden = true;
        grid.innerHTML = Array.from({ length: 4 }).map(() => (
            '<div class="outing-discover-skeleton" aria-hidden="true">'
            + '<div class="outing-skel-line is-short"></div>'
            + '<div class="outing-skel-line is-title"></div>'
            + '<div class="outing-skel-line"></div>'
            + '</div>'
        )).join('');
    }

    function renderItems() {
        const grid = document.getElementById('discoverGrid');
        const empty = document.getElementById('discoverEmpty');
        const emptyTitle = document.getElementById('discoverEmptyTitle');
        const emptyDesc = document.getElementById('discoverEmptyDesc');
        if (!grid || !empty) return;

        if (!state.items.length) {
            grid.innerHTML = '';
            empty.hidden = false;
            if (emptyTitle) {
                emptyTitle.textContent = state.query
                    ? `'${state.query}' 검색 결과가 없어요`
                    : '조건에 맞는 추천 장소를 찾지 못했어요';
            }
            if (emptyDesc) {
                emptyDesc.textContent = '다른 테마를 누르거나 지역·메뉴 키워드로 다시 찾아보세요.';
            }
            return;
        }
        empty.hidden = true;

        grid.innerHTML = state.items.map((item, idx) => {
            const saved = Boolean(item.saved_place_id);
            const driveLabel = formatDriveBadge(item);
            const hintsHtml = (item.hints || []).map((h) => `<span class="outing-tag">#${esc(h)}</span>`).join('');
            const statusPill = item.saved_status === 'favorite'
                ? '<span class="outing-badge outing-badge-revisit">👍 또 갈래요</span>'
                : (item.saved_status === 'visited' ? '<span class="outing-badge outing-badge-visited">다녀옴</span>' : '');
            const thumbHtml = item.thumbnail && /^https?:\/\//i.test(item.thumbnail)
                ? `<div class="outing-discover-thumb-wrap"><img class="outing-discover-thumb" src="${esc(item.thumbnail)}" alt="${esc(item.name)}" loading="lazy" referrerpolicy="no-referrer" decoding="async"></div>`
                : '';

            // 2차 코스 이어 찾기 버튼 (카테고리에 맞춰 자연스러운 반대 코스 우선 노출)
            const nearbyBtns = [];
            if (Number.isFinite(item.lat) && Number.isFinite(item.lng)) {
                if (item.category === '맛집') {
                    nearbyBtns.push(`<button type="button" class="outing-mini-btn" data-d-action="nearby" data-kind="cafe" data-idx="${idx}">☕ 근처 카페</button>`);
                } else if (item.category === '카페') {
                    nearbyBtns.push(`<button type="button" class="outing-mini-btn" data-d-action="nearby" data-kind="food" data-idx="${idx}">🍽️ 주변 맛집</button>`);
                } else {
                    nearbyBtns.push(`<button type="button" class="outing-mini-btn" data-d-action="nearby" data-kind="food" data-idx="${idx}">🍽️ 주변 맛집</button>`);
                    nearbyBtns.push(`<button type="button" class="outing-mini-btn" data-d-action="nearby" data-kind="cafe" data-idx="${idx}">☕ 근처 카페</button>`);
                }
            }

            return `
                <article class="outing-discover-card" data-idx="${idx}">
                    <div class="outing-discover-main">
                        <div class="outing-discover-body">
                            <div class="outing-card-badges">
                                <span class="outing-badge">${esc(item.category || '나들이')}</span>
                                <span class="outing-badge">${esc(INDOOR_BADGES[item.indoor_outdoor] || '실내외')}</span>
                                ${driveLabel ? `<span class="outing-badge outing-badge-drive">${esc(driveLabel)}</span>` : ''}
                                ${statusPill}
                            </div>
                            <h3 class="outing-discover-name">${esc(item.name)}</h3>
                            <p class="outing-card-region">${esc(item.address || item.region || '')}</p>
                            ${item.ai_summary ? `<p class="outing-discover-desc">${esc(item.ai_summary)}</p>` : ''}
                            ${hintsHtml ? `<div class="outing-card-tags">${hintsHtml}</div>` : ''}
                        </div>
                        ${thumbHtml}
                    </div>
                    <div class="outing-nav-links outing-discover-links">
                        <a class="outing-nav-link" href="${esc(item.naver_review_url)}" target="_blank" rel="noopener noreferrer">📝 네이버 후기</a>
                        <a class="outing-nav-link" href="${esc(item.kakao_url)}" target="_blank" rel="noopener noreferrer">카카오맵</a>
                        <a class="outing-nav-link" href="${esc(item.naver_map_url)}" target="_blank" rel="noopener noreferrer">네이버지도</a>
                    </div>
                    <div class="outing-discover-actions">
                        <button type="button" class="outing-save-tap-btn ${saved ? 'is-saved' : ''}" data-d-action="save" data-idx="${idx}" aria-pressed="${saved ? 'true' : 'false'}">
                            ${saved ? '❤️ 찜됨' : '🤍 찜하기'}
                        </button>
                        ${nearbyBtns.join('')}
                    </div>
                </article>
            `;
        }).join('');

        // 깨진 외부 썸네일은 인라인 핸들러 없이 안전 제거
        grid.querySelectorAll('.outing-discover-thumb').forEach((img) => {
            img.addEventListener('error', () => {
                const wrap = img.closest('.outing-discover-thumb-wrap');
                if (wrap) wrap.remove();
            }, { once: true });
        });
    }

    function updateScopeUi() {
        const badge = document.getElementById('discoverScopeBadge');
        const nearbyBar = document.getElementById('nearbyContextBar');
        const nearbyText = document.getElementById('nearbyContextText');
        const resetBtn = document.getElementById('btnDiscoverReset');

        if (badge && state.scope && state.scope.radiusLabel) {
            badge.textContent = state.query
                ? `🔎 '${state.query}' 검색 결과`
                : `📍 ${state.scope.radiusLabel}`;
        }
        if (resetBtn) {
            resetBtn.hidden = !state.query;
        }
        if (nearbyBar && nearbyText) {
            if (state.nearbySource) {
                const kindLabel = state.nearbySource.kind === 'cafe' ? '근처 카페' : '주변 맛집';
                nearbyText.textContent = `📍 ${state.nearbySource.name} ${kindLabel} (반경 3km)`;
                nearbyBar.hidden = false;
            } else {
                nearbyBar.hidden = true;
            }
        }
    }

    function syncThemeChipUi() {
        document.querySelectorAll('#discoverThemeChips .outing-chip').forEach((btn) => {
            const active = !state.query && !state.nearbySource && btn.dataset.theme === state.theme;
            btn.classList.toggle('is-active', active);
        });
    }

    async function loadDiscover() {
        if (state.loading) return;
        state.loading = true;
        state.nearbySource = null;
        syncThemeChipUi();
        updateScopeUi();
        renderLoading();

        try {
            const params = new URLSearchParams();
            params.set('theme', state.theme);
            if (state.query) params.set('q', state.query);
            const res = await api(`/api/outing/discover?${params.toString()}`);
            state.scope = res.scope || null;
            state.items = Array.isArray(res.items) ? res.items : [];
            if (res.apiConfigured === false) {
                const emptyTitle = document.getElementById('discoverEmptyTitle');
                if (emptyTitle) emptyTitle.textContent = '카카오 로컬 API 키 설정이 필요해요';
            }
            updateScopeUi();
            renderItems();
        } catch (err) {
            state.items = [];
            renderItems();
            toast(err.message);
        } finally {
            state.loading = false;
        }
    }

    async function openNearby(place, kind = 'food') {
        const lat = Number(place && place.lat);
        const lng = Number(place && place.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            toast('이 장소는 위치 좌표가 없어 주변 검색을 할 수 없어요.');
            return;
        }

        if (app().setMainTab) app().setMainTab('discover');

        state.loading = true;
        state.nearbySource = { name: place.name || '선택한 장소', lat, lng, kind };
        syncThemeChipUi();
        updateScopeUi();
        renderLoading();

        try {
            const params = new URLSearchParams({
                lat: String(lat),
                lng: String(lng),
                kind,
                exclude: String(place.name || '')
            });
            const res = await api(`/api/outing/discover/nearby?${params.toString()}`);
            state.items = Array.isArray(res.items) ? res.items : [];
            renderItems();
            document.getElementById('nearbyContextBar')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
            state.items = [];
            renderItems();
            toast(err.message);
        } finally {
            state.loading = false;
        }
    }

    async function toggleQuickSave(idx, btnEl) {
        const item = state.items[idx];
        if (!item) return;
        if (btnEl) btnEl.disabled = true;

        try {
            if (item.saved_place_id) {
                await api(`/api/outing/places/${item.saved_place_id}`, { method: 'DELETE' });
                item.saved_place_id = null;
                item.saved_status = null;
                toast(`'${item.name}' 찜을 해제했어요.`);
            } else {
                const res = await api('/api/outing/places/quick', {
                    method: 'POST',
                    body: JSON.stringify({
                        name: item.name,
                        category: item.category,
                        indoor_outdoor: item.indoor_outdoor,
                        region: item.region,
                        address: item.address,
                        lat: item.lat,
                        lng: item.lng,
                        source_url: item.kakao_url || '',
                        ai_summary: item.ai_summary || '',
                        tags: Array.isArray(item.hints) ? item.hints : []
                    })
                });
                item.saved_place_id = res.id;
                item.saved_status = 'wishlist';
                toast(res.alreadyExists ? '이미 우리 가족 리스트에 있는 장소예요.' : `❤️ '${item.name}' 찜 완료!`);
            }
            renderItems();
            if (app().reloadPlaces) await app().reloadPlaces();
        } catch (err) {
            toast(err.message);
            if (btnEl) btnEl.disabled = false;
        }
    }

    function bindEvents() {
        document.getElementById('discoverThemeChips')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-theme]');
            if (!btn) return;
            state.theme = btn.dataset.theme;
            state.query = '';
            const input = document.getElementById('discoverSearchInput');
            if (input) input.value = '';
            loadDiscover();
        });

        document.getElementById('discoverSearchForm')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const val = (document.getElementById('discoverSearchInput')?.value || '').trim();
            state.query = val;
            loadDiscover();
        });

        document.getElementById('btnDiscoverReset')?.addEventListener('click', () => {
            state.query = '';
            const input = document.getElementById('discoverSearchInput');
            if (input) input.value = '';
            loadDiscover();
        });

        document.getElementById('btnExitNearby')?.addEventListener('click', () => {
            loadDiscover();
        });

        document.getElementById('discoverGrid')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-d-action]');
            if (!btn) return;
            const idx = Number(btn.dataset.idx);
            const action = btn.dataset.dAction;
            if (action === 'save') {
                toggleQuickSave(idx, btn);
            } else if (action === 'nearby') {
                const item = state.items[idx];
                if (item) openNearby(item, btn.dataset.kind || 'food');
            }
        });
    }

    window.OutingDiscover = {
        reload: loadDiscover,
        openNearby
    };

    document.addEventListener('DOMContentLoaded', () => {
        bindEvents();
        loadDiscover();
    });
})();
