/**
 * 🗺️ 우리 가족 나들이·맛집 클라이언트 컨트롤러
 * - 링크/텍스트 AI 자동 정리, 카드/지도 전환, 가족 ❤️ 투표, 방문 기록·경비, 캘린더 등록
 */
(function () {
    const TAG_OPTIONS = ['주차 편함', '키즈존', '아기의자', '유모차 가능', '예약 추천', '당일치기', '근교 드라이브', '반나절 코스'];
    const INDOOR_LABELS = { indoor: '🏠 실내', outdoor: '☀️ 야외', both: '실내·야외' };

    const state = {
        places: [],
        mainTab: 'discover',
        view: 'cards',
        status: '',
        category: '',
        indoor: '',
        tag: '',
        q: '',
        sort: 'recent',
        selectedTags: new Set(),
        activeVisitPlaceId: null
    };

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatWon(num) {
        const n = Number(num) || 0;
        return n > 0 ? `${n.toLocaleString('ko-KR')}원` : '';
    }

    function todayYmd() {
        const d = new Date();
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    let toastTimer = null;
    function showToast(msg) {
        const el = document.getElementById('outingToast');
        if (!el) return;
        const text = String(msg || '');
        el.textContent = text;
        el.hidden = false;
        if (typeof el.showPopover === 'function') {
            try {
                if (el.matches(':popover-open')) el.hidePopover();
                el.showPopover();
            } catch (_) { /* 구형/상태 예외 시 기본 표시 유지 */ }
        }
        if (typeof document.ariaNotify === 'function' && text) {
            try { document.ariaNotify(text); } catch (_) { /* ignore */ }
        }
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            if (typeof el.hidePopover === 'function') {
                try {
                    if (el.matches(':popover-open')) el.hidePopover();
                } catch (_) { /* ignore */ }
            }
            el.hidden = true;
        }, 2600);
    }

    async function apiFetch(url, options = {}) {
        const res = await fetch(url, {
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
            ...options
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.message || '요청 처리 중 오류가 발생했습니다.');
        }
        return data;
    }

    const initDialogFallbacks = () => window.OutingUi.initDialogFallbacks();
    const renderTagPicker = () => window.OutingUi.renderTagPicker({ tagOptions: TAG_OPTIONS, selectedTags: state.selectedTags, escapeHtml });
    const renderCards = () => window.OutingUi.renderCards({ places: state.places, indoorLabels: INDOOR_LABELS, escapeHtml, formatWon });

    async function loadPlaces() {
        const params = new URLSearchParams();
        if (state.status) params.set('status', state.status);
        if (state.category) params.set('category', state.category);
        if (state.indoor) params.set('indoor', state.indoor);
        if (state.tag) params.set('tag', state.tag);
        if (state.q) params.set('q', state.q);
        if (state.sort) params.set('sort', state.sort);

        try {
            const data = await apiFetch(`/api/outing/places?${params.toString()}`);
            state.places = data.places || [];
            if (data.meta && typeof data.meta.kakaoJsKey === 'string') {
                state.kakaoJsKey = data.meta.kakaoJsKey;
            }
            const st = data.stats || {};
            document.getElementById('statTotal').textContent = st.total || 0;
            document.getElementById('statWishlist').textContent = st.wishlist || 0;
            document.getElementById('statVisited').textContent = st.visited || 0;
            const savedCntEl = document.getElementById('savedTabCount');
            if (savedCntEl) savedCntEl.textContent = st.total || 0;

            renderCards();
            if (state.mainTab === 'saved' && state.view === 'map' && window.OutingMap) {
                window.OutingMap.render(state.places, state.kakaoJsKey);
            }
        } catch (err) {
            showToast(err.message);
        }
    }

    const openPlaceDialog = (mode, data = {}, noticeText = '') => window.OutingUi.openPlaceDialog({ mode, data, noticeText, state, tagOptions: TAG_OPTIONS, escapeHtml });

    async function handleAiParse() {
        const inputEl = document.getElementById('quickParseInput');
        const btn = document.getElementById('btnAiParse');
        const raw = (inputEl.value || '').trim();
        if (!raw) {
            showToast('링크나 장소 메모를 먼저 입력해 주세요.');
            inputEl.focus();
            return;
        }
        btn.disabled = true;
        btn.textContent = '정리하는 중...';
        try {
            const { draft } = await apiFetch('/api/outing/parse', {
                method: 'POST',
                body: JSON.stringify({ input: raw })
            });
            const notice = draft.ai_mode === 'hp17_llm'
                ? '✨ HP17 로컬 AI와 카카오 로컬로 정보를 자동 정리했어요. 확인 후 저장해 주세요.'
                : '💡 HP17 AI가 오프라인이라 웹 제목·카카오 로컬·규칙 기반으로 정리했어요. 바로 저장하고 나중에 [AI 보강]을 누를 수 있어요.';
            openPlaceDialog('create', draft, notice);
        } catch (err) {
            showToast(err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '✨ AI 자동 정리로 등록';
        }
    }

    async function handleSavePlace(e) {
        e.preventDefault();
        const id = document.getElementById('placeId').value;
        const payload = {
            name: document.getElementById('placeName').value.trim(),
            category: document.getElementById('placeCategory').value,
            indoor_outdoor: document.getElementById('placeIndoor').value,
            region: document.getElementById('placeRegion').value.trim(),
            address: document.getElementById('placeAddress').value.trim(),
            source_url: document.getElementById('placeSourceUrl').value.trim(),
            ai_summary: document.getElementById('placeSummary').value.trim(),
            memo: document.getElementById('placeMemo').value.trim(),
            estimated_cost: parseInt(document.getElementById('placeCost').value, 10) || 0,
            lat: document.getElementById('placeLat').value ? Number(document.getElementById('placeLat').value) : null,
            lng: document.getElementById('placeLng').value ? Number(document.getElementById('placeLng').value) : null,
            ai_enriched: document.getElementById('placeAiEnriched').value === '1',
            tags: Array.from(state.selectedTags)
        };

        try {
            if (id) {
                await apiFetch(`/api/outing/places/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
                showToast('장소 정보가 수정되었어요.');
            } else {
                await apiFetch('/api/outing/places', { method: 'POST', body: JSON.stringify(payload) });
                document.getElementById('quickParseInput').value = '';
                showToast('새 장소가 저장되었어요.');
            }
            document.getElementById('placeDialog').close();
            await loadPlaces();
        } catch (err) {
            showToast(err.message);
        }
    }

    const closeMorePopover = () => window.OutingUi.closeMorePopover();
    const setMainTab = (tab) => window.OutingUi.setMainTab(tab, state);
    const syncReactionButtons = (rating, revisit) => window.OutingUi.syncReactionButtons(rating, revisit);

    async function quickSavePlace(placePayload) {
        const res = await apiFetch('/api/outing/places/quick', {
            method: 'POST',
            body: JSON.stringify(placePayload)
        });
        await loadPlaces();
        return res;
    }

    async function openVisitDialog(placeId) {
        const place = state.places.find(p => p.id === placeId);
        if (!place) return;
        state.activeVisitPlaceId = placeId;
        document.getElementById('visitPlaceName').textContent = `${place.name}${place.region ? ` (${place.region})` : ''}`;
        document.getElementById('visitDate').value = todayYmd();
        document.getElementById('calDate').value = todayYmd();
        document.getElementById('calTime').value = '';
        document.getElementById('visitRating').value = '5';
        document.getElementById('visitExpense').value = '';
        document.getElementById('visitExpenseMemo').value = '';
        document.getElementById('visitComment').value = '';
        document.getElementById('visitRevisit').checked = true;
        syncReactionButtons(5, true);

        document.getElementById('visitDialog').showModal();
        await loadVisits(placeId);
    }

    async function loadVisits(placeId) {
        const listEl = document.getElementById('visitHistoryList');
        listEl.innerHTML = '<p style="font-size:12.5px;color:#64748b;margin:0;">불러오는 중...</p>';
        try {
            const { visits } = await apiFetch(`/api/outing/places/${placeId}/visits`);
            window.OutingUi.renderVisitList({ listEl, visits, escapeHtml, formatWon });
        } catch (err) {
            listEl.innerHTML = `<p style="font-size:12.5px;color:#dc2626;margin:0;">${escapeHtml(err.message)}</p>`;
        }
    }

    const setView = (nextView) => window.OutingUi.setView(nextView, state);

    function bindEvents() {
        document.getElementById('btnTabDiscover')?.addEventListener('click', () => setMainTab('discover'));
        document.getElementById('btnTabSaved')?.addEventListener('click', () => {
            setMainTab('saved');
            loadPlaces();
        });
        document.getElementById('btnGoDiscoverFromEmpty')?.addEventListener('click', () => setMainTab('discover'));
        document.getElementById('btnBackFromTrips')?.addEventListener('click', () => setMainTab('discover'));

        document.getElementById('btnOpenQuickAdd')?.addEventListener('click', () => {
            closeMorePopover();
            document.getElementById('quickAddDialog')?.showModal();
        });

        document.getElementById('btnAiParse').addEventListener('click', async () => {
            document.getElementById('quickAddDialog')?.close();
            await handleAiParse();
        });
        document.getElementById('quickParseInput').addEventListener('keydown', async (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('quickAddDialog')?.close();
                await handleAiParse();
            }
        });
        document.getElementById('btnManualAdd').addEventListener('click', () => {
            document.getElementById('quickAddDialog')?.close();
            openPlaceDialog('create', {});
        });
        document.getElementById('placeForm').addEventListener('submit', handleSavePlace);

        document.getElementById('btnDeletePlace').addEventListener('click', async () => {
            const id = document.getElementById('placeId').value;
            if (!id || !confirm('이 장소를 삭제할까요?')) return;
            try {
                await apiFetch(`/api/outing/places/${id}`, { method: 'DELETE' });
                document.getElementById('placeDialog').close();
                showToast('장소가 삭제되었어요.');
                await loadPlaces();
            } catch (err) {
                showToast(err.message);
            }
        });

        document.getElementById('btnViewCards').addEventListener('click', () => setView('cards'));
        document.getElementById('btnViewMap').addEventListener('click', () => setView('map'));
        const btnTrips = document.getElementById('btnViewTrips');
        if (btnTrips) {
            btnTrips.addEventListener('click', () => {
                closeMorePopover();
                setView('trips');
            });
        }
        document.getElementById('btnAlbumSync')?.addEventListener('click', () => closeMorePopover());

        document.getElementById('visitReactionRow')?.addEventListener('click', (e) => {
            const btn = e.target.closest('.outing-reaction-btn');
            if (!btn) return;
            const rating = Number(btn.dataset.rating) || 5;
            const revisit = btn.dataset.revisit === '1';
            document.getElementById('visitRating').value = String(rating);
            document.getElementById('visitRevisit').checked = revisit;
            syncReactionButtons(rating, revisit);
        });

        let searchTimer = null;
        document.getElementById('searchInput').addEventListener('input', (e) => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                state.q = e.target.value.trim();
                loadPlaces();
            }, 220);
        });

        document.getElementById('sortSelect').addEventListener('change', (e) => {
            state.sort = e.target.value;
            loadPlaces();
        });

        document.getElementById('statusFilterChips').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-status]');
            if (!btn) return;
            state.status = btn.dataset.status;
            document.querySelectorAll('#statusFilterChips .outing-chip').forEach(c => c.classList.toggle('is-active', c === btn));
            loadPlaces();
        });

        document.getElementById('subFilterChips').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-filter-type]');
            if (!btn) return;
            const type = btn.dataset.filterType;
            const val = btn.dataset.val;
            if (type === 'category') {
                state.category = val;
                state.indoor = '';
                state.tag = '';
            } else if (type === 'indoor') {
                state.indoor = state.indoor === val ? '' : val;
            } else if (type === 'tag') {
                state.tag = state.tag === val ? '' : val;
            }
            document.querySelectorAll('#subFilterChips .outing-chip').forEach((c) => {
                const t = c.dataset.filterType;
                const v = c.dataset.val;
                const active = (t === 'category' && state.category === v)
                    || (t === 'indoor' && state.indoor === v)
                    || (t === 'tag' && state.tag === v);
                c.classList.toggle('is-active', active);
            });
            loadPlaces();
        });

        document.getElementById('cardViewSection').addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const id = Number(btn.dataset.id);
            const action = btn.dataset.action;
            if (action === 'vote') {
                try {
                    await apiFetch(`/api/outing/places/${id}/vote`, { method: 'POST' });
                    await loadPlaces();
                } catch (err) { showToast(err.message); }
            } else if (action === 'edit') {
                const place = state.places.find(p => p.id === id);
                if (place) openPlaceDialog('edit', place);
            } else if (action === 'visit') {
                await openVisitDialog(id);
            } else if (action === 'nearby-food' || action === 'nearby-cafe') {
                const place = state.places.find(p => p.id === id);
                if (place && window.OutingDiscover && typeof window.OutingDiscover.openNearby === 'function') {
                    window.OutingDiscover.openNearby(place, action === 'nearby-cafe' ? 'cafe' : 'food');
                }
            } else if (action === 'enrich') {
                btn.disabled = true;
                btn.textContent = 'AI 보강 중...';
                try {
                    await apiFetch(`/api/outing/places/${id}/enrich`, { method: 'POST' });
                    showToast('HP17 AI 정보 보강이 완료되었어요.');
                    await loadPlaces();
                } catch (err) {
                    showToast(err.message);
                    btn.disabled = false;
                    btn.textContent = '✨ AI 보강';
                }
            }
        });

        document.getElementById('visitForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!state.activeVisitPlaceId) return;
            try {
                await apiFetch(`/api/outing/places/${state.activeVisitPlaceId}/visits`, {
                    method: 'POST',
                    body: JSON.stringify({
                        visited_date: document.getElementById('visitDate').value,
                        rating: Number(document.getElementById('visitRating').value) || 5,
                        expense_amount: parseInt(document.getElementById('visitExpense').value, 10) || 0,
                        expense_memo: document.getElementById('visitExpenseMemo').value.trim(),
                        comment: document.getElementById('visitComment').value.trim(),
                        revisit_badge: document.getElementById('visitRevisit').checked
                    })
                });
                showToast('방문 기록이 저장되었어요.');
                document.getElementById('visitComment').value = '';
                document.getElementById('visitExpense').value = '';
                document.getElementById('visitExpenseMemo').value = '';
                await loadVisits(state.activeVisitPlaceId);
                await loadPlaces();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('btnAddCalendar').addEventListener('click', async () => {
            if (!state.activeVisitPlaceId) return;
            try {
                const res = await apiFetch(`/api/outing/places/${state.activeVisitPlaceId}/calendar`, {
                    method: 'POST',
                    body: JSON.stringify({
                        event_date: document.getElementById('calDate').value,
                        event_time: document.getElementById('calTime').value
                    })
                });
                showToast(res.message || '캘린더에 등록되었어요.');
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('visitHistoryList').addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-del-visit]');
            if (!btn || !confirm('이 방문 기록을 삭제할까요?')) return;
            try {
                await apiFetch(`/api/outing/visits/${btn.dataset.delVisit}`, { method: 'DELETE' });
                showToast('방문 기록이 삭제되었어요.');
                await loadVisits(state.activeVisitPlaceId);
                await loadPlaces();
            } catch (err) { showToast(err.message); }
        });
    }

    window.OutingApp = {
        reloadPlaces: loadPlaces,
        getPlaces: () => state.places,
        setMainTab,
        quickSavePlace,
        showToast,
        escapeHtml,
        apiFetch
    };

    document.addEventListener('DOMContentLoaded', () => {
        initDialogFallbacks();
        bindEvents();
        setMainTab('discover');
        loadPlaces();
    });
})();
