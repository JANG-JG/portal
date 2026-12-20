/**
 * 🌤️ 우리 가족 나들이·맛집 2단계 UI 컨트롤러 (outing-phase2.js)
 * - 이번 주말 날씨·가족 일정 기반 AI 추천 & 주간 가족 투표 & 원클릭 캘린더 확정
 * - 가족 사진첩(family-album) GPS/날짜 자동 회고 미리보기 & 추억 연결
 */
(function () {
    'use strict';

    let currentWeekly = null;
    let albumPreviewMatches = [];

    function app() {
        return window.OutingApp || {};
    }

    function esc(str) {
        return app().escapeHtml ? app().escapeHtml(str) : String(str || '');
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

    function indoorLabel(v) {
        if (v === 'indoor') return '🏠 실내';
        if (v === 'outdoor') return '☀️ 야외';
        return '🌤️ 실내외';
    }

    function renderWeekendRecommendation(data) {
        currentWeekly = data;
        const badgeEl = document.getElementById('weekendSummaryBadge');
        const metaEl = document.getElementById('weekendMetaRow');
        const briefingEl = document.getElementById('weekendBriefingText');
        const gridEl = document.getElementById('weekendCandidatesGrid');
        if (!metaEl || !briefingEl || !gridEl) return;

        const sat = data.weather?.sat;
        const sun = data.weather?.sun;
        const freeDays = Array.isArray(data.calendar?.freeDays) ? data.calendar.freeDays : [];

        if (badgeEl) {
            badgeEl.textContent = data.confirmed_place_id
                ? `✅ ${data.confirmed_date} 확정됨`
                : `${data.weekend_sat.slice(5)}~${data.weekend_sun.slice(5)}`;
        }

        const pills = [];
        if (data.weather?.source === 'kma') {
            pills.push('<span class="outing-weekend-pill">🏛️ 기상청 공식</span>');
        }
        if (sat) {
            pills.push(`<span class="outing-weekend-pill">토 ${esc(sat.icon)} ${esc(sat.condition)} ${esc(sat.min)}~${esc(sat.max)}</span>`);
        }
        if (sun) {
            pills.push(`<span class="outing-weekend-pill">일 ${esc(sun.icon)} ${esc(sun.condition)} ${esc(sun.min)}~${esc(sun.max)}</span>`);
        }
        if (freeDays.length > 0) {
            pills.push(`<span class="outing-weekend-pill">📅 여유: ${esc(freeDays.join('·'))}</span>`);
        } else {
            pills.push('<span class="outing-weekend-pill">📅 주말 기존 일정 있음</span>');
        }
        metaEl.innerHTML = pills.join('');

        briefingEl.textContent = data.ai_briefing || '이번 주말 가족과 함께 다녀오기 좋은 곳을 골라봤어요.';

        const candidates = Array.isArray(data.candidates) ? data.candidates : [];
        if (candidates.length === 0) {
            gridEl.innerHTML = '<p class="outing-weekend-empty">이번 주 추천 후보를 준비하지 못했어요. [🔄 새로 추천]을 눌러 보세요.</p>';
            return;
        }

        gridEl.innerHTML = candidates.map((c, idx) => {
            if (c.is_discovered) {
                const alreadySaved = Boolean(c.saved_place_id);
                const driveTxt = Number.isFinite(Number(c.drive_min)) ? ` · 차 약 ${c.drive_min}분` : '';
                return `
                    <article class="outing-weekend-card is-discovered">
                        <div class="outing-weekend-card-top">
                            <div style="min-width:0;">
                                <div class="outing-weekend-card-badges">
                                    <span class="outing-badge outing-badge-cat">${esc(c.category)}</span>
                                    <span class="outing-badge">${indoorLabel(c.indoor_outdoor)}</span>
                                    <span class="outing-badge outing-badge-new">✨ 근교 추천</span>
                                </div>
                                <h3 class="outing-weekend-card-title">${esc(c.name)}</h3>
                                ${c.region ? `<p class="outing-weekend-card-sub">${esc(c.region)}${esc(driveTxt)}</p>` : ''}
                            </div>
                        </div>
                        ${c.ai_summary ? `<p class="outing-weekend-card-desc">${esc(c.ai_summary)}</p>` : ''}
                        <div class="outing-weekend-card-actions">
                            <button type="button" class="outing-mini-btn ${alreadySaved ? 'is-saved' : ''}" data-discover-save-idx="${idx}">
                                ${alreadySaved ? '❤️ 찜됨' : '🤍 찜하기'}
                            </button>
                            ${c.naver_review_url ? `<a class="outing-mini-btn outing-link-btn" href="${esc(c.naver_review_url)}" target="_blank" rel="noopener noreferrer">📝 후기</a>` : ''}
                            ${c.kakao_url ? `<a class="outing-mini-btn outing-link-btn" href="${esc(c.kakao_url)}" target="_blank" rel="noopener noreferrer">카카오맵</a>` : ''}
                        </div>
                    </article>
                `;
            }
            const isConfirmed = data.confirmed_place_id === c.id;
            return `
                <article class="outing-weekend-card ${isConfirmed ? 'is-confirmed' : ''}">
                    <div class="outing-weekend-card-top">
                        <div style="min-width:0;">
                            <div class="outing-weekend-card-badges">
                                <span class="outing-badge outing-badge-cat">${esc(c.category)}</span>
                                <span class="outing-badge">${indoorLabel(c.indoor_outdoor)}</span>
                                ${isConfirmed ? '<span class="outing-badge outing-badge-favorite">확정됨</span>' : ''}
                            </div>
                            <h3 class="outing-weekend-card-title">${esc(c.name)}</h3>
                            ${c.region ? `<p class="outing-weekend-card-sub">${esc(c.region)}</p>` : ''}
                        </div>
                        <button type="button" class="outing-vote-btn ${c.user_weekly_voted ? 'is-voted' : ''}"
                            data-weekly-vote="${c.id}" aria-pressed="${c.user_weekly_voted ? 'true' : 'false'}">
                            <span>${c.user_weekly_voted ? '❤️' : '🤍'}</span>
                            <span>${c.weekly_votes || 0}</span>
                        </button>
                    </div>
                    ${c.ai_summary ? `<p class="outing-weekend-card-desc">${esc(c.ai_summary)}</p>` : ''}
                    <div class="outing-weekend-card-actions">
                        <button type="button" class="outing-mini-btn" data-confirm-place="${c.id}" data-confirm-date="${esc(data.weekend_sat)}">📅 토요일 확정</button>
                        <button type="button" class="outing-mini-btn" data-confirm-place="${c.id}" data-confirm-date="${esc(data.weekend_sun)}">📅 일요일 확정</button>
                    </div>
                </article>
            `;
        }).join('');
    }

    async function loadWeekendRecommendation(forceRefresh = false) {
        const btn = document.getElementById('btnRefreshWeekend');
        if (btn) {
            btn.disabled = true;
            btn.textContent = forceRefresh ? '추천 생성 중...' : '새로 추천';
        }
        try {
            const endpoint = forceRefresh
                ? '/api/outing/recommendations/weekend/generate'
                : '/api/outing/recommendations/weekend';
            const res = await api(endpoint, forceRefresh ? { method: 'POST', body: '{}' } : {});
            if (res && res.data) {
                renderWeekendRecommendation(res.data);
                if (forceRefresh) toast('이번 주말 추천을 새로 정리했어요!');
            }
        } catch (err) {
            const briefingEl = document.getElementById('weekendBriefingText');
            if (briefingEl) briefingEl.textContent = '주말 추천을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🔄 새로 추천';
            }
        }
    }

    async function openAlbumSyncDialog() {
        const dialog = document.getElementById('albumSyncDialog');
        const listEl = document.getElementById('albumSyncList');
        const applyBtn = document.getElementById('btnApplyAlbumSync');
        if (!dialog || !listEl) return;

        listEl.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">가족 사진첩의 GPS·촬영일 정보를 확인하고 있어요...</p>';
        if (applyBtn) applyBtn.disabled = true;
        dialog.showModal();

        try {
            const res = await api('/api/outing/album-sync/preview');
            albumPreviewMatches = Array.isArray(res.matches) ? res.matches : [];
            if (!res.albumAvailable) {
                listEl.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">가족 사진첩 DB에 아직 연결되지 않았어요.</p>';
                return;
            }
            if (albumPreviewMatches.length === 0) {
                listEl.innerHTML = `<p style="font-size:13px;color:#64748b;margin:0;">최근 사진 ${res.totalPhotosChecked || 0}장을 확인했지만 등록된 나들이 장소(반경 500m)와 일치하는 사진이 아직 없어요.</p>`;
                return;
            }

            listEl.innerHTML = albumPreviewMatches.map((m, idx) => `
                <label class="outing-album-match ${m.already_linked ? 'is-linked' : ''}">
                    <input type="checkbox" class="album-sync-check" data-idx="${idx}" ${m.already_linked ? '' : 'checked'}>
                    <div class="outing-album-match-body">
                        <div class="outing-album-match-head">
                            <strong>${esc(m.place_name)}</strong>
                            <span class="outing-badge">${esc(m.visited_date)}</span>
                            <span class="outing-badge">${m.match_type === 'gps' ? `GPS ${m.distance_m}m` : '장소명 일치'}</span>
                        </div>
                        <div class="outing-album-match-meta">
                            사진 ${m.photo_count}장 발견${m.already_linked ? ' · 이미 연결됨' : ` · 신규 ${m.new_photo_count}장`}
                        </div>
                        <div class="outing-album-sample-links">
                            ${(m.sample_photos || []).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="outing-nav-link">📸 사진 #${p.id}</a>`).join('')}
                        </div>
                    </div>
                </label>
            `).join('');

            if (applyBtn) applyBtn.disabled = false;
        } catch (err) {
            listEl.innerHTML = `<p style="font-size:13px;color:#dc2626;margin:0;">${esc(err.message)}</p>`;
        }
    }

    async function handleApplyAlbumSync() {
        const checks = Array.from(document.querySelectorAll('.album-sync-check:checked'));
        if (checks.length === 0) {
            toast('연결할 추억 항목을 하나 이상 선택해주세요.');
            return;
        }
        const selected = checks
            .map((el) => albumPreviewMatches[Number(el.dataset.idx)])
            .filter(Boolean)
            .map((m) => ({
                place_id: m.place_id,
                visited_date: m.visited_date,
                photo_ids: m.photo_ids
            }));

        const btn = document.getElementById('btnApplyAlbumSync');
        if (btn) btn.disabled = true;
        try {
            const res = await api('/api/outing/album-sync/apply', {
                method: 'POST',
                body: JSON.stringify({ items: selected })
            });
            document.getElementById('albumSyncDialog')?.close();
            toast(res.message || '사진첩 추억을 연결했어요!');
            if (app().reloadPlaces) await app().reloadPlaces();
        } catch (err) {
            toast(err.message);
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function bindPhase2Events() {
        document.getElementById('btnRefreshWeekend')?.addEventListener('click', () => {
            loadWeekendRecommendation(true);
        });

        document.getElementById('weekendCandidatesGrid')?.addEventListener('click', async (e) => {
            const saveNewBtn = e.target.closest('[data-discover-save-idx]');
            if (saveNewBtn && currentWeekly) {
                const idx = Number(saveNewBtn.dataset.discoverSaveIdx);
                const cand = (currentWeekly.candidates || [])[idx];
                if (!cand || cand.saved_place_id) return;
                saveNewBtn.disabled = true;
                try {
                    const res = await api('/api/outing/places/quick', {
                        method: 'POST',
                        body: JSON.stringify({
                            name: cand.name,
                            category: cand.category,
                            indoor_outdoor: cand.indoor_outdoor,
                            region: cand.region,
                            address: cand.address,
                            lat: cand.lat,
                            lng: cand.lng,
                            source_url: cand.kakao_url || '',
                            ai_summary: cand.ai_summary || '',
                            tags: Array.isArray(cand.tags) ? cand.tags : []
                        })
                    });
                    cand.saved_place_id = res.id;
                    renderWeekendRecommendation(currentWeekly);
                    toast(`❤️ '${cand.name}' 찜 완료!`);
                    if (app().reloadPlaces) await app().reloadPlaces();
                } catch (err) {
                    toast(err.message);
                    saveNewBtn.disabled = false;
                }
                return;
            }

            const voteBtn = e.target.closest('[data-weekly-vote]');
            if (voteBtn && currentWeekly) {
                const placeId = Number(voteBtn.dataset.weeklyVote);
                try {
                    const res = await api('/api/outing/recommendations/vote', {
                        method: 'POST',
                        body: JSON.stringify({ place_id: placeId, week_key: currentWeekly.week_key })
                    });
                    const cand = (currentWeekly.candidates || []).find((c) => c.id === placeId);
                    if (cand) {
                        cand.user_weekly_voted = res.voted;
                        cand.weekly_votes = res.weekly_votes;
                        renderWeekendRecommendation(currentWeekly);
                    }
                } catch (err) {
                    toast(err.message);
                }
                return;
            }

            const confirmBtn = e.target.closest('[data-confirm-place]');
            if (confirmBtn && currentWeekly) {
                const placeId = Number(confirmBtn.dataset.confirmPlace);
                const dateStr = confirmBtn.dataset.confirmDate;
                const cand = (currentWeekly.candidates || []).find((c) => c.id === placeId);
                if (!cand || !confirm(`${dateStr} 가족 캘린더에 '${cand.name}' 나들이 일정을 확정 등록할까요?`)) return;
                try {
                    const res = await api('/api/outing/recommendations/confirm', {
                        method: 'POST',
                        body: JSON.stringify({
                            place_id: placeId,
                            date: dateStr,
                            week_key: currentWeekly.week_key
                        })
                    });
                    currentWeekly.confirmed_place_id = placeId;
                    currentWeekly.confirmed_date = dateStr;
                    renderWeekendRecommendation(currentWeekly);
                    toast(res.message || '가족 캘린더에 확정 등록했어요!');
                } catch (err) {
                    toast(err.message);
                }
            }
        });

        document.getElementById('btnAlbumSync')?.addEventListener('click', openAlbumSyncDialog);
        document.getElementById('btnApplyAlbumSync')?.addEventListener('click', handleApplyAlbumSync);
    }

    document.addEventListener('DOMContentLoaded', () => {
        bindPhase2Events();
        loadWeekendRecommendation(false);
    });
})();
