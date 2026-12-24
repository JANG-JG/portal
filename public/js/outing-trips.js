/**
 * 🧳 우리 가족 나들이·맛집 3단계 프론트엔드 (outing-trips.js)
 * - 당일치기 · 1박 2일 AI 여행 타임라인 & 준비물 체크리스트 빌더
 * - 가족 공유 암호화 캘린더 원클릭 등록
 */
(() => {
    const app = () => window.OutingApp || {
        escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        showToast: (m) => alert(m),
        apiFetch: async (u, o) => {
            const r = await fetch(u, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...o });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.message || '요청 처리 중 오류가 발생했습니다.');
            return d;
        },
        getPlaces: () => []
    };

    const tripState = {
        loaded: false,
        trips: [],
        selectedPlaceIds: new Set(),
        currentDraft: null,
        activeTripId: null,
        activeTripData: null
    };

    function formatWon(n) {
        const v = Number(n) || 0;
        return v > 0 ? `${v.toLocaleString('ko-KR')}원` : '미정';
    }

    function addDaysStr(dateStr, offset) {
        const d = new Date(`${dateStr}T12:00:00+09:00`);
        d.setDate(d.getDate() + offset);
        return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    }

    function getUpcomingSaturday() {
        const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
        const d = new Date(`${todayStr}T12:00:00+09:00`);
        const diff = (6 - d.getDay() + 7) % 7 || 7;
        return addDaysStr(todayStr, diff);
    }

    function syncEndDateWithType() {
        const startEl = document.getElementById('tripStartDate');
        const endEl = document.getElementById('tripEndDate');
        const typeEl = document.getElementById('tripType');
        if (!startEl?.value || !endEl || !typeEl) return;
        const offset = typeEl.value === '1박 2일' ? 1 : (typeEl.value === '2박 3일' ? 2 : 0);
        endEl.min = startEl.value;
        endEl.value = addDaysStr(startEl.value, offset);
    }

    // Modern Web Guidance (validate-input-after-interaction): aria-invalid & aria-describedby 동기화
    function syncFieldAria(el) {
        if (!el || !el.matches?.('input, select, textarea')) return;
        const invalid = el.matches(':user-invalid');
        el.setAttribute('aria-invalid', invalid ? 'true' : 'false');
        const errId = el.dataset?.error;
        if (errId) {
            if (invalid) el.setAttribute('aria-describedby', errId);
            else el.removeAttribute('aria-describedby');
        }
    }

    async function loadTrips() {
        const grid = document.getElementById('tripListGrid');
        if (!grid) return;
        const { apiFetch, escapeHtml } = app();
        try {
            const res = await apiFetch('/api/outing/trips');
            tripState.trips = res.trips || [];
            tripState.loaded = true;
            renderTripList();
        } catch (err) {
            grid.innerHTML = `<p class="outing-empty-desc">${escapeHtml(err.message)}</p>`;
        }
    }

    function renderTripList() {
        const { escapeHtml } = app();
        window.OutingTripsView.renderTripList({ trips: tripState.trips, escapeHtml, formatWon });
    }

    function renderPlacePicker() {
        const wrap = document.getElementById('tripPlacePicker');
        if (!wrap) return;
        const { escapeHtml, getPlaces } = app();
        const places = getPlaces() || [];
        if (places.length === 0) {
            wrap.innerHTML = '<span class="outing-trip-sub">저장된 장소가 없어도 AI가 지역 대표 코스를 추천해 드려요.</span>';
            return;
        }
        wrap.innerHTML = places.slice(0, 24).map((p) => {
            const selected = tripState.selectedPlaceIds.has(p.id) ? 'is-selected' : '';
            return `<button type="button" class="outing-tag-toggle ${selected}" data-pick-place="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.category)})</button>`;
        }).join('');
    }

    function openCreateDialog() {
        const dlg = document.getElementById('tripCreateDialog');
        const form = document.getElementById('tripCreateForm');
        if (!dlg || !form) return;
        form.reset();
        tripState.selectedPlaceIds.clear();
        tripState.currentDraft = null;
        document.getElementById('tripDraftPreview').hidden = true;
        document.getElementById('tripStartDate').value = getUpcomingSaturday();
        syncEndDateWithType();
        form.querySelectorAll('input, select').forEach((el) => {
            el.setAttribute('aria-invalid', 'false');
            el.removeAttribute('aria-describedby');
        });
        renderPlacePicker();
        dlg.showModal();
    }

    function renderDraftPreview(draft) {
        const { escapeHtml } = app();
        window.OutingTripsView.renderDraftPreview({ draft, escapeHtml, formatWon });
    }

    async function handleGenerateDraft() {
        const btn = document.getElementById('btnGenerateTripDraft');
        const { apiFetch, showToast } = app();
        const startDate = document.getElementById('tripStartDate').value;
        const endDate = document.getElementById('tripEndDate').value || startDate;
        if (!startDate || endDate < startDate) {
            showToast('출발일과 종료일을 먼저 확인해주세요.');
            return;
        }
        btn.disabled = true;
        btn.textContent = '✨ AI가 여행 코스·준비물을 짜는 중...';
        try {
            const res = await apiFetch('/api/outing/trips/generate', {
                method: 'POST',
                body: JSON.stringify({
                    title: document.getElementById('tripTitle').value.trim(),
                    trip_type: document.getElementById('tripType').value,
                    start_date: startDate,
                    end_date: endDate,
                    region: document.getElementById('tripRegion').value.trim(),
                    place_ids: Array.from(tripState.selectedPlaceIds),
                    has_kids: document.getElementById('tripHasKids').checked
                })
            });
            tripState.currentDraft = res.draft;
            if (!document.getElementById('tripTitle').value.trim() && res.draft?.title) {
                document.getElementById('tripTitle').value = res.draft.title;
            }
            renderDraftPreview(res.draft);
            showToast('여행 타임라인과 준비물 초안이 완성되었어요!');
        } catch (err) {
            showToast(err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '✨ AI 코스·준비물 자동 생성';
        }
    }

    async function handleSaveTrip(e) {
        e.preventDefault();
        const form = e.target;
        const { apiFetch, showToast } = app();
        const titleEl = document.getElementById('tripTitle');
        const startEl = document.getElementById('tripStartDate');
        const endEl = document.getElementById('tripEndDate');

        if (!form.checkValidity() || endEl.value < startEl.value) {
            [titleEl, startEl, endEl].forEach((el) => {
                el.reportValidity?.();
                syncFieldAria(el);
            });
            showToast('여행 제목과 날짜를 확인해주세요.');
            return;
        }

        const btn = document.getElementById('btnSaveTrip');
        btn.disabled = true;
        try {
            // 초안을 아직 생성하지 않았으면 자동 1회 생성 후 저장
            let draft = tripState.currentDraft;
            if (!draft) {
                const genRes = await apiFetch('/api/outing/trips/generate', {
                    method: 'POST',
                    body: JSON.stringify({
                        title: titleEl.value.trim(),
                        trip_type: document.getElementById('tripType').value,
                        start_date: startEl.value,
                        end_date: endEl.value,
                        region: document.getElementById('tripRegion').value.trim(),
                        place_ids: Array.from(tripState.selectedPlaceIds),
                        has_kids: document.getElementById('tripHasKids').checked
                    })
                });
                draft = genRes.draft;
            }

            const saved = await apiFetch('/api/outing/trips', {
                method: 'POST',
                body: JSON.stringify({
                    title: titleEl.value.trim(),
                    trip_type: document.getElementById('tripType').value,
                    start_date: startEl.value,
                    end_date: endEl.value,
                    region: document.getElementById('tripRegion').value.trim(),
                    ai_summary: draft?.ai_summary || '',
                    ai_mode: draft?.ai_mode || 'fallback',
                    items: draft?.items || [],
                    checklist: draft?.checklist || []
                })
            });
            document.getElementById('tripCreateDialog').close();
            showToast(saved.message || '여행 코스가 저장되었어요!');
            await loadTrips();
            if (saved.id) await openTripDetail(saved.id);
        } catch (err) {
            showToast(err.message);
        } finally {
            btn.disabled = false;
        }
    }

    async function openTripDetail(tripId) {
        const dlg = document.getElementById('tripDetailDialog');
        if (!dlg) return;
        const { apiFetch, showToast } = app();
        try {
            const res = await apiFetch(`/api/outing/trips/${tripId}`);
            tripState.activeTripId = tripId;
            tripState.activeTripData = res;
            renderTripDetail(res);
            if (!dlg.open) dlg.showModal();
        } catch (err) {
            showToast(err.message);
        }
    }

    function renderTripDetail({ trip, items, checklist }) {
        const { escapeHtml } = app();
        window.OutingTripsView.renderTripDetail({ trip, items, checklist, escapeHtml, formatWon });
    }

    function bindEvents() {
        document.getElementById('btnOpenTripCreate')?.addEventListener('click', openCreateDialog);
        document.getElementById('tripType')?.addEventListener('change', syncEndDateWithType);
        document.getElementById('tripStartDate')?.addEventListener('change', syncEndDateWithType);
        document.getElementById('btnGenerateTripDraft')?.addEventListener('click', handleGenerateDraft);

        const createForm = document.getElementById('tripCreateForm');
        if (createForm) {
            createForm.addEventListener('submit', handleSaveTrip);
            createForm.addEventListener('blur', (e) => syncFieldAria(e.target), true);
            createForm.addEventListener('input', (e) => syncFieldAria(e.target));
        }

        document.getElementById('tripPlacePicker')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-pick-place]');
            if (!btn) return;
            const id = parseInt(btn.dataset.pickPlace, 10);
            if (tripState.selectedPlaceIds.has(id)) tripState.selectedPlaceIds.delete(id);
            else tripState.selectedPlaceIds.add(id);
            btn.classList.toggle('is-selected', tripState.selectedPlaceIds.has(id));
        });

        document.getElementById('tripListGrid')?.addEventListener('click', (e) => {
            const target = e.target.closest('[data-open-trip]');
            if (!target) return;
            openTripDetail(parseInt(target.dataset.openTrip, 10));
        });

        document.getElementById('btnSyncTripCalendar')?.addEventListener('click', async () => {
            if (!tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                const res = await apiFetch(`/api/outing/trips/${tripState.activeTripId}/calendar`, { method: 'POST' });
                showToast(res.message || '가족 캘린더에 등록되었어요.');
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('btnDeleteTrip')?.addEventListener('click', async () => {
            if (!tripState.activeTripId || !confirm('이 여행 코스와 준비물을 모두 삭제할까요?')) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}`, { method: 'DELETE' });
                document.getElementById('tripDetailDialog').close();
                showToast('여행 코스가 삭제되었어요.');
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('tripItemAddForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}/items`, {
                    method: 'POST',
                    body: JSON.stringify({
                        day_no: parseInt(document.getElementById('newItemDay').value, 10) || 1,
                        time_slot: document.getElementById('newItemTime').value || '12:00',
                        title: document.getElementById('newItemTitle').value.trim(),
                        estimated_cost: parseInt(document.getElementById('newItemCost').value, 10) || 0
                    })
                });
                document.getElementById('newItemTitle').value = '';
                document.getElementById('newItemCost').value = '';
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('tripTimelineList')?.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-del-trip-item]');
            if (!btn || !tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}/items/${btn.dataset.delTripItem}`, { method: 'DELETE' });
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('tripCheckAddForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}/checklist`, {
                    method: 'POST',
                    body: JSON.stringify({
                        category: document.getElementById('newCheckCat').value,
                        item_name: document.getElementById('newCheckName').value.trim()
                    })
                });
                document.getElementById('newCheckName').value = '';
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('tripChecklistBody')?.addEventListener('change', async (e) => {
            const cb = e.target.closest('[data-toggle-check]');
            if (!cb || !tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}/checklist/${cb.dataset.toggleCheck}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ is_checked: cb.checked })
                });
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });

        document.getElementById('tripChecklistBody')?.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-del-check]');
            if (!btn || !tripState.activeTripId) return;
            const { apiFetch, showToast } = app();
            try {
                await apiFetch(`/api/outing/trips/${tripState.activeTripId}/checklist/${btn.dataset.delCheck}`, { method: 'DELETE' });
                await openTripDetail(tripState.activeTripId);
                await loadTrips();
            } catch (err) { showToast(err.message); }
        });
    }

    window.OutingTrips = {
        onEnterView: () => loadTrips()
    };

    document.addEventListener('DOMContentLoaded', bindEvents);
})();
