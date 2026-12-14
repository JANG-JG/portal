/**
 * 🔥 JG 포털 - 실시간 통합 이슈 TOP 10 위젯 & 미리보기 드로어 (portal-trending.js)
 * - 포털 메인(#jgPortalTrendingMount): 1줄 롤링 바 + 클릭 시 TOP 10 펼침 패널
 * - 검색 홈(#jgSearchTrendingMount): 실시간 통합 TOP 10 전체 카드
 * - 공통 팝업/드로어: 0ms 대표 기사 즉시 표시 + AI 1줄 요약 비동기 보강 + 통합검색 CTA
 */
(function () {
    'use strict';

    const ROLL_INTERVAL_MS = 3800;
    const DEFAULT_CATEGORY_TABS = ['전체', '정치·사회', '경제', 'IT·과학', '국제', '스포츠·연예'];

    const state = {
        items: [],
        categoryTabs: DEFAULT_CATEGORY_TABS.slice(),
        categoryItems: {},
        activeCategory: '전체',
        updatedAt: '',
        sourceMode: '',
        enabled: true,
        rollIdx: 0,
        rollTimer: null,
        isPanelOpen: false,
        isHovered: false,
        briefingAbort: null
    };

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const trimmed = url.trim();
        if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/')) {
            return trimmed;
        }
        return '#';
    }

    function formatDelta(item) {
        if (item.rankChange === 'NEW') return { text: 'NEW', cls: 'is-new' };
        if (item.rankChange === 'UP') return { text: `▲${item.rankDiff || ''}`, cls: 'is-up' };
        if (item.rankChange === 'DOWN') return { text: `▼${Math.abs(item.rankDiff || 0) || ''}`, cls: 'is-down' };
        return { text: '-', cls: 'is-same' };
    }

    function formatShortTime(ts) {
        if (!ts) return '';
        const m = String(ts).match(/(\d{2}:\d{2})/);
        return m ? `${m[1]} 기준` : String(ts);
    }

    function makeEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function buildRankItemButton(item) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'jg-trending-item-btn';

        const rankBadge = makeEl('span', `jg-trending-rank${item.rank <= 3 ? ' top3' : ''}`, item.rank);
        const main = makeEl('div', 'jg-trending-item-main');
        const topRow = makeEl('div', 'jg-trending-item-top');
        const kwEl = makeEl('span', 'jg-trending-kw', item.keyword);
        const catEl = makeEl('span', 'jg-trending-cat', item.category || '이슈');
        topRow.append(kwEl, catEl);
        main.appendChild(topRow);

        if (item.headline) {
            main.appendChild(makeEl('span', 'jg-trending-item-sub', item.headline));
        }

        const deltaInfo = formatDelta(item);
        const deltaEl = makeEl('span', `jg-trending-delta ${deltaInfo.cls}`, deltaInfo.text);

        btn.append(rankBadge, main, deltaEl);
        btn.addEventListener('click', () => navigateToTrendingSearch(item));
        return btn;
    }

    function navigateToTrendingSearch(item) {
        const displayKw = String((item && item.keyword) || '').trim();
        const searchQ = String((item && (item.searchQuery || item.keyword)) || '').trim();
        if (!searchQ) return;
        try {
            sessionStorage.setItem('jg_trending_preview', JSON.stringify({
                keyword: displayKw || searchQ,
                searchQuery: searchQ,
                rank: item.rank || '',
                category: item.category || '이슈',
                instantSummary: item.instantSummary || '',
                articles: Array.isArray(item.articles) ? item.articles.slice(0, 3) : [],
                ts: Date.now()
            }));
        } catch (_) {}
        window.location.href = `/search?q=${encodeURIComponent(searchQ)}&from=trending`;
    }

    function getItemsForCategory(cat) {
        if (!cat || cat === '전체') return state.items;
        const list = state.categoryItems && state.categoryItems[cat];
        return Array.isArray(list) ? list : [];
    }

    function renderGridItems(grid, cat) {
        grid.replaceChildren();
        const list = getItemsForCategory(cat);
        if (!list.length) {
            grid.appendChild(makeEl('div', 'jg-trending-empty', '해당 분야의 주요 이슈가 아직 없습니다.'));
            return;
        }
        list.forEach((item) => grid.appendChild(buildRankItemButton(item)));
    }

    function buildCategoryChipsBar(grid) {
        const bar = makeEl('div', 'jg-trending-cats');
        bar.setAttribute('role', 'tablist');
        bar.setAttribute('aria-label', '실시간 이슈 분야 필터');
        const tabs = state.categoryTabs.length ? state.categoryTabs : DEFAULT_CATEGORY_TABS;
        if (!tabs.includes(state.activeCategory)) state.activeCategory = '전체';

        const buttons = [];
        tabs.forEach((cat) => {
            const btn = makeEl('button', 'jg-trending-cat-chip', cat);
            btn.type = 'button';
            btn.setAttribute('role', 'tab');
            const active = state.activeCategory === cat;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.activeCategory = cat;
                buttons.forEach((b) => {
                    const isMatch = b.dataset.cat === cat;
                    b.classList.toggle('is-active', isMatch);
                    b.setAttribute('aria-selected', String(isMatch));
                });
                renderGridItems(grid, cat);
            });
            btn.dataset.cat = cat;
            buttons.push(btn);
            bar.appendChild(btn);
        });
        return bar;
    }

    /* ======================================================================
       1. 미리보기 팝업 / 모바일 바텀시트 드로어
       ====================================================================== */
    let modalRefs = null;

    function ensurePreviewModal() {
        if (modalRefs) return modalRefs;

        const backdrop = makeEl('div', 'jg-trending-modal-backdrop');
        backdrop.id = 'jgTrendingPreviewModal';
        backdrop.hidden = true;

        const dialog = makeEl('div', 'jg-trending-modal-dialog');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'jgTrendingModalTitle');

        const header = makeEl('div', 'jg-trending-modal-header');
        const titleRow = makeEl('div', 'jg-trending-modal-title-row');
        const rankEl = makeEl('span', 'jg-trending-rank top3', '1');
        const titleEl = makeEl('h3', 'jg-trending-modal-title', '');
        titleEl.id = 'jgTrendingModalTitle';
        const catEl = makeEl('span', 'jg-trending-cat', '');
        titleRow.append(rankEl, titleEl, catEl);

        const closeBtn = makeEl('button', 'jg-trending-modal-close', '✕');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '닫기');
        closeBtn.addEventListener('click', closeIssuePreviewModal);
        header.append(titleRow, closeBtn);

        const body = makeEl('div', 'jg-trending-modal-body');

        const summaryBox = makeEl('div', 'jg-trending-summary-box');
        const summaryHead = makeEl('div', 'jg-trending-summary-head');
        const summaryLabel = makeEl('span', 'jg-trending-summary-label', '한눈에 요약');
        const summaryStatus = makeEl('span', 'jg-trending-summary-status', '');
        summaryHead.append(summaryLabel, summaryStatus);
        const summaryText = makeEl('p', 'jg-trending-summary-text', '');
        summaryBox.append(summaryHead, summaryText);

        const articlesWrap = makeEl('div');
        const articlesTitle = makeEl('div', 'jg-trending-articles-title', '관련 대표 기사');
        const articlesList = makeEl('div', 'jg-trending-articles-list');
        articlesWrap.append(articlesTitle, articlesList);

        body.append(summaryBox, articlesWrap);

        const footer = makeEl('div', 'jg-trending-modal-footer');
        const ctaLink = makeEl('a', 'jg-trending-search-cta', '통합검색으로 자세히 보기');
        footer.appendChild(ctaLink);

        dialog.append(header, body, footer);
        backdrop.appendChild(dialog);
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeIssuePreviewModal();
        });
        document.body.appendChild(backdrop);

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !backdrop.hidden) {
                closeIssuePreviewModal();
            }
        });

        modalRefs = {
            backdrop,
            rankEl,
            titleEl,
            catEl,
            summaryLabel,
            summaryStatus,
            summaryText,
            articlesList,
            ctaLink
        };
        return modalRefs;
    }

    function renderModalArticles(listEl, articles) {
        listEl.replaceChildren();
        if (!Array.isArray(articles) || !articles.length) {
            listEl.appendChild(makeEl('div', 'jg-trending-article-meta', '연결된 대표 기사가 아직 없습니다. 아래 통합검색에서 최신 결과를 확인해 보세요.'));
            return;
        }
        articles.slice(0, 3).forEach((art) => {
            const href = safeHref(art.link);
            const card = document.createElement(href === '#' ? 'div' : 'a');
            card.className = 'jg-trending-article-card';
            if (href !== '#') {
                card.href = href;
                card.target = '_blank';
                card.rel = 'noopener noreferrer';
            }
            card.appendChild(makeEl('div', 'jg-trending-article-headline', art.title || '관련 기사'));
            const metaText = [art.media || '뉴스', art.publishedAt ? String(art.publishedAt).slice(0, 16) : ''].filter(Boolean).join(' · ');
            card.appendChild(makeEl('div', 'jg-trending-article-meta', metaText));
            listEl.appendChild(card);
        });
    }

    function closeIssuePreviewModal() {
        if (state.briefingAbort) {
            try { state.briefingAbort.abort(); } catch (_) {}
            state.briefingAbort = null;
        }
        if (modalRefs) {
            modalRefs.backdrop.hidden = true;
            document.body.style.overflow = '';
        }
    }

    async function openIssuePreviewModal(item) {
        const refs = ensurePreviewModal();
        if (state.briefingAbort) {
            try { state.briefingAbort.abort(); } catch (_) {}
        }

        // 0ms 즉시 표시 (대표 기사 기반 요약 + 대표 기사 목록)
        refs.rankEl.textContent = String(item.rank || '·');
        refs.titleEl.textContent = item.keyword || '';
        refs.catEl.textContent = item.category || '이슈';
        refs.summaryLabel.textContent = '핵심 미리보기';
        refs.summaryStatus.textContent = 'AI 요약 확인 중...';
        refs.summaryText.textContent = item.instantSummary || `'${item.keyword}' 관련 최신 소식을 불러오고 있습니다.`;
        renderModalArticles(refs.articlesList, item.articles || []);

        const searchUrl = `/search?q=${encodeURIComponent(item.keyword || '')}`;
        refs.ctaLink.href = searchUrl;
        refs.ctaLink.textContent = `🔍 '${item.keyword}' 통합검색으로 자세히 보기`;

        refs.backdrop.hidden = false;
        document.body.style.overflow = 'hidden';

        const ctrl = new AbortController();
        state.briefingAbort = ctrl;
        try {
            const res = await fetch(`/api/search/trending/briefing?keyword=${encodeURIComponent(item.keyword || '')}`, {
                credentials: 'include',
                signal: ctrl.signal
            });
            const data = await res.json();
            if (!data.success || ctrl.signal.aborted) return;

            if (data.summary) {
                refs.summaryText.textContent = data.summary;
            }
            if (data.aiGenerated) {
                refs.summaryLabel.textContent = 'AI 1줄 요약';
                refs.summaryStatus.textContent = data.cached ? '캐시됨' : '방금 요약';
            } else {
                refs.summaryLabel.textContent = '핵심 요약';
                refs.summaryStatus.textContent = '대표 기사 기준';
            }
            if (Array.isArray(data.articles) && data.articles.length > 0) {
                renderModalArticles(refs.articlesList, data.articles);
            }
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            refs.summaryStatus.textContent = '대표 기사 기준';
        }
    }

    /* ======================================================================
       2. 포털 메인 1줄 롤링 바 + TOP 10 펼침 패널
       ====================================================================== */
    let portalRefs = null;

    function stopRolling() {
        if (state.rollTimer) {
            clearInterval(state.rollTimer);
            state.rollTimer = null;
        }
    }

    function renderPortalRollerSlot() {
        if (!portalRefs || !state.items.length) return;
        const item = state.items[state.rollIdx % state.items.length];
        portalRefs.rollerBtn.replaceChildren();

        const rankEl = makeEl('span', `jg-trending-rank${item.rank <= 3 ? ' top3' : ''}`, item.rank);
        const kwEl = makeEl('span', 'jg-trending-kw', item.keyword);
        const catEl = makeEl('span', 'jg-trending-cat', item.category || '이슈');
        const deltaInfo = formatDelta(item);
        const deltaEl = makeEl('span', `jg-trending-delta ${deltaInfo.cls}`, deltaInfo.text);
        portalRefs.rollerBtn.append(rankEl, kwEl, catEl, deltaEl);
        portalRefs.rollerBtn.onclick = () => navigateToTrendingSearch(item);
    }

    function startRolling() {
        stopRolling();
        if (!portalRefs || state.items.length <= 1) return;
        state.rollTimer = setInterval(() => {
            if (state.isPanelOpen || state.isHovered || document.hidden) return;
            state.rollIdx = (state.rollIdx + 1) % state.items.length;
            renderPortalRollerSlot();
        }, ROLL_INTERVAL_MS);
    }

    function setPanelOpen(open) {
        if (!portalRefs) return;
        state.isPanelOpen = Boolean(open);
        portalRefs.panel.hidden = !state.isPanelOpen;
        portalRefs.toggleBtn.setAttribute('aria-expanded', String(state.isPanelOpen));
        portalRefs.toggleBtn.textContent = state.isPanelOpen ? '접기 ▴' : '전체보기 ▾';
    }

    function renderPortalWidget(mount) {
        mount.replaceChildren();
        if (!state.enabled || !state.items.length) {
            mount.style.display = 'none';
            stopRolling();
            return;
        }
        mount.style.display = '';

        const wrap = makeEl('div', 'jg-trending-portal-wrap');
        wrap.addEventListener('mouseenter', () => { state.isHovered = true; });
        wrap.addEventListener('mouseleave', () => { state.isHovered = false; });

        const strip = makeEl('div', 'jg-trending-strip');
        const label = makeEl('span', 'jg-trending-label', '🔥 실시간 이슈');
        const roller = makeEl('div', 'jg-trending-roller');
        const rollerBtn = makeEl('button', 'jg-trending-roller-btn');
        rollerBtn.type = 'button';
        roller.appendChild(rollerBtn);

        const toggleBtn = makeEl('button', 'jg-trending-toggle-btn', '전체보기 ▾');
        toggleBtn.type = 'button';
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setPanelOpen(!state.isPanelOpen);
        });

        strip.append(label, roller, toggleBtn);

        const panel = makeEl('div', 'jg-trending-panel');
        panel.hidden = true;

        const panelHead = makeEl('div', 'jg-trending-panel-head');
        panelHead.appendChild(makeEl('h2', 'jg-trending-panel-title', '🔥 지금 뜨는 실시간 이슈 TOP 10'));
        const meta = makeEl('div', 'jg-trending-panel-meta');
        meta.appendChild(makeEl('span', '', formatShortTime(state.updatedAt)));
        const refreshBtn = makeEl('button', 'jg-trending-refresh-btn', '🔄 새로고침');
        refreshBtn.type = 'button';
        refreshBtn.addEventListener('click', () => loadTrendingData(true));
        meta.appendChild(refreshBtn);
        panelHead.appendChild(meta);

        const grid = makeEl('div', 'jg-trending-grid');
        const catBar = buildCategoryChipsBar(grid);
        renderGridItems(grid, state.activeCategory);

        panel.append(panelHead, catBar, grid);
        wrap.append(strip, panel);
        mount.appendChild(wrap);

        portalRefs = { wrap, rollerBtn, toggleBtn, panel };
        state.rollIdx = 0;
        renderPortalRollerSlot();
        startRolling();
    }

    /* ======================================================================
       3. 검색 홈 (/search) 전용 TOP 10 카드
       ====================================================================== */
    function renderSearchHomeWidget(mount) {
        mount.replaceChildren();
        if (!state.enabled || !state.items.length) {
            mount.style.display = 'none';
            return;
        }
        mount.style.display = '';

        const card = makeEl('div', 'jg-trending-home-card');
        const head = makeEl('div', 'jg-trending-panel-head');
        head.appendChild(makeEl('h2', 'jg-trending-panel-title', '🔥 실시간 이슈 TOP 10'));

        const meta = makeEl('div', 'jg-trending-panel-meta');
        meta.appendChild(makeEl('span', '', formatShortTime(state.updatedAt)));
        const refreshBtn = makeEl('button', 'jg-trending-refresh-btn', '🔄 새로고침');
        refreshBtn.type = 'button';
        refreshBtn.addEventListener('click', () => loadTrendingData(true));
        meta.appendChild(refreshBtn);
        head.appendChild(meta);

        const grid = makeEl('div', 'jg-trending-grid');
        const catBar = buildCategoryChipsBar(grid);
        renderGridItems(grid, state.activeCategory);

        card.append(head, catBar, grid);
        mount.appendChild(card);
    }

    const TRENDING_CACHE_KEY = 'jg_trending_cache_v2';
    const TRENDING_CACHE_TTL_MS = 30 * 60 * 1000;

    function readTrendingCache() {
        try {
            const raw = localStorage.getItem(TRENDING_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !parsed.savedAt || Date.now() - parsed.savedAt > TRENDING_CACHE_TTL_MS) return null;
            return parsed.data && Array.isArray(parsed.data.items) && parsed.data.items.length ? parsed.data : null;
        } catch (_) { return null; }
    }

    function writeTrendingCache(data) {
        try {
            if (!data || !Array.isArray(data.items) || !data.items.length) return;
            localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data }));
        } catch (_) {}
    }

    function applyTrendingData(data, portalMount, searchMount, asideMount, mobileResMount) {
        state.enabled = data.enabled !== false;
        state.items = Array.isArray(data.items) ? data.items : [];
        state.categoryTabs = Array.isArray(data.categoryTabs) && data.categoryTabs.length
            ? data.categoryTabs
            : DEFAULT_CATEGORY_TABS.slice();
        state.categoryItems = data.categoryItems && typeof data.categoryItems === 'object' ? data.categoryItems : {};
        state.updatedAt = data.updatedAt || '';
        state.sourceMode = data.sourceMode || '';
        if (portalMount) renderPortalWidget(portalMount);
        else if (mobileResMount) renderPortalWidget(mobileResMount);
        if (searchMount) renderSearchHomeWidget(searchMount);
        if (asideMount) renderSearchHomeWidget(asideMount);
    }

    async function loadTrendingData(forceRefresh) {
        const portalMount = document.getElementById('jgPortalTrendingMount');
        const searchMount = document.getElementById('jgSearchTrendingMount');
        const asideMount = document.getElementById('jgResultsTrendingMount');
        const mobileResMount = document.getElementById('jgMobileResultsTrendingMount');
        if (!portalMount && !searchMount && !asideMount && !mobileResMount) return;

        let renderedSig = '';
        if (!forceRefresh && !state.items.length) {
            const cached = readTrendingCache();
            if (cached) {
                applyTrendingData(cached, portalMount, searchMount, asideMount, mobileResMount);
                renderedSig = `${cached.updatedAt || ''}|${cached.items.map((x) => x.keyword).join(',')}`;
            }
        }

        try {
            const res = await fetch('/api/search/trending', { credentials: 'include' });
            const data = await res.json();
            if (!data.success) return;
            writeTrendingCache(data);
            const nextSig = `${data.updatedAt || ''}|${(data.items || []).map((x) => x.keyword).join(',')}`;
            if (!forceRefresh && renderedSig && renderedSig === nextSig) return;
            applyTrendingData(data, portalMount, searchMount, asideMount, mobileResMount);
        } catch (_) {}
    }

    document.addEventListener('click', (e) => {
        if (state.isPanelOpen && portalRefs && !portalRefs.wrap.contains(e.target)) {
            setPanelOpen(false);
        }
    });

    document.addEventListener('DOMContentLoaded', () => {
        loadTrendingData();
    });

    window.JGTrendingIssues = {
        reload: loadTrendingData,
        openPreview: openIssuePreviewModal
    };
})();
