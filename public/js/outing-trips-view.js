/**
 * 🧳 우리 가족 나들이·맛집 여행 코스 렌더러 (outing-trips-view.js)
 * - outing-trips.js에서 분리된 여행 목록 / 초안 미리보기 / 상세 타임라인·준비물 렌더링 모듈
 */
(() => {
    'use strict';

    function renderTripList({ trips, escapeHtml, formatWon }) {
        const grid = document.getElementById('tripListGrid');
        if (!grid) return;

        if (trips.length === 0) {
            grid.innerHTML = `
                <div class="outing-empty" style="grid-column:1/-1;">
                    <p class="outing-empty-title">아직 만든 가족 여행 코스가 없어요</p>
                    <p class="outing-empty-desc">상단 [✨ 새 여행 코스 만들기]를 눌러 당일치기나 1박 2일 일정을 자동으로 만들어 보세요.</p>
                </div>`;
            return;
        }

        grid.innerHTML = trips.map((t) => {
            const total = Number(t.checklist_total) || 0;
            const done = Number(t.checklist_done) || 0;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const dateLabel = t.start_date === t.end_date ? t.start_date : `${t.start_date} ~ ${t.end_date}`;
            return `
                <article class="outing-trip-card" data-open-trip="${t.id}">
                    <div class="outing-trip-card-head">
                        <span class="outing-badge outing-badge-cat">${escapeHtml(t.trip_type)}</span>
                        ${t.calendar_synced ? '<span class="outing-badge outing-badge-done">📅 캘린더 등록됨</span>' : ''}
                    </div>
                    <h3 class="outing-trip-card-title">${escapeHtml(t.title)}</h3>
                    <div class="outing-trip-card-meta">
                        <span>📅 ${escapeHtml(dateLabel)}</span>
                        ${t.region ? `<span>📍 ${escapeHtml(t.region)}</span>` : ''}
                    </div>
                    ${t.ai_summary ? `<p class="outing-trip-card-summary">${escapeHtml(t.ai_summary)}</p>` : ''}
                    <div class="outing-trip-progress-wrap">
                        <div class="outing-trip-progress-row">
                            <span>🎒 준비물 ${done}/${total}</span>
                            <span>코스 ${t.item_count || 0}곳 · 예상 ${formatWon(t.budget_estimated)}</span>
                        </div>
                        <div class="outing-progress-track" aria-hidden="true">
                            <div class="outing-progress-fill" style="width:${pct}%"></div>
                        </div>
                    </div>
                    <button type="button" class="outing-btn outing-btn-secondary outing-btn-full" data-open-trip="${t.id}">타임라인 · 준비물 열기</button>
                </article>`;
        }).join('');
    }

    function renderDraftPreview({ draft, escapeHtml, formatWon }) {
        const box = document.getElementById('tripDraftPreview');
        if (!box) return;
        const modeLabel = draft.ai_mode === 'hp17_llm' ? '🤖 HP17 AI 생성' : '⚡ 스마트 자동 구성';
        const previewItems = (draft.items || []).slice(0, 6).map((it) =>
            `<li><strong>${it.day_no}일차 ${escapeHtml(it.time_slot)}</strong> ${escapeHtml(it.title)}</li>`
        ).join('');
        box.innerHTML = `
            <div class="outing-trip-preview-head">
                <strong>${modeLabel}</strong>
                <span>코스 ${draft.items.length}개 · 준비물 ${draft.checklist.length}개 · 예상 ${formatWon(draft.budget_estimated)}</span>
            </div>
            <p class="outing-trip-preview-sum">${escapeHtml(draft.ai_summary)}</p>
            ${draft.weather_summary ? `<p class="outing-trip-preview-weather">🏛️ 기상청 예보: ${escapeHtml(draft.weather_summary)}</p>` : ''}
            <ul class="outing-trip-preview-list">${previewItems}</ul>`;
        box.hidden = false;
    }

    function renderTripDetail({ trip, items, checklist, escapeHtml, formatWon }) {
        document.getElementById('tripDetailTitle').textContent = `🧳 ${trip.title}`;
        const dateLabel = trip.start_date === trip.end_date ? trip.start_date : `${trip.start_date} ~ ${trip.end_date}`;
        document.getElementById('tripDetailMeta').innerHTML = `
            <div class="outing-trip-card-meta">
                <span class="outing-badge outing-badge-cat">${escapeHtml(trip.trip_type)}</span>
                <span>📅 ${escapeHtml(dateLabel)}</span>
                ${trip.region ? `<span>📍 ${escapeHtml(trip.region)}</span>` : ''}
                <span>💰 예상 ${formatWon(trip.budget_estimated)}</span>
            </div>
            ${trip.ai_summary ? `<p class="outing-trip-card-summary" style="margin:6px 0 0;">${escapeHtml(trip.ai_summary)}</p>` : ''}`;

        const btnCal = document.getElementById('btnSyncTripCalendar');
        btnCal.textContent = trip.calendar_synced ? '📅 가족 캘린더 다시 등록' : '📅 가족 캘린더에 등록';
        const btnDel = document.getElementById('btnDeleteTrip');
        btnDel.hidden = !trip.can_delete;

        // 일차별 타임라인 렌더링
        const timelineEl = document.getElementById('tripTimelineList');
        const grouped = new Map();
        (items || []).forEach((it) => {
            const d = it.day_no || 1;
            if (!grouped.has(d)) grouped.set(d, []);
            grouped.get(d).push(it);
        });

        if (grouped.size === 0) {
            timelineEl.innerHTML = '<p class="outing-trip-sub">등록된 타임라인 항목이 없어요. 아래에서 일정을 추가해보세요.</p>';
        } else {
            timelineEl.innerHTML = Array.from(grouped.entries()).map(([dayNo, list]) => `
                <div class="outing-day-group">
                    <div class="outing-day-label">${dayNo}일차</div>
                    ${list.map((it) => {
                        const navQ = encodeURIComponent(it.place_name || it.title);
                        return `
                            <div class="outing-timeline-item">
                                <span class="outing-timeline-time">${escapeHtml(it.time_slot || '10:00')}</span>
                                <div class="outing-timeline-main">
                                    <div class="outing-timeline-title">
                                        <strong>${escapeHtml(it.title)}</strong>
                                        <span class="outing-tag">${escapeHtml(it.category || '나들이')}</span>
                                    </div>
                                    ${it.memo ? `<div class="outing-timeline-memo">${escapeHtml(it.memo)}</div>` : ''}
                                    <div class="outing-timeline-foot">
                                        ${it.estimated_cost > 0 ? `<span>예상 ${formatWon(it.estimated_cost)}</span>` : ''}
                                        <a href="https://map.naver.com/p/search/${navQ}" target="_blank" rel="noopener noreferrer" class="outing-nav-link">네이버지도</a>
                                    </div>
                                </div>
                                <button type="button" class="outing-icon-del" data-del-trip-item="${it.id}" aria-label="일정 삭제">✕</button>
                            </div>`;
                    }).join('')}
                </div>`).join('');
        }

        // 준비물 체크리스트 렌더링
        const doneCount = (checklist || []).filter((c) => c.is_checked).length;
        document.getElementById('tripChecklistProgress').textContent = `${doneCount} / ${(checklist || []).length} 완료`;

        const checkWrap = document.getElementById('tripChecklistBody');
        const byCat = new Map();
        (checklist || []).forEach((c) => {
            const cat = c.category || '필수';
            if (!byCat.has(cat)) byCat.set(cat, []);
            byCat.get(cat).push(c);
        });

        if (byCat.size === 0) {
            checkWrap.innerHTML = '<p class="outing-trip-sub">준비물 항목이 없어요.</p>';
        } else {
            checkWrap.innerHTML = Array.from(byCat.entries()).map(([cat, list]) => `
                <div class="outing-check-group">
                    <div class="outing-check-cat">${escapeHtml(cat)}</div>
                    ${list.map((c) => `
                        <div class="outing-check-row ${c.is_checked ? 'is-checked' : ''}">
                            <label class="outing-check-label">
                                <input type="checkbox" data-toggle-check="${c.id}" ${c.is_checked ? 'checked' : ''}>
                                <span>${escapeHtml(c.item_name)}</span>
                            </label>
                            <div class="outing-check-right">
                                ${c.assignee ? `<span class="outing-tag">${escapeHtml(c.assignee)}</span>` : ''}
                                <button type="button" class="outing-icon-del" data-del-check="${c.id}" aria-label="준비물 삭제">✕</button>
                            </div>
                        </div>`).join('')}
                </div>`).join('');
        }
    }

    window.OutingTripsView = {
        renderTripList,
        renderDraftPreview,
        renderTripDetail
    };
})();
