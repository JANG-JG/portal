/**
 * 🗺️ 우리 가족 나들이·맛집 UI 렌더링 및 다이얼로그 폴백 헬퍼 (outing-ui.js)
 * - outing.js에서 분리된 순수 렌더링/UI 유틸리티 모듈
 */
(function () {
    'use strict';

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

    function renderTagPicker({ tagOptions, selectedTags, escapeHtml }) {
        const wrap = document.getElementById('placeTagPicker');
        if (!wrap) return;
        wrap.innerHTML = tagOptions.map((tag) => {
            const active = selectedTags.has(tag) ? 'is-selected' : '';
            return `<button type="button" class="outing-tag-toggle ${active}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`;
        }).join('');
        wrap.querySelectorAll('.outing-tag-toggle').forEach((btn) => {
            btn.addEventListener('click', () => {
                const t = btn.dataset.tag;
                if (selectedTags.has(t)) selectedTags.delete(t);
                else selectedTags.add(t);
                btn.classList.toggle('is-selected', selectedTags.has(t));
            });
        });
    }

    function buildNavLinks(place, escapeHtml) {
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

    function renderAlbumPhotoStrip(photos, totalCount, compact, escapeHtml) {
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

    function renderCards({ places, indoorLabels, escapeHtml, formatWon }) {
        const grid = document.getElementById('cardViewSection');
        const empty = document.getElementById('emptyStateSection');
        if (!grid || !empty) return;

        if (!places.length) {
            grid.innerHTML = '';
            empty.hidden = false;
            return;
        }
        empty.hidden = true;

        grid.innerHTML = places.map((p) => {
            const statusBadge = p.revisit_badge
                ? '<span class="outing-badge outing-badge-revisit">⭐ 재방문 강추</span>'
                : (p.status === 'visited'
                    ? '<span class="outing-badge outing-badge-visited">다녀온 곳</span>'
                    : '<span class="outing-badge">가고 싶은 곳</span>');

            const indoorBadge = `<span class="outing-badge">${escapeHtml(indoorLabels[p.indoor_outdoor] || '실내·야외')}</span>`;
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
                    ${renderAlbumPhotoStrip(p.preview_photos, p.matched_photo_count, true, escapeHtml)}
                    <div class="outing-nav-links">${buildNavLinks(p, escapeHtml)}</div>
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

    function renderVisitList({ listEl, visits, escapeHtml, formatWon }) {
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
                        ${renderAlbumPhotoStrip(v.matched_photos, v.matched_photo_total, false, escapeHtml)}
                    </div>
                ` : (Array.isArray(v.album_photo_ids) && v.album_photo_ids.length > 0 ? `
                    <div class="outing-album-sample-links" style="margin-top:6px;">
                        ${v.album_photo_ids.slice(0, 5).map((pid) => `<a href="https://album.j-jg.cc/?photo_id=${encodeURIComponent(pid)}" target="_blank" rel="noopener noreferrer" class="outing-nav-link">📸 사진 #${escapeHtml(pid)}</a>`).join('')}
                        ${v.album_photo_ids.length > 5 ? `<span class="outing-tag">외 ${v.album_photo_ids.length - 5}장</span>` : ''}
                    </div>
                ` : '')}
            </div>
        `).join('');
    }

    function openPlaceDialog({ mode, data = {}, noticeText = '', state, tagOptions, escapeHtml }) {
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
        renderTagPicker({ tagOptions, selectedTags: state.selectedTags, escapeHtml });

        if (noticeText) {
            noticeEl.textContent = noticeText;
            noticeEl.hidden = false;
        } else {
            noticeEl.hidden = true;
        }

        deleteBtn.hidden = !(mode === 'edit' && data.can_delete);
        dlg.showModal();
    }

    function closeMorePopover() {
        const pop = document.getElementById('outingMorePopover');
        if (pop && typeof pop.hidePopover === 'function') {
            try { if (pop.matches(':popover-open')) pop.hidePopover(); } catch (_) {}
        }
    }

    function setMainTab(tab, state) {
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

    function setView(nextView, state) {
        if (nextView === 'trips') {
            setMainTab('trips', state);
            return;
        }
        state.view = nextView;
        setMainTab('saved', state);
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

    window.OutingUi = {
        initDialogFallbacks,
        renderTagPicker,
        buildNavLinks,
        renderAlbumPhotoStrip,
        renderCards,
        renderVisitList,
        openPlaceDialog,
        closeMorePopover,
        setMainTab,
        syncReactionButtons,
        setView
    };
})();
