/**
 * 🧩 JG 통합 스마트 검색 - 확장 스마트 카드 렌더러 (search-smart-cards.js)
 * - 1단계: 개별 주식/ETF, 암호화폐, 세계 시간, 날짜·공휴일·D-Day, 색상 코드, 로또, 어학사전
 * - XSS 방지를 위해 모든 텍스트는 textContent로만 바인딩
 */
(function (global) {
    'use strict';

    const makeEl = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    };

    function formatPrice(val, currency) {
        const num = Number(val);
        if (!Number.isFinite(num)) return '-';
        if (currency === 'USD') {
            return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        }
        return `${Math.round(num).toLocaleString('ko-KR')}원`;
    }

    function formatDeltaClass(num) {
        if (num > 0) return 'is-up';
        if (num < 0) return 'is-down';
        return 'is-flat';
    }

    function renderStockQuote(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', `📈 ${d.marketLabel || '실시간 종목 시세'}`));

        const header = makeEl('div', 'jg-sc-stock-head');
        const titleWrap = makeEl('div', 'jg-sc-min0');
        titleWrap.append(
            makeEl('div', 'jg-sc-title', d.name || d.symbol),
            makeEl('div', 'jg-sc-sub', d.symbol || '')
        );

        const priceWrap = makeEl('div', 'jg-sc-price-wrap');
        const deltaCls = formatDeltaClass(d.changePercent);
        const arrow = d.changePercent > 0 ? '▲' : d.changePercent < 0 ? '▼' : '−';
        const deltaNum = d.currency === 'USD'
            ? Math.abs(Number(d.change || 0)).toFixed(2)
            : Math.round(Math.abs(Number(d.change || 0))).toLocaleString('ko-KR');
        const pctStr = `${d.changePercent > 0 ? '+' : ''}${d.changePercent}%`;

        priceWrap.append(
            makeEl('div', 'jg-sc-price', formatPrice(d.price, d.currency)),
            makeEl('div', `jg-sc-delta ${deltaCls}`, `${arrow} ${deltaNum} (${pctStr})`)
        );
        header.append(titleWrap, priceWrap);
        card.appendChild(header);

        if (d.myHolding) {
            const h = d.myHolding;
            const holdBox = makeEl('div', 'jg-sc-holding-box');
            const hHead = makeEl('div', 'jg-sc-holding-head');
            hHead.append(
                makeEl('span', 'jg-sc-holding-label', '💰 내 자산 보유 현황'),
                makeEl('span', `jg-sc-delta ${formatDeltaClass(h.returnPercent)}`, `${h.returnPercent > 0 ? '+' : ''}${h.returnPercent}%`)
            );
            const hGrid = makeEl('div', 'jg-sc-kv-grid');
            const pairs = [
                ['보유 수량', `${h.quantity}주`],
                ['평균 단가', formatPrice(h.avgPrice, h.currency)],
                ['평가 금액', `${Number(h.evalKrw || 0).toLocaleString('ko-KR')}원`],
                ['평가 손익', `${h.profitKrw > 0 ? '+' : ''}${Number(h.profitKrw || 0).toLocaleString('ko-KR')}원`]
            ];
            pairs.forEach(([k, v]) => {
                const cell = makeEl('div', 'jg-sc-kv-item');
                cell.append(makeEl('span', 'jg-sc-k', k), makeEl('strong', 'jg-sc-v', v));
                hGrid.appendChild(cell);
            });
            const link = makeEl('a', 'jg-sc-action-link', '자산 대시보드에서 자세히 보기 →');
            link.href = 'https://asset.j-jg.cc';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            holdBox.append(hHead, hGrid, link);
            card.appendChild(holdBox);
        }

        mount.appendChild(card);
    }

    function renderCryptoQuote(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', `🪙 암호화폐 시세 · ${d.source || '업비트'}`));

        const header = makeEl('div', 'jg-sc-stock-head');
        const titleWrap = makeEl('div', 'jg-sc-min0');
        titleWrap.append(
            makeEl('div', 'jg-sc-title', `${d.name} (${d.symbol})`),
            makeEl('div', 'jg-sc-sub', d.market)
        );
        const priceWrap = makeEl('div', 'jg-sc-price-wrap');
        const deltaCls = formatDeltaClass(d.changePercent);
        const arrow = d.changePercent > 0 ? '▲' : d.changePercent < 0 ? '▼' : '−';
        priceWrap.append(
            makeEl('div', 'jg-sc-price', `${Number(d.price).toLocaleString('ko-KR')}원`),
            makeEl('div', `jg-sc-delta ${deltaCls}`, `${arrow} ${Math.round(Math.abs(d.changePrice || 0)).toLocaleString('ko-KR')}원 (${d.changePercent > 0 ? '+' : ''}${d.changePercent}%)`)
        );
        header.append(titleWrap, priceWrap);
        card.appendChild(header);

        const grid = makeEl('div', 'jg-sc-kv-grid');
        const volEok = d.accTradePrice24h ? `${Math.round(d.accTradePrice24h / 100000000).toLocaleString('ko-KR')}억원` : '-';
        [
            ['24시간 고가', `${Number(d.highPrice || 0).toLocaleString('ko-KR')}원`],
            ['24시간 저가', `${Number(d.lowPrice || 0).toLocaleString('ko-KR')}원`],
            ['24시간 거래대금', volEok]
        ].forEach(([k, v]) => {
            const cell = makeEl('div', 'jg-sc-kv-item');
            cell.append(makeEl('span', 'jg-sc-k', k), makeEl('strong', 'jg-sc-v', v));
            grid.appendChild(cell);
        });
        card.appendChild(grid);
        mount.appendChild(card);
    }

    function renderWorldTime(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', `🕒 세계 시간 · ${d.city}`));
        card.appendChild(makeEl('div', 'jg-sc-big-value', d.localTime));
        card.appendChild(makeEl('div', 'jg-sc-sub', `${d.localDate} · ${d.timeZone}`));
        const pillRow = makeEl('div', 'jg-sc-pill-row');
        pillRow.append(
            makeEl('span', 'jg-sc-pill', d.diffLabel),
            makeEl('span', 'jg-sc-pill is-muted', `서울 현재 ${d.seoulTime}`)
        );
        card.appendChild(pillRow);
        mount.appendChild(card);
    }

    function renderDateCalc(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', d.mode === 'holidays' ? '📅 대한민국 공휴일' : '📆 날짜 · 디데이 계산'));
        const head = makeEl('div', 'jg-sc-stock-head');
        const left = makeEl('div', 'jg-sc-min0');
        left.append(
            makeEl('div', 'jg-sc-sub', d.title || ''),
            makeEl('div', 'jg-sc-big-value', d.highlight || '')
        );
        head.appendChild(left);
        if (d.badge) head.appendChild(makeEl('span', 'jg-sc-dday-badge', d.badge));
        card.appendChild(head);

        if (d.subtitle) card.appendChild(makeEl('div', 'jg-sc-sub', d.subtitle));

        if (Array.isArray(d.items) && d.items.length > 0) {
            const list = makeEl('div', 'jg-sc-holiday-list');
            d.items.forEach((it) => {
                const row = makeEl('div', 'jg-sc-holiday-row');
                row.append(
                    makeEl('span', 'jg-sc-holiday-name', it.name),
                    makeEl('span', 'jg-sc-holiday-date', it.dateKo),
                    makeEl('span', 'jg-sc-pill', it.dday)
                );
                list.appendChild(row);
            });
            card.appendChild(list);
        }
        mount.appendChild(card);
    }

    function renderColorCode(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', '🎨 색상 코드 변환'));
        const row = makeEl('div', 'jg-sc-color-row');
        const swatch = makeEl('div', 'jg-sc-color-swatch');
        swatch.style.backgroundColor = d.hex;
        const info = makeEl('div', 'jg-sc-kv-grid');
        [['HEX', d.hex], ['RGB', d.rgb], ['HSL', d.hsl]].forEach(([k, v]) => {
            const cell = makeEl('div', 'jg-sc-kv-item');
            cell.append(makeEl('span', 'jg-sc-k', k), makeEl('strong', 'jg-sc-v', v));
            info.appendChild(cell);
        });
        row.append(swatch, info);
        card.appendChild(row);
        mount.appendChild(card);
    }

    function getLottoBallClass(num) {
        if (num <= 10) return 'b-yellow';
        if (num <= 20) return 'b-blue';
        if (num <= 30) return 'b-red';
        if (num <= 40) return 'b-gray';
        return 'b-green';
    }

    function renderLotto(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', `🎱 로또 6/45 · 제 ${d.round}회 (${d.date})`));
        const balls = makeEl('div', 'jg-sc-lotto-row');
        (d.numbers || []).forEach((n) => {
            balls.appendChild(makeEl('span', `jg-sc-lotto-ball ${getLottoBallClass(n)}`, String(n)));
        });
        balls.appendChild(makeEl('span', 'jg-sc-lotto-plus', '+'));
        balls.appendChild(makeEl('span', `jg-sc-lotto-ball ${getLottoBallClass(d.bonus)}`, String(d.bonus)));
        card.appendChild(balls);

        if (d.firstWinAmount > 0) {
            const eok = (d.firstWinAmount / 100000000).toFixed(1);
            card.appendChild(makeEl('div', 'jg-sc-sub', `1등 당첨금 약 ${eok}억원 · 당첨 ${d.firstWinners}명`));
        }
        mount.appendChild(card);
    }

    function renderDictionary(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card');
        card.appendChild(makeEl('span', 'jg-smart-badge', d.direction === 'en2ko' ? '📖 빠른 영한 사전' : '📖 빠른 한영 번역'));
        const wordLine = makeEl('div', 'jg-sc-dict-head');
        wordLine.appendChild(makeEl('div', 'jg-sc-title', d.word));
        if (d.phonetic) wordLine.appendChild(makeEl('span', 'jg-sc-pill is-muted', d.phonetic));
        card.appendChild(wordLine);
        if (d.translated) {
            card.appendChild(makeEl('div', 'jg-sc-big-value', d.translated));
        }
        if (Array.isArray(d.definitions) && d.definitions.length > 0) {
            const defs = makeEl('div', 'jg-sc-dict-defs');
            d.definitions.forEach((def) => {
                const item = makeEl('div', 'jg-sc-dict-item');
                if (def.pos) item.appendChild(makeEl('span', 'jg-sc-pill', def.pos));
                item.appendChild(makeEl('span', '', def.text));
                defs.appendChild(item);
            });
            card.appendChild(defs);
        }
        mount.appendChild(card);
    }

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const t = url.trim();
        return (t.startsWith('/') || t.startsWith('https://') || t.startsWith('http://')) ? t : '#';
    }

    function renderPersonalHealth(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card jg-sc-personal');
        card.appendChild(makeEl('span', 'jg-smart-badge', `💊 ${d.title || '내 건강 · 복약 · 병원'}`));

        if (Array.isArray(d.meds) && d.meds.length > 0) {
            card.appendChild(makeEl('div', 'jg-sc-sec-title', '복용 중인 약'));
            const list = makeEl('div', 'jg-sc-holiday-list');
            d.meds.forEach((m) => {
                const row = makeEl('div', 'jg-sc-holiday-row');
                const remainTxt = m.remain !== null && m.remain !== undefined ? `잔여 ${m.remain}회` : '복용 중';
                row.append(
                    makeEl('span', 'jg-sc-holiday-name', `${m.name}${m.target ? ` (${m.target})` : ''}`),
                    makeEl('span', 'jg-sc-holiday-date', m.note || ''),
                    makeEl('span', 'jg-sc-pill', remainTxt)
                );
                list.appendChild(row);
            });
            card.appendChild(list);
        }

        if (Array.isArray(d.visits) && d.visits.length > 0) {
            card.appendChild(makeEl('div', 'jg-sc-sec-title', '다가오는 병원 일정'));
            const list = makeEl('div', 'jg-sc-holiday-list');
            d.visits.forEach((v) => {
                const row = makeEl('div', 'jg-sc-holiday-row');
                row.append(
                    makeEl('span', 'jg-sc-holiday-name', `${v.hospital}${v.dept ? ` · ${v.dept}` : ''}`),
                    makeEl('span', 'jg-sc-pill', v.date || '')
                );
                list.appendChild(row);
            });
            card.appendChild(list);
        }

        if (Array.isArray(d.recentBp) && d.recentBp.length > 0) {
            card.appendChild(makeEl('div', 'jg-sc-sec-title', '최근 혈압 기록'));
            const grid = makeEl('div', 'jg-sc-kv-grid');
            d.recentBp.forEach((b) => {
                const cell = makeEl('div', 'jg-sc-kv-item');
                cell.append(
                    makeEl('span', 'jg-sc-k', b.at || ''),
                    makeEl('strong', 'jg-sc-v', `${b.sys}/${b.dia} mmHg${b.pulse ? ` · 맥박 ${b.pulse}` : ''}`)
                );
                grid.appendChild(cell);
            });
            card.appendChild(grid);
        }

        const link = makeEl('a', 'jg-sc-action-link', '건강 · 혈압 관리에서 자세히 보기 →');
        link.href = safeHref(d.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.appendChild(link);
        mount.appendChild(card);
    }

    function renderPersonalSchedule(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card jg-sc-personal');
        card.appendChild(makeEl('span', 'jg-smart-badge', `📅 ${d.title || '다가오는 일정'}`));
        if (d.rangeLabel) card.appendChild(makeEl('div', 'jg-sc-sub', d.rangeLabel));

        const list = makeEl('div', 'jg-sc-holiday-list');
        (d.items || []).forEach((it) => {
            const row = makeEl('a', 'jg-sc-holiday-row jg-sc-row-link');
            row.href = safeHref(it.url);
            row.append(
                makeEl('span', 'jg-sc-pill is-muted', it.category || '일정'),
                makeEl('span', 'jg-sc-holiday-name', it.title || ''),
                makeEl('span', 'jg-sc-holiday-date', `${it.date}${it.time ? ` ${it.time}` : ''}`)
            );
            list.appendChild(row);
        });
        card.appendChild(list);

        const link = makeEl('a', 'jg-sc-action-link', '스마트 캘린더 열기 →');
        link.href = safeHref(d.url);
        card.appendChild(link);
        mount.appendChild(card);
    }

    function renderPersonalMemo(mount, d) {
        const card = makeEl('div', 'jg-smart-card jg-sc-card jg-sc-personal');
        card.appendChild(makeEl('span', 'jg-smart-badge', `📝 ${d.title || '내 메모 · 가족 위키'}`));

        const list = makeEl('div', 'jg-sc-holiday-list');
        (d.items || []).forEach((it) => {
            const row = makeEl('a', 'jg-sc-memo-row jg-sc-row-link');
            row.href = safeHref(it.url);
            if (it.url && it.url.startsWith('https://')) {
                row.target = '_blank';
                row.rel = 'noopener noreferrer';
            }
            const top = makeEl('div', 'jg-sc-memo-top');
            top.append(
                makeEl('span', 'jg-sc-holiday-name', `${it.pinned ? '📌 ' : ''}${it.title}`),
                makeEl('span', 'jg-sc-pill is-muted', it.category || '')
            );
            row.appendChild(top);
            if (it.preview) row.appendChild(makeEl('div', 'jg-sc-sub', it.preview));
            list.appendChild(row);
        });
        card.appendChild(list);

        const link = makeEl('a', 'jg-sc-action-link', '전체 보기 →');
        link.href = safeHref(d.url);
        if (d.url && d.url.startsWith('https://')) {
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
        }
        card.appendChild(link);
        mount.appendChild(card);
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

    function renderKnowledgeCard(mount, cardData, meta = {}) {
        if (!mount || !cardData) return;
        mount.replaceChildren();

        const category = String(cardData.category || 'concept');
        const card = makeEl('section', `jg-smart-card jg-sc-card jg-sc-knowledge is-cat-${category}`);
        const badgeRow = makeEl('div', 'jg-sc-know-top');
        badgeRow.appendChild(makeEl('span', 'jg-smart-badge', cardData.badge || '📚 지식 패널'));
        const metaRight = makeEl('div', 'jg-sc-know-meta');
        if (meta.cached) {
            metaRight.appendChild(makeEl('span', 'jg-sc-pill is-muted', '저장됨'));
        }
        const refreshBtn = makeEl('button', 'jg-sc-refresh-btn', '🔄 갱신');
        refreshBtn.type = 'button';
        refreshBtn.title = cardData.model ? `최신 검색 자료로 다시 정리 (${cardData.model})` : '최신 검색 자료로 다시 정리';
        refreshBtn.addEventListener('click', async () => {
            refreshBtn.disabled = true;
            refreshBtn.textContent = '갱신 중...';
            const ok = await loadKnowledgeCardAsync(mount, meta.query || cardData.title, { refresh: true });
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
            const isRecipe = category === 'recipe';
            const listEl = makeEl(isRecipe ? 'ol' : 'ul', isRecipe ? 'jg-sc-know-steps' : 'jg-sc-know-bullets');
            const initialLimit = 2;
            const hiddenItems = [];
            cardData.bullets.forEach((b, idx) => {
                const li = makeEl('li', isRecipe ? 'jg-sc-know-step' : '');
                if (isRecipe) {
                    li.append(makeEl('span', 'jg-sc-know-step-num', String(idx + 1)), makeEl('span', 'jg-sc-know-step-txt', b));
                } else {
                    li.textContent = b;
                }
                if (idx >= initialLimit) {
                    li.hidden = true;
                    hiddenItems.push(li);
                }
                listEl.appendChild(li);
            });
            card.appendChild(listEl);

            if (hiddenItems.length > 0) {
                let expanded = false;
                const moreBtn = makeEl('button', 'jg-sc-know-more-btn', `더보기 (+${hiddenItems.length})`);
                moreBtn.type = 'button';
                moreBtn.addEventListener('click', () => {
                    expanded = !expanded;
                    hiddenItems.forEach((el) => { el.hidden = !expanded; });
                    moreBtn.textContent = expanded ? '접기' : `더보기 (+${hiddenItems.length})`;
                });
                card.appendChild(moreBtn);
            }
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
                if (isOfficial && lk.domain) {
                    a.appendChild(makeEl('span', 'jg-sc-know-link-domain', lk.domain));
                }
                a.appendChild(makeEl('span', 'jg-sc-know-link-arrow', '↗'));
                if (lk.title) a.title = lk.title;
                linkBar.appendChild(a);
            });
            card.appendChild(linkBar);
        }

        if (cardData.caution) {
            card.appendChild(makeEl('div', 'jg-sc-know-caution', cardData.caution));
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
                renderKnowledgeCard(mount, data.card, { cached: Boolean(data.cached), query: q });
                return true;
            }
            return false;
        } catch (_) {
            return false;
        }
    }

    function render(mount, widget) {
        if (!mount || !widget || !widget.data) return false;
        const handlers = {
            stockQuote: renderStockQuote,
            cryptoQuote: renderCryptoQuote,
            worldTime: renderWorldTime,
            dateCalc: renderDateCalc,
            colorCode: renderColorCode,
            lotto: renderLotto,
            dictionary: renderDictionary,
            personalHealth: renderPersonalHealth,
            personalSchedule: renderPersonalSchedule,
            personalMemo: renderPersonalMemo
        };
        const fn = handlers[widget.type];
        if (!fn) return false;
        fn(mount, widget.data);
        return true;
    }

    global.JGSearchSmartCards = { render, renderKnowledgeCard, loadKnowledgeCardAsync };
})(window);
