/**
 * 🏠 JG 통합 스마트 검색 - 홈·URL·기능 플래그 헬퍼 (search-page-home.js)
 * - search-page.js에서 분리된 URL 파싱/갱신, 기능 플래그, 최근 검색어·바로가기 렌더링 유틸
 */
(function (global) {
    'use strict';

    const el = (id) => document.getElementById(id);
    const makeEl = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    };

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const trimmed = url.trim();
        if (trimmed.startsWith('/') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
            return trimmed;
        }
        return '#';
    }

    function normalizeTab(rawTab) {
        const t = (rawTab || 'all').trim();
        return t === 'webBlog' ? 'web' : t;
    }

    function readUrlParams() {
        const sp = new URLSearchParams(window.location.search);
        const rawPage = parseInt(sp.get('page') || '1', 10);
        return {
            q: (sp.get('q') || '').trim(),
            tab: normalizeTab(sp.get('tab') || 'all'),
            page: Number.isFinite(rawPage) && rawPage > 1 ? Math.min(67, rawPage) : 1,
            sort: sp.get('sort') === 'date' ? 'date' : 'relevance',
            cat: (sp.get('cat') || 'ALL').trim().toUpperCase(),
            fromTrending: sp.get('from') === 'trending'
        };
    }

    function updateUrl(q, tab, page = 1, replace = false, state = {}) {
        const sp = new URLSearchParams();
        if (q) sp.set('q', q);
        if (tab && tab !== 'all') sp.set('tab', tab);
        if (state.sort === 'date') sp.set('sort', 'date');
        if (tab === 'local' && state.localCat && state.localCat !== 'ALL') sp.set('cat', state.localCat);
        if (page && page > 1) sp.set('page', String(page));
        const qs = sp.toString();
        const nextUrl = qs ? `/search?${qs}` : '/search';
        if (replace) window.history.replaceState({ q, tab, page, sort: state.sort, cat: state.localCat }, '', nextUrl);
        else window.history.pushState({ q, tab, page, sort: state.sort, cat: state.localCat }, '', nextUrl);
    }

    function applyFeatureFlags(features, state) {
        if (!features || typeof features.snsTab !== 'boolean') return;
        state.snsTabEnabled = features.snsTab;
        const snsBtn = el('tabBtnSns');
        if (snsBtn) snsBtn.style.display = state.snsTabEnabled ? '' : 'none';
    }

    function renderHistoryChips(history, { autoSave, onRunSearch, onDeleteDone }) {
        const box = el('jgRecentHistoryList');
        if (!box) return;
        box.replaceChildren();
        if (!history.length) {
            box.appendChild(makeEl('span', 'jg-muted-text', autoSave ? '최근 검색 기록이 없습니다.' : '자동저장이 꺼져 있습니다.'));
            return;
        }
        history.forEach((item) => {
            const chip = makeEl('div', 'jg-history-chip');
            const qBtn = makeEl('button', 'jg-history-chip-btn', item.query);
            qBtn.type = 'button';
            qBtn.addEventListener('click', () => onRunSearch(item.query, 'all'));

            const delBtn = makeEl('button', 'jg-history-del-btn', '✕');
            delBtn.type = 'button';
            delBtn.title = '검색어 삭제';
            delBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                await fetch(`/api/search/history/${item.id}`, { method: 'DELETE', credentials: 'include' });
                if (typeof onDeleteDone === 'function') onDeleteDone();
            });

            chip.append(qBtn, delBtn);
            box.appendChild(chip);
        });
    }

    function renderShortcutsGrid(shortcuts) {
        const grid = el('jgHomeShortcutsGrid');
        if (!grid) return;
        grid.replaceChildren();
        shortcuts.forEach((s) => {
            const card = makeEl('a', 'jg-shortcut-card');
            card.href = safeHref(s.url);
            const icon = makeEl('span', 'jg-shortcut-icon', s.icon || '🔗');
            const info = makeEl('div', 'jg-shortcut-info');
            info.append(makeEl('div', 'jg-shortcut-title', s.title), makeEl('div', 'jg-shortcut-desc', s.desc));
            card.append(icon, info);
            grid.appendChild(card);
        });
    }

    function formatBadgeNum(val) {
        const n = Number(val) || 0;
        return n > 99 ? '99+' : String(n);
    }

    global.JGSearchPageHome = {
        safeHref,
        normalizeTab,
        readUrlParams,
        updateUrl,
        applyFeatureFlags,
        renderHistoryChips,
        renderShortcutsGrid,
        formatBadgeNum
    };
})(window);
