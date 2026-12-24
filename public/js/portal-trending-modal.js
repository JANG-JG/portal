/**
 * 🪟 JG 포털 - 실시간 통합 이슈 미리보기 모달 (portal-trending-modal.js)
 * - portal-trending.js에서 분리된 미리보기 팝업/바텀시트 DOM 생성 및 AI 1줄 요약 비동기 로드 로직
 */
(function (global) {
    'use strict';

    let modalRefs = null;
    let briefingAbort = null;

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const trimmed = url.trim();
        if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/')) {
            return trimmed;
        }
        return '#';
    }

    function makeEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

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
        if (briefingAbort) {
            try { briefingAbort.abort(); } catch (_) {}
            briefingAbort = null;
        }
        if (modalRefs) {
            modalRefs.backdrop.hidden = true;
            document.body.style.overflow = '';
        }
    }

    async function openIssuePreviewModal(item) {
        const refs = ensurePreviewModal();
        if (briefingAbort) {
            try { briefingAbort.abort(); } catch (_) {}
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
        briefingAbort = ctrl;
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

    global.JGPortalTrendingModal = {
        ensurePreviewModal,
        renderModalArticles,
        closeIssuePreviewModal,
        openIssuePreviewModal
    };
})(window);
