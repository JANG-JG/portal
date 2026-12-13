/**
 * 🧠 JG 통합 스마트 검색 - 스마트 지식 카드 v2 렌더러 (search-knowledge-card.js)
 * - 인물 · 작품 · 레시피(재료+단계) · 비교표(시맨틱 대조표) · 의약 · 백과 카드
 * - 출처·기준시점 표기, 네이티브 <details> 더 보기, 클릭형 후속 탐색 칩 지원
 * - 모든 텍스트는 textContent로 안전 렌더링 (XSS 방어)
 */
(function (global) {
    'use strict';

    function makeEl(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined && text !== null) el.textContent = String(text);
        return el;
    }

    function safeHref(url) {
        const raw = String(url || '').trim();
        if (!raw) return '#';
        if (raw.startsWith('/') || raw.startsWith('https://') || raw.startsWith('http://')) return raw;
        return '#';
    }

    function openKnowledgeImageLightbox(src, alt, link) {
        const safeSrc = safeHref(src);
        if (!safeSrc || safeSrc === '#') return;
        let dlg = document.getElementById('jgKnowledgeImgDialog');
        if (!dlg) {
            dlg = document.createElement('dialog');
            dlg.id = 'jgKnowledgeImgDialog';
            dlg.className = 'jg-sc-img-dialog';
            dlg.addEventListener('click', (e) => {
                if (e.target === dlg) dlg.close();
            });
            document.body.appendChild(dlg);
        }
        dlg.replaceChildren();
        const box = makeEl('div', 'jg-sc-img-dialog-box');
        const head = makeEl('div', 'jg-sc-img-dialog-head');
        head.appendChild(makeEl('span', 'jg-sc-img-dialog-title', alt || '관련 이미지'));
        const closeBtn = makeEl('button', 'jg-sc-refresh-btn', '닫기');
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', () => dlg.close());
        head.appendChild(closeBtn);
        box.appendChild(head);

        const img = document.createElement('img');
        img.src = safeSrc;
        img.alt = alt || '관련 이미지';
        img.referrerPolicy = 'no-referrer';
        img.className = 'jg-sc-img-dialog-img';
        box.appendChild(img);

        const safeLink = safeHref(link);
        if (safeLink && safeLink !== '#') {
            const foot = makeEl('div', 'jg-sc-img-dialog-foot');
            const a = makeEl('a', 'jg-sc-refresh-btn', '원본 페이지 보기 ↗');
            a.href = safeLink;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            foot.appendChild(a);
            box.appendChild(foot);
        }

        dlg.appendChild(box);
        if (typeof dlg.showModal === 'function') {
            dlg.showModal();
        } else {
            window.open(safeSrc, '_blank', 'noopener,noreferrer');
        }
    }

    function deriveKnowledgeTags(cardData) {
        if (Array.isArray(cardData.tags) && cardData.tags.length > 0) {
            return cardData.tags.slice(0, 3);
        }
        const derived = [];
        if (cardData.subtitle) {
            cardData.subtitle.split(/[·,/|]/).map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 16).forEach((s) => {
                if (derived.length < 3 && !derived.includes(s)) derived.push(s);
            });
        }
        if (derived.length < 2 && Array.isArray(cardData.facts)) {
            cardData.facts.slice(0, 2).forEach((f) => {
                const v = String(f?.value || '').trim();
                if (v && v.length <= 14 && !derived.includes(v)) derived.push(v);
            });
        }
        return derived.slice(0, 3);
    }

    function renderCompareTable(compareTable) {
        if (!compareTable || !Array.isArray(compareTable.headers) || !Array.isArray(compareTable.rows)) return null;
        if (compareTable.headers.length < 3 || compareTable.rows.length === 0) return null;

        const wrap = makeEl('div', 'jg-sc-compare-wrap');
        wrap.tabIndex = 0;
        wrap.setAttribute('role', 'region');
        wrap.setAttribute('aria-label', '항목별 비교표');

        const table = makeEl('table', 'jg-sc-compare-table');
        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        compareTable.headers.forEach((h) => {
            const th = makeEl('th', '', h);
            th.scope = 'col';
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        compareTable.rows.forEach((rowCells) => {
            const tr = document.createElement('tr');
            rowCells.forEach((cell, idx) => {
                if (idx === 0) {
                    const th = makeEl('th', '', cell);
                    th.scope = 'row';
                    tr.appendChild(th);
                } else {
                    tr.appendChild(makeEl('td', '', cell));
                }
            });
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrap.appendChild(table);
        return wrap;
    }

    function renderBulletsSection(bullets, isRecipe) {
        const frag = document.createDocumentFragment();
        const initialLimit = 3;
        const primary = bullets.slice(0, initialLimit);
        const rest = bullets.slice(initialLimit);

        const buildList = (items, offset) => {
            const listEl = makeEl(isRecipe ? 'ol' : 'ul', isRecipe ? 'jg-sc-know-steps' : 'jg-sc-know-bullets');
            items.forEach((b, idx) => {
                const li = makeEl('li', isRecipe ? 'jg-sc-know-step' : '');
                if (isRecipe) {
                    li.append(makeEl('span', 'jg-sc-know-step-num', String(offset + idx + 1)), makeEl('span', 'jg-sc-know-step-txt', b));
                } else {
                    li.textContent = b;
                }
                listEl.appendChild(li);
            });
            return listEl;
        };

        frag.appendChild(buildList(primary, 0));

        if (rest.length > 0) {
            const details = makeEl('details', 'jg-sc-know-more');
            const summary = makeEl('summary', 'jg-sc-know-more-summary', isRecipe ? `나머지 조리 순서 보기 (+${rest.length})` : `상세 포인트 더 보기 (+${rest.length})`);
            details.appendChild(summary);
            details.appendChild(buildList(rest, initialLimit));
            frag.appendChild(details);
        }
        return frag;
    }

    function renderKnowledgeCard(mount, cardData, meta = {}) {
        if (!mount || !cardData) return;
        mount.replaceChildren();

        const category = String(cardData.category || 'concept');
        const card = makeEl('section', `jg-smart-card jg-sc-card jg-sc-knowledge is-cat-${category}`);

        const badgeRow = makeEl('div', 'jg-sc-know-top');
        badgeRow.appendChild(makeEl('span', 'jg-smart-badge', cardData.badge || '📚 지식 패널'));
        const metaRight = makeEl('div', 'jg-sc-know-meta');
        if (meta.cached) metaRight.appendChild(makeEl('span', 'jg-sc-pill is-muted', '저장됨'));

        const refreshBtn = makeEl('button', 'jg-sc-refresh-btn', '🔄 갱신');
        refreshBtn.type = 'button';
        refreshBtn.title = cardData.model ? `최신 검색 자료로 다시 정리 (${cardData.model})` : '최신 검색 자료로 다시 정리';
        refreshBtn.addEventListener('click', async () => {
            refreshBtn.disabled = true;
            refreshBtn.textContent = '갱신 중...';
            const ok = await loadKnowledgeCardAsync(mount, meta.query || cardData.title, {
                refresh: true,
                onSelectQuery: meta.onSelectQuery
            });
            if (!ok && refreshBtn.isConnected) {
                refreshBtn.textContent = '갱신 실패';
                setTimeout(() => {
                    if (!refreshBtn.isConnected) return;
                    refreshBtn.textContent = '🔄 갱신';
                    refreshBtn.disabled = false;
                }, 2500);
            }
        });
        metaRight.appendChild(refreshBtn);
        badgeRow.appendChild(metaRight);
        card.appendChild(badgeRow);

        const head = makeEl('div', 'jg-sc-know-head');
        const textCol = makeEl('div', 'jg-sc-min0');
        textCol.appendChild(makeEl('div', 'jg-sc-know-title', cardData.title || ''));
        if (cardData.subtitle) textCol.appendChild(makeEl('div', 'jg-sc-sub', cardData.subtitle));

        const tags = deriveKnowledgeTags(cardData);
        if (tags.length > 0) {
            const tagRow = makeEl('div', 'jg-sc-know-tags');
            tags.forEach((t) => tagRow.appendChild(makeEl('span', 'jg-sc-know-tag', t)));
            textCol.appendChild(tagRow);
        }
        head.appendChild(textCol);

        if (cardData.thumbnail) {
            const thumbBtn = makeEl('button', 'jg-sc-know-thumb');
            thumbBtn.type = 'button';
            thumbBtn.title = '대표 이미지 크게 보기';
            const img = document.createElement('img');
            img.src = safeHref(cardData.thumbnail);
            img.alt = cardData.title || '대표 이미지';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.onerror = () => { thumbBtn.style.display = 'none'; };
            thumbBtn.addEventListener('click', () => openKnowledgeImageLightbox(cardData.thumbnail, cardData.title, ''));
            thumbBtn.appendChild(img);
            head.appendChild(thumbBtn);
        }
        card.appendChild(head);

        if (cardData.summary) {
            card.appendChild(makeEl('p', 'jg-sc-know-summary', cardData.summary));
        }

        if (category === 'compare' && cardData.compareTable) {
            const tableEl = renderCompareTable(cardData.compareTable);
            if (tableEl) card.appendChild(tableEl);
        }

        if (category === 'recipe' && Array.isArray(cardData.ingredients) && cardData.ingredients.length > 0) {
            const ingBox = makeEl('div', 'jg-sc-know-ingredients');
            ingBox.appendChild(makeEl('span', 'jg-sc-know-ing-label', '🧂 주요 재료'));
            const ingList = makeEl('div', 'jg-sc-know-ing-list');
            cardData.ingredients.slice(0, 10).forEach((item) => {
                ingList.appendChild(makeEl('span', 'jg-sc-know-ing-chip', item));
            });
            ingBox.appendChild(ingList);
            card.appendChild(ingBox);
        }

        if (Array.isArray(cardData.facts) && cardData.facts.length > 0) {
            const specGrid = makeEl('div', category === 'compare' ? 'jg-sc-know-specs is-compare' : 'jg-sc-know-specs');
            cardData.facts.forEach((f) => {
                const row = makeEl('div', 'jg-sc-know-spec');
                row.append(makeEl('span', 'jg-sc-know-spec-k', f.label), makeEl('strong', 'jg-sc-know-spec-v', f.value));
                specGrid.appendChild(row);
            });
            card.appendChild(specGrid);
        }

        const relatedImages = Array.isArray(cardData.images) ? cardData.images.filter((im) => im && im.thumb) : [];
        if (relatedImages.length > 0) {
            const gallery = makeEl('div', 'jg-sc-know-gallery');
            relatedImages.slice(0, 4).forEach((im) => {
                const itemBtn = makeEl('button', 'jg-sc-know-gal-item');
                itemBtn.type = 'button';
                itemBtn.title = im.alt || '관련 이미지 크게 보기';
                const img = document.createElement('img');
                img.src = safeHref(im.thumb);
                img.alt = im.alt || cardData.title || '관련 이미지';
                img.loading = 'lazy';
                img.referrerPolicy = 'no-referrer';
                img.onerror = () => { itemBtn.style.display = 'none'; };
                itemBtn.addEventListener('click', () => openKnowledgeImageLightbox(im.full || im.thumb, im.alt || cardData.title, im.link));
                itemBtn.appendChild(img);
                gallery.appendChild(itemBtn);
            });
            card.appendChild(gallery);
        }

        if (Array.isArray(cardData.bullets) && cardData.bullets.length > 0) {
            card.appendChild(renderBulletsSection(cardData.bullets, category === 'recipe'));
        }

        const cardLinks = Array.isArray(cardData.links)
            ? cardData.links.filter((lk) => lk && safeHref(lk.url) !== '#')
            : [];
        if (cardLinks.length > 0) {
            const linkBar = makeEl('div', 'jg-sc-know-links');
            cardLinks.slice(0, 3).forEach((lk) => {
                const isOfficial = lk.kind === 'official';
                const a = makeEl('a', isOfficial ? 'jg-sc-know-link is-official' : 'jg-sc-know-link');
                a.href = safeHref(lk.url);
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                const icon = isOfficial ? '🌐' : (lk.kind === 'wiki' ? '📖' : (lk.kind === 'encyc' ? '📘' : '🔗'));
                const labelText = isOfficial ? '공식 사이트 바로가기' : (lk.label || '관련 사이트');
                a.appendChild(makeEl('span', 'jg-sc-know-link-label', `${icon} ${labelText}`));
                if ((isOfficial || lk.kind === 'related') && lk.domain) a.appendChild(makeEl('span', 'jg-sc-know-link-domain', lk.domain));
                a.appendChild(makeEl('span', 'jg-sc-know-link-arrow', '↗'));
                if (lk.title) a.title = lk.title;
                linkBar.appendChild(a);
            });
            card.appendChild(linkBar);
        }

        const followUps = Array.isArray(cardData.followUps) ? cardData.followUps.filter(Boolean).slice(0, 3) : [];
        if (followUps.length > 0 && typeof meta.onSelectQuery === 'function') {
            const fuWrap = makeEl('div', 'jg-sc-know-followups');
            fuWrap.appendChild(makeEl('span', 'jg-sc-know-fu-label', '이어서 찾아보기'));
            const fuList = makeEl('div', 'jg-sc-know-fu-list');
            followUps.forEach((fq) => {
                const btn = makeEl('button', 'jg-sc-know-fu-chip', fq);
                btn.type = 'button';
                btn.addEventListener('click', () => meta.onSelectQuery(fq));
                fuList.appendChild(btn);
            });
            fuWrap.appendChild(fuList);
            card.appendChild(fuWrap);
        }

        if (cardData.caution) {
            card.appendChild(makeEl('div', 'jg-sc-know-caution', cardData.caution));
        }

        const sources = Array.isArray(cardData.sources) ? cardData.sources.filter(Boolean) : [];
        if (sources.length > 0 || cardData.asOf) {
            const foot = makeEl('div', 'jg-sc-know-source-bar');
            const parts = [];
            if (sources.length > 0) parts.push(`참고: ${sources.join(' · ')}`);
            if (cardData.asOf) parts.push(cardData.asOf);
            foot.textContent = parts.join(' · ');
            card.appendChild(foot);
        }

        mount.appendChild(card);
    }

    let knowledgeAbort = null;
    async function loadKnowledgeCardAsync(mount, query, opts = {}) {
        if (!mount) return false;
        if (knowledgeAbort) {
            try { knowledgeAbort.abort(); } catch (_) {}
        }
        if (!opts.refresh) mount.replaceChildren();
        const q = String(query || '').trim();
        if (!q || q.length < 2) return false;

        knowledgeAbort = new AbortController();
        const myController = knowledgeAbort;
        try {
            const res = await fetch('/api/search/knowledge-card', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                signal: myController.signal,
                body: JSON.stringify({ query: q, refresh: Boolean(opts.refresh) })
            });
            if (!res.ok || myController.signal.aborted) return false;
            const data = await res.json();
            if (myController.signal.aborted) return false;
            if (data && data.eligible && data.card) {
                renderKnowledgeCard(mount, data.card, {
                    cached: Boolean(data.cached),
                    query: q,
                    onSelectQuery: opts.onSelectQuery
                });
                return true;
            }
            return false;
        } catch (_) {
            return false;
        }
    }

    global.JGSearchSmartCards = Object.assign(global.JGSearchSmartCards || {}, {
        renderKnowledgeCard,
        loadKnowledgeCardAsync
    });
})(window);
