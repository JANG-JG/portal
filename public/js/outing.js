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

    // Modern Web Guidance: Safari 등 closedBy 미지원 브라우저용 light-dismiss 폴백
    function initDialogFallbacks() {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
            const isOutside = (e, dialog) => {
                const r = dialog.getBoundingClientRect();
                return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
            };
            document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
                let pressedOutside = false;
                dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, dialog); });
                dialog.addEventListener('pointerup', (e) => {
                    if (pressedOutside && isOutside(e, dialog)) dialog.close();
                });
            });
        }

        document.querySelectorAll('dialog').forEach((dialog) => {
            dialog.addEventListener('close', () => { dialog.returnValue = ''; });
        });

        document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const dlg = document.getElementById(btn.dataset.closeDialog);
                if (dlg && dlg.open) dlg.close();
            });
        });
    }

    function renderTagPicker() {
        const wrap = document.getElementById('placeTagPicker');
        if (!wrap) return;
        wrap.innerHTML = TAG_OPTIONS.map((tag) => {
            const active = state.selectedTags.has(tag) ? 'is-selected' : '';
            return `<button type="button" class="outing-tag-toggle ${active}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`;
        }).join('');
        wrap.querySelectorAll('.outing-tag-toggle').forEach((btn) => {
            btn.addEventListener('click', () => {
                const t = btn.dataset.tag;
                if (state.selectedTags.has(t)) state.selectedTags.delete(t);
                else state.selectedTags.add(t);
                btn.classList.toggle('is-selected', state.selectedTags.has(t));
            });
        });
    }

    function buildNavLinks(place) {
        const query = encodeURIComponent(`${place.name}${place.region ? ' ' + place.region : ''}`);
        const reviewQuery = encodeURIComponent(`${(place.region || '').split(' ').pop() || ''} ${place.name} 후기`.trim());
        const naverReviewUrl = `https://search.naver.com/search.naver?query=${reviewQuery}`;
        const naverUrl = `https://map.naver.com/p/search/${query}`;
        const kakaoUrl = Number.isFinite(place.lat) && Number.isFinite(place.lng)
            ? `https://map.kakao.com/link/to/${encodeURIComponent(place.name)},${place.lat},${place.lng}`
            : `https://map.kakao.com/link/search/${query}`;

        const links = [
            `<a class="outing-nav-link" href="${naverReviewUrl}" target="_blank" rel="noopener noreferrer">📝 네이버 후기</a>`,
            `<a class="outing-nav-link" href="${kakaoUrl}" target="_blank" rel="noopener noreferrer">카카오맵</a>`,
            `<a class="outing-nav-link" href="${naverUrl}" target="_blank" rel="noopener noreferrer">네이버지도</a>`
        ];
        if (place.source_url) {
            links.push(`<a class="outing-nav-link" href="${escapeHtml(place.source_url)}" target="_blank" rel="noopener noreferrer">원본</a>`);
        }
        return links.join('');
    }

    function renderAlbumPhotoStrip(photos, totalCount, compact = false) {
        if (!Array.isArray(photos) || photos.length === 0) return '';
        const items = photos.map((ph) => {
            const rawThumb = String(ph.thumbnail_url || '').trim();
            const rawAlbumUrl = String(ph.album_url || '').trim();
            const safeThumb = rawThumb.startsWith('/album-uploads/thumbnails/') ? escapeHtml(rawThumb) : '';
            const safeAlbumUrl = rawAlbumUrl.startsWith('https://album.j-jg.cc/') ? escapeHtml(rawAlbumUrl) : `https://album.j-jg.cc/?photo_id=${encodeURIComponent(ph.id || '')}`;
            const altText = escapeHtml(ph.caption || ph.location || '가족 사진');
            const titleText = escapeHtml([ph.taken_date, ph.location || ph.caption].filter(Boolean).join(' · ') || '가족 사진 보기');
            if (!safeThumb) return '';
            return `<a href="${safeAlbumUrl}" target="_blank" rel="noopener noreferrer" class="outing-photo-thumb-link" title="${titleText}"><img src="${safeThumb}" alt="${altText}" loading="lazy" decoding="async"></a>`;
        }).filter(Boolean);
        if (items.length === 0) return '';
        const total = Number(totalCount) || items.length;
        const moreChip = total > items.length
            ? `<span class="outing-photo-thumb-more">+${total - items.length}장</span>`
            : '';
        return `<div class="outing-photo-strip${compact ? ' is-compact' : ''}" aria-label="연결된 가족 사진">${items.join('')}${moreChip}</div>`;
    }

    function renderCards() {
        const grid = document.getElementById('cardViewSection');
        const empty = document.getElementById('emptyStateSection');
        if (!grid || !empty) return;

        if (!state.places.length) {
            grid.innerHTML = '';
            empty.hidden = false;
            return;
        }
        empty.hidden = true;

        grid.innerHTML = state.places.map((p) => {
            const statusBadge = p.revisit_badge
                ? '<span class="outing-badge outing-badge-revisit">⭐ 재방문 강추</span>'
                : (p.status === 'visited'
                    ? '<span class="outing-badge outing-badge-visited">다녀온 곳</span>'
                    : '<span class="outing-badge">가고 싶은 곳</span>');

            const indoorBadge = `<span class="outing-badge">${escapeHtml(INDOOR_LABELS[p.indoor_outdoor] || '실내·야외')}</span>`;
            const tagsHtml = (p.tags || []).map(t => `<span class="outing-tag">#${escapeHtml(t)}</span>`).join('');

            const metaItems = [];
            if (p.visit_count > 0) metaItems.push(`방문 ${p.visit_count}회 · ★ ${p.avg_rating}`);
            if (p.total_expense > 0) metaItems.push(`누적 경비 ${formatWon(p.total_expense)}`);
            else if (p.estimated_cost > 0) metaItems.push(`예상 ${formatWon(p.estimated_cost)}`);
            metaItems.push(`등록: ${escapeHtml(p.created_by)}`);

            const enrichBtn = !p.ai_enriched
                ? `<button type="button" class="outing-mini-btn" data-action="enrich" data-id="${p.id}">✨ AI 보강</button>`
                : '';
            const hasCoord = Number.isFinite(p.lat) && Number.isFinite(p.lng);
            const nearbyBtn = hasCoord
                ? (p.category === '맛집'
                    ? `<button type="button" class="outing-mini-btn" data-action="nearby-cafe" data-id="${p.id}">☕ 근처 카페</button>`
                    : `<button type="button" class="outing-mini-btn" data-action="nearby-food" data-id="${p.id}">🍽️ 주변 맛집</button>`)
                : '';

            return `
                <article class="outing-card">
                    <div class="outing-card-top">
                        <div class="outing-card-title-wrap">
                            <div class="outing-card-badges">
                                <span class="outing-badge">${escapeHtml(p.category)}</span>
                                ${statusBadge}
                                ${indoorBadge}
                            </div>
                            <h2 class="outing-card-name">${escapeHtml(p.name)}</h2>
                            <p class="outing-card-region">${escapeHtml(p.address || p.region || '지역 정보 미입력')}</p>
                        </div>
                        <button type="button" class="outing-vote-btn ${p.voted_by_me ? 'is-voted' : ''}" data-action="vote" data-id="${p.id}" aria-label="가고 싶어요 투표">
                            <span>${p.voted_by_me ? '❤️' : '🤍'}</span>
                            <span>${p.vote_count}</span>
                        </button>
                    </div>
                    ${p.ai_summary ? `<p class="outing-card-summary">${escapeHtml(p.ai_summary)}</p>` : ''}
                    ${p.memo ? `<p class="outing-card-summary" style="color:#64748b;">메모: ${escapeHtml(p.memo)}</p>` : ''}
                    ${tagsHtml ? `<div class="outing-card-tags">${tagsHtml}</div>` : ''}
                    ${renderAlbumPhotoStrip(p.preview_photos, p.matched_photo_count, true)}
                    <div class="outing-nav-links">${buildNavLinks(p)}</div>
                    <div class="outing-card-meta">${metaItems.map(m => `<span>${m}</span>`).join('')}</div>
                    <div class="outing-card-actions">
                        <button type="button" class="outing-mini-btn" data-action="visit" data-id="${p.id}">✍️ 다녀왔어요</button>
                        ${nearbyBtn}
                        ${enrichBtn}
                        <button type="button" class="outing-mini-btn" data-action="edit" data-id="${p.id}">수정</button>
                    </div>
                </article>
            `;
        }).join('');
    }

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

    function openPlaceDialog(mode, data = {}, noticeText = '') {
        const dlg = document.getElementById('placeDialog');
        const titleEl = document.getElementById('placeDialogTitle');
        const noticeEl = document.getElementById('aiModeNotice');
        const deleteBtn = document.getElementById('btnDeletePlace');

        titleEl.textContent = mode === 'edit' ? '장소 정보 수정' : '새 장소 등록';
        document.getElementById('placeId').value = mode === 'edit' ? String(data.id || '') : '';
        document.getElementById('placeName').value = data.name || '';
        document.getElementById('placeCategory').value = data.category || '나들이';
        document.getElementById('placeIndoor').value = data.indoor_outdoor || 'both';
        document.getElementById('placeRegion').value = data.region || '';
        document.getElementById('placeAddress').value = data.address || '';
        document.getElementById('placeSourceUrl').value = data.source_url || '';
        document.getElementById('placeSummary').value = data.ai_summary || '';
        document.getElementById('placeMemo').value = data.memo || '';
        document.getElementById('placeCost').value = data.estimated_cost || '';
        document.getElementById('placeLat').value = Number.isFinite(data.lat) ? String(data.lat) : '';
        document.getElementById('placeLng').value = Number.isFinite(data.lng) ? String(data.lng) : '';
        document.getElementById('placeAiEnriched').value = data.ai_enriched ? '1' : '0';

        state.selectedTags = new Set(Array.isArray(data.tags) ? data.tags : []);
        renderTagPicker();

        if (noticeText) {
            noticeEl.textContent = noticeText;
            noticeEl.hidden = false;
        } else {
            noticeEl.hidden = true;
        }

        deleteBtn.hidden = !(mode === 'edit' && data.can_delete);
        dlg.showModal();
    }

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

    function closeMorePopover() {
        const pop = document.getElementById('outingMorePopover');
        if (pop && typeof pop.hidePopover === 'function') {
            try { if (pop.matches(':popover-open')) pop.hidePopover(); } catch (_) {}
        }
    }

    function setMainTab(tab) {
        state.mainTab = tab;
        const isDiscover = tab === 'discover';
        const isSaved = tab === 'saved';
        const isTrips = tab === 'trips';

        const btnDiscover = document.getElementById('btnTabDiscover');
        const btnSaved = document.getElementById('btnTabSaved');
        if (btnDiscover) {
            btnDiscover.classList.toggle('is-active', isDiscover);
            btnDiscover.setAttribute('aria-selected', isDiscover ? 'true' : 'false');
        }
        if (btnSaved) {
            btnSaved.classList.toggle('is-active', isSaved);
            btnSaved.setAttribute('aria-selected', isSaved ? 'true' : 'false');
        }

        const discoverSec = document.getElementById('discoverTabSection');
        const savedSec = document.getElementById('savedTabSection');
        const tripSec = document.getElementById('tripViewSection');

        if (discoverSec) {
            discoverSec.hidden = !isDiscover;
            discoverSec.style.display = isDiscover ? '' : 'none';
        }
        if (savedSec) {
            savedSec.hidden = !isSaved;
            savedSec.style.display = isSaved ? '' : 'none';
        }
        if (tripSec) {
            tripSec.hidden = !isTrips;
            tripSec.style.display = isTrips ? '' : 'none';
        }

        if (isSaved && state.view === 'map' && window.OutingMap) {
            window.OutingMap.render(state.places, state.kakaoJsKey);
        }
        if (isTrips && window.OutingTrips) {
            window.OutingTrips.onEnterView();
        }
    }

    function syncReactionButtons(rating, revisit) {
        document.querySelectorAll('#visitReactionRow .outing-reaction-btn').forEach((btn) => {
            const matches = Number(btn.dataset.rating) === Number(rating)
                && (Number(btn.dataset.revisit) === 1) === Boolean(revisit);
            btn.classList.toggle('is-active', matches);
        });
    }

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
            if (!visits.length) {
                listEl.innerHTML = '<p style="font-size:12.5px;color:#64748b;margin:0;">아직 남겨진 방문 기록이 없어요.</p>';
                return;
            }
            listEl.innerHTML = visits.map((v) => `
                <div class="outing-visit-item">
                    <div class="outing-visit-head">
                        <strong>${escapeHtml(v.visited_date)} · ★ ${v.rating}${v.revisit_badge ? ' · ⭐ 재방문 강추' : ''}</strong>
                        ${v.can_delete ? `<button type="button" class="outing-mini-btn" style="flex:0 0 auto;min-height:26px;padding:0 8px;" data-del-visit="${v.id}">삭제</button>` : ''}
                    </div>
                    ${v.comment ? `<div style="margin-bottom:4px;color:#334155;">${escapeHtml(v.comment)}</div>` : ''}
                    <div style="color:#64748b;">
                        ${v.expense_amount > 0 ? `경비 ${formatWon(v.expense_amount)}${v.expense_memo ? ` (${escapeHtml(v.expense_memo)})` : ''} · ` : ''}작성: ${escapeHtml(v.created_by)}
                    </div>
                    ${Array.isArray(v.matched_photos) && v.matched_photos.length > 0 ? `
                        <div style="margin-top:6px;">
                            <div style="font-size:11.5px;color:#475569;margin-bottom:4px;font-weight:600;">📸 가족 사진첩 ${Number(v.matched_photo_total) || v.matched_photos.length}장</div>
                            ${renderAlbumPhotoStrip(v.matched_photos, v.matched_photo_total, false)}
                        </div>
                    ` : (Array.isArray(v.album_photo_ids) && v.album_photo_ids.length > 0 ? `
                        <div class="outing-album-sample-links" style="margin-top:6px;">
                            ${v.album_photo_ids.slice(0, 5).map((pid) => `<a href="https://album.j-jg.cc/?photo_id=${encodeURIComponent(pid)}" target="_blank" rel="noopener noreferrer" class="outing-nav-link">📸 사진 #${escapeHtml(pid)}</a>`).join('')}
                            ${v.album_photo_ids.length > 5 ? `<span class="outing-tag">외 ${v.album_photo_ids.length - 5}장</span>` : ''}
                        </div>
                    ` : '')}
                </div>
            `).join('');
        } catch (err) {
            listEl.innerHTML = `<p style="font-size:12.5px;color:#dc2626;margin:0;">${escapeHtml(err.message)}</p>`;
        }
    }

    function setView(nextView) {
        if (nextView === 'trips') {
            setMainTab('trips');
            return;
        }
        state.view = nextView;
        setMainTab('saved');
        const isCards = nextView === 'cards';
        const isMap = nextView === 'map';

        const tabMap = [
            ['btnViewCards', isCards],
            ['btnViewMap', isMap]
        ];
        tabMap.forEach(([id, active]) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        const cardSec = document.getElementById('cardViewSection');
        const mapSec = document.getElementById('mapViewSection');
        const emptySec = document.getElementById('emptyStateSection');

        if (cardSec) {
            cardSec.hidden = !isCards;
            cardSec.style.display = isCards ? '' : 'none';
        }
        if (mapSec) {
            mapSec.hidden = !isMap;
            mapSec.style.display = isMap ? '' : 'none';
        }
        if (emptySec && !isCards) {
            emptySec.hidden = true;
        }

        if (isMap && window.OutingMap) {
            window.OutingMap.render(state.places, state.kakaoJsKey);
        }
    }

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
