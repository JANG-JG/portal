/**
 * 🔎 JG 통합 검색 - 연관검색어 상단 슬림 바 & 하단 카드 렌더러 (search-related.js)
 * - 통합·웹·블로그·이미지·맛집·백과·위키·구글 탭에서만 표시 (개인 탭 자동 숨김)
 * - 클릭 시 현재 탭 유지 재검색, 비동기 로드 + AbortController + 클라이언트 캐시
 */
(function () {
    'use strict';

    const ALLOWED_TABS = new Set([
        'all', 'web', 'blog', 'image', 'local', 'encyc', 'wikiNews', 'google'
    ]);
    const CLIENT_CACHE_TTL_MS = 3 * 60 * 1000;
    const clientCache = new Map();

    let activeAbort = null;
    let currentQuery = '';
    let currentItems = [];
    let currentTab = 'all';
    let selectHandler = null;
    let scrollFallbackObserver = null;

    function el(id) {
        return document.getElementById(id);
    }

    function isAllowedTab(tab) {
        return ALLOWED_TABS.has(tab);
    }

    function disconnectObserver() {
        if (scrollFallbackObserver) {
            scrollFallbackObserver.disconnect();
            scrollFallbackObserver = null;
        }
    }

    function attachScrollFadeFallback(strip) {
        disconnectObserver();
        if (!strip) return;
        if (window.CSS && typeof window.CSS.supports === 'function' && window.CSS.supports('animation-timeline', 'scroll()')) {
            return;
        }
        const first = strip.firstElementChild;
        const last = strip.lastElementChild;
        if (!first || !last || typeof IntersectionObserver !== 'function') return;

        scrollFallbackObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (entry.target === first) {
                    strip.classList.toggle('more-start', entry.intersectionRatio < 1);
                } else if (entry.target === last) {
                    strip.classList.toggle('more-end', entry.intersectionRatio < 1);
                }
            }
        }, { root: strip, threshold: 1, rootMargin: '1px' });

        scrollFallbackObserver.observe(first);
        scrollFallbackObserver.observe(last);
    }

    function createChipText(item) {
        const frag = document.createDocumentFragment();
        if (item.source === 'history') {
            const icon = document.createElement('span');
            icon.className = 'jg-related-history-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = '🕒';
            frag.appendChild(icon);
        }
        const label = document.createElement('span');
        label.textContent = item.query;
        frag.appendChild(label);
        return frag;
    }

    function renderMounts() {
        const topMount = el('jgRelatedTopMount');
        const bottomMount = el('jgRelatedBottomMount');
        if (!topMount || !bottomMount) return;

        disconnectObserver();

        if (!currentQuery || !isAllowedTab(currentTab) || !Array.isArray(currentItems) || currentItems.length === 0) {
            topMount.style.display = 'none';
            topMount.replaceChildren();
            bottomMount.style.display = 'none';
            bottomMount.replaceChildren();
            return;
        }

        // 1) 상단 슬림 바 (가로 스크롤 6~8개)
        const topBar = document.createElement('div');
        topBar.className = 'jg-related-top-bar';

        const topLabel = document.createElement('span');
        topLabel.className = 'jg-related-top-label';
        topLabel.textContent = '연관';
        topBar.appendChild(topLabel);

        const strip = document.createElement('div');
        strip.className = 'jg-related-strip';
        strip.setAttribute('role', 'list');

        currentItems.slice(0, 8).forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jg-related-chip';
            btn.setAttribute('role', 'listitem');
            btn.title = item.source === 'history' ? `내 최근 검색어: ${item.query}` : item.query;
            btn.appendChild(createChipText(item));
            btn.addEventListener('click', () => {
                if (typeof selectHandler === 'function') selectHandler(item.query);
            });
            strip.appendChild(btn);
        });

        topBar.appendChild(strip);
        topMount.replaceChildren(topBar);
        topMount.style.display = 'block';
        attachScrollFadeFallback(strip);

        // 2) 하단 관련 검색어 카드 (2열 최대 8개)
        const card = document.createElement('section');
        card.className = 'jg-related-bottom-card';

        const header = document.createElement('div');
        header.className = 'jg-related-bottom-header';
        const title = document.createElement('h3');
        title.className = 'jg-related-bottom-title';
        title.textContent = '함께 찾아보는 연관 검색어';
        header.appendChild(title);
        card.appendChild(header);

        const grid = document.createElement('div');
        grid.className = 'jg-related-bottom-grid';

        currentItems.slice(0, 8).forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jg-related-bottom-item';
            btn.title = item.query;

            const icon = document.createElement('span');
            icon.className = 'jg-related-item-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = item.source === 'history' ? '🕒' : '🔍';

            const txt = document.createElement('span');
            txt.className = 'jg-related-item-text';
            txt.textContent = item.query;

            btn.appendChild(icon);
            btn.appendChild(txt);
            btn.addEventListener('click', () => {
                if (typeof selectHandler === 'function') selectHandler(item.query);
            });
            grid.appendChild(btn);
        });

        card.appendChild(grid);
        bottomMount.replaceChildren(card);
        bottomMount.style.display = 'block';
    }

    function clear() {
        if (activeAbort) {
            activeAbort.abort();
            activeAbort = null;
        }
        currentQuery = '';
        currentItems = [];
        renderMounts();
    }

    function updateTab(tab) {
        currentTab = tab || 'all';
        renderMounts();
    }

    async function load(rawQuery, tab, onSelectQuery) {
        const q = String(rawQuery || '').trim();
        currentTab = tab || 'all';
        if (typeof onSelectQuery === 'function') selectHandler = onSelectQuery;

        if (!q || q.length < 2) {
            clear();
            return;
        }

        if (!isAllowedTab(currentTab)) {
            currentQuery = q;
            renderMounts();
            return;
        }

        const cacheKey = q.toLowerCase();
        const cached = clientCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < CLIENT_CACHE_TTL_MS) {
            currentQuery = q;
            currentItems = cached.items;
            renderMounts();
            return;
        }

        if (currentQuery !== q) {
            currentQuery = q;
            currentItems = [];
            renderMounts();
        }

        if (activeAbort) activeAbort.abort();
        activeAbort = new AbortController();
        const signal = activeAbort.signal;

        try {
            const res = await fetch(`/api/search/related?q=${encodeURIComponent(q)}`, {
                credentials: 'include',
                signal
            });
            if (!res.ok) return;
            const data = await res.json();
            if (signal.aborted || currentQuery !== q) return;

            const items = Array.isArray(data?.items) ? data.items : [];
            clientCache.set(cacheKey, { ts: Date.now(), items });
            currentItems = items;
            renderMounts();
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
    }

    window.JGSearchRelated = {
        load,
        updateTab,
        clear
    };
})();
