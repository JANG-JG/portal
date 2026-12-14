/* ==========================================================================
   🔥 JG 통합 검색 - 실시간 이슈 구글형 한눈에 요약 + AI 심층 요약 연결
   - 실시간 이슈 클릭 시 모달 대신 /search?q=...&from=trending 으로 이동하여
     검색 결과 최상단에 이슈 핵심 요약 + 대표 기사 + AI 심층 요약 추가 버튼 표시
   ========================================================================== */
(function () {
    'use strict';

    const STORAGE_KEY = 'jg_trending_preview';
    let currentAbort = null;

    function makeEl(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function safeHref(url) {
        if (!url) return '';
        try {
            const parsed = new URL(url, window.location.origin);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
        } catch (_) {}
        return '';
    }

    function consumeCachedPreview(query) {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !parsed.keyword) return null;
            const ageMs = Date.now() - (Number(parsed.ts) || 0);
            if (ageMs > 120000) {
                sessionStorage.removeItem(STORAGE_KEY);
                return null;
            }
            const q = String(query || '').trim();
            if (String(parsed.searchQuery || '').trim() === q || String(parsed.keyword || '').trim() === q) {
                return parsed;
            }
        } catch (_) {}
        return null;
    }

    function renderArticles(container, articles) {
        container.replaceChildren();
        if (!Array.isArray(articles) || !articles.length) {
            container.style.display = 'none';
            return;
        }
        container.style.display = 'grid';
        articles.slice(0, 3).forEach((art) => {
            const href = safeHref(art.link);
            const card = document.createElement(href ? 'a' : 'div');
            card.className = 'jg-to-article';
            if (href) {
                card.href = href;
                card.target = '_blank';
                card.rel = 'noopener noreferrer';
            }
            card.appendChild(makeEl('span', 'jg-to-article-title', art.title || '관련 기사'));
            const meta = [art.media || '뉴스', art.publishedAt ? String(art.publishedAt).slice(0, 16) : ''].filter(Boolean).join(' · ');
            if (meta) card.appendChild(makeEl('span', 'jg-to-article-meta', meta));
            container.appendChild(card);
        });
    }

    function clear() {
        if (currentAbort) {
            try { currentAbort.abort(); } catch (_) {}
            currentAbort = null;
        }
        const mount = document.getElementById('jgTrendingOverviewMount');
        if (mount) {
            mount.style.display = 'none';
            mount.replaceChildren();
        }
    }

    async function loadForQuery(query, fromTrending, tab = 'all') {
        const mount = document.getElementById('jgTrendingOverviewMount');
        if (!mount) return;

        const cleanQ = String(query || '').trim();
        const cached = consumeCachedPreview(cleanQ);
        if (!fromTrending && !cached) {
            clear();
            return;
        }

        if (currentAbort) {
            try { currentAbort.abort(); } catch (_) {}
        }

        const item = cached || { keyword: cleanQ, rank: '', category: '실시간 이슈', instantSummary: '', articles: [] };

        const card = makeEl('section', 'jg-trending-overview-card');
        card.setAttribute('aria-label', '실시간 이슈 한눈에 요약');

        const head = makeEl('div', 'jg-to-head');
        const headLeft = makeEl('div', 'jg-to-head-left');
        const badgeText = item.rank ? `🔥 실시간 이슈 ${item.rank}위` : '🔥 실시간 이슈 요약';
        headLeft.appendChild(makeEl('span', 'jg-to-badge', badgeText));
        if (item.category) headLeft.appendChild(makeEl('span', 'jg-to-cat', item.category));
        const statusEl = makeEl('span', 'jg-to-status', '핵심 요약 확인 중...');
        head.append(headLeft, statusEl);

        const summaryEl = makeEl(
            'p',
            'jg-to-summary',
            item.instantSummary || `'${cleanQ}' 관련 최신 이슈 요약을 불러오고 있습니다.`
        );

        const articlesEl = makeEl('div', 'jg-to-articles');
        renderArticles(articlesEl, item.articles || []);

        const footer = makeEl('div', 'jg-to-footer');
        const aiInlineBtn = makeEl('button', 'jg-to-ai-btn', '✨ AI 심층 요약 추가');
        aiInlineBtn.type = 'button';
        const aiInlineMount = makeEl('div', 'jg-to-ai-mount');
        aiInlineMount.style.display = 'none';

        aiInlineBtn.addEventListener('click', () => {
            if (window.JGSearchCardHelpers && typeof window.JGSearchCardHelpers.streamAiSummary === 'function') {
                window.JGSearchCardHelpers.streamAiSummary({
                    mount: aiInlineMount,
                    aiBtn: aiInlineBtn,
                    query: cleanQ,
                    tab
                });
            }
        });

        footer.appendChild(aiInlineBtn);
        card.append(head, summaryEl, articlesEl, footer, aiInlineMount);

        mount.replaceChildren(card);
        mount.style.display = 'block';

        const ctrl = new AbortController();
        currentAbort = ctrl;
        try {
            const res = await fetch(`/api/search/trending/briefing?keyword=${encodeURIComponent(cleanQ)}`, {
                credentials: 'include',
                signal: ctrl.signal
            });
            const data = await res.json();
            if (!data.success || ctrl.signal.aborted) return;

            if (data.summary) summaryEl.textContent = data.summary;
            statusEl.textContent = data.aiGenerated
                ? (data.cached ? 'AI 요약 · 캐시됨' : 'AI 1줄 요약')
                : '대표 기사 기준';
            if (Array.isArray(data.articles) && data.articles.length > 0) {
                renderArticles(articlesEl, data.articles);
            }
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            statusEl.textContent = '대표 기사 기준';
        }
    }

    window.JGSearchTrendingOverview = {
        loadForQuery,
        clear
    };
})();
