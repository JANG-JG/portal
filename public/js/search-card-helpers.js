/**
 * 🧩 JG 통합 스마트 검색 - 에디토리얼 결과 카드·출처 파비콘·하이라이트·페이지네이션 헬퍼 (search-card-helpers.js)
 * - 모든 텍스트 및 키워드 강조(<mark>)를 순수 DOM 노드 분할로 생성하여 XSS 원천 차단
 */
(function (global) {
    'use strict';

    const SITE_NAME_MAP = {
        'namu.wiki': '나무위키',
        'ko.wikipedia.org': '위키백과',
        'en.wikipedia.org': 'Wikipedia',
        'blog.naver.com': '네이버 블로그',
        'm.blog.naver.com': '네이버 블로그',
        'cafe.naver.com': '네이버 카페',
        'terms.naver.com': '네이버 지식백과',
        'kin.naver.com': '네이버 지식iN',
        'news.naver.com': '네이버 뉴스',
        'n.news.naver.com': '네이버 뉴스',
        'brunch.co.kr': '브런치스토리',
        'velog.io': '벨로그',
        'youtube.com': '유튜브',
        'youtu.be': '유튜브',
        'github.com': 'GitHub'
    };

    function makeEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const trimmed = url.trim();
        if (trimmed.startsWith('/') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
            return trimmed;
        }
        return '#';
    }

    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function extractKeywordTokens(query) {
        if (!query || typeof query !== 'string') return [];
        const parts = query
            .trim()
            .split(/\s+/)
            .map((t) => t.trim())
            .filter((t) => t.length >= 1 && !/^[\u3131-\u314E]+$/.test(t));
        const unique = Array.from(new Set(parts)).slice(0, 6);
        unique.sort((a, b) => b.length - a.length);
        return unique;
    }

    function appendHighlightedText(parent, rawText, query, markClass) {
        const text = String(rawText || '');
        if (!text) return;
        const tokens = extractKeywordTokens(query);
        if (!tokens.length) {
            parent.appendChild(document.createTextNode(text));
            return;
        }
        const pattern = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi');
        const chunks = text.split(pattern);
        const lowerSet = new Set(tokens.map((t) => t.toLowerCase()));

        chunks.forEach((chunk) => {
            if (!chunk) return;
            if (lowerSet.has(chunk.toLowerCase())) {
                const mark = document.createElement('mark');
                mark.className = markClass || 'jg-hl';
                mark.textContent = chunk;
                parent.appendChild(mark);
            } else {
                parent.appendChild(document.createTextNode(chunk));
            }
        });
    }

    function resolveSourceInfo(url, sourceLabel, badgeIcon) {
        if (!url || url.startsWith('/')) {
            return {
                isInternal: true,
                badgeIcon: badgeIcon || '🏠',
                siteName: sourceLabel || '우리 사이트',
                crumb: ''
            };
        }

        try {
            const parsed = new URL(url);
            const host = parsed.hostname.replace(/^www\./i, '');
            let siteName = sourceLabel || SITE_NAME_MAP[host] || '';
            if (!siteName) {
                if (host.endsWith('.tistory.com')) siteName = '티스토리';
                else if (host.endsWith('.go.kr')) siteName = '정부·공공기관';
                else siteName = host;
            }

            let crumb = '';
            if (siteName !== host) {
                crumb = host;
            } else {
                const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
                if (seg && seg.length <= 24) {
                    try {
                        crumb = decodeURIComponent(seg);
                    } catch (_) {
                        crumb = seg;
                    }
                }
            }

            return {
                isInternal: false,
                host,
                faviconUrl: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`,
                siteName,
                crumb
            };
        } catch (_) {
            return {
                isInternal: true,
                badgeIcon: badgeIcon || '🌐',
                siteName: sourceLabel || '웹 문서',
                crumb: ''
            };
        }
    }

    const sessionClipMap = new Map();

    function getEffectiveClipped(url, fallback) {
        if (!url) return false;
        if (sessionClipMap.has(url)) return sessionClipMap.get(url);
        return Boolean(fallback);
    }

    function applyClipBtnUI(btn, clipped, busy) {
        btn.setAttribute('aria-pressed', clipped ? 'true' : 'false');
        btn.classList.toggle('is-clipped', Boolean(clipped));
        btn.disabled = Boolean(busy);
        btn.textContent = busy ? '⏳ 저장 중' : (clipped ? '✅ 보관됨' : '📌 보관');
        btn.title = clipped ? '클릭하여 내 서버 보관함에서 삭제' : '내 서버 보관함(검색 아카이브)에 본문·이미지 저장';
    }

    async function toggleClipItem(clipMeta, btn) {
        if (!clipMeta || !clipMeta.url || !btn || btn.disabled) return;
        const url = String(clipMeta.url).trim();
        const wasClipped = btn.getAttribute('aria-pressed') === 'true';
        applyClipBtnUI(btn, wasClipped, true);
        try {
            if (wasClipped) {
                const res = await fetch(`/api/search/clips?url=${encodeURIComponent(url)}`, {
                    method: 'DELETE',
                    credentials: 'include'
                });
                if (!res.ok && res.status !== 404) throw new Error('DEL_FAIL');
                sessionClipMap.set(url, false);
                applyClipBtnUI(btn, false, false);
                if (typeof clipMeta.onToggle === 'function') clipMeta.onToggle(false);
            } else {
                const res = await fetch('/api/search/clips', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        url,
                        title: clipMeta.title || '',
                        snippet: clipMeta.snippet || '',
                        thumbnail: clipMeta.thumbnail || null,
                        siteName: clipMeta.siteName || '',
                        category: clipMeta.category || 'web'
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) throw new Error(data.message || 'SAVE_FAIL');
                sessionClipMap.set(url, true);
                applyClipBtnUI(btn, true, false);
                if (typeof clipMeta.onToggle === 'function') clipMeta.onToggle(true);
            }
        } catch (_) {
            applyClipBtnUI(btn, wasClipped, false);
        }
    }

    function createClipButton(clipMeta) {
        const btn = makeEl('button', 'jg-clip-btn');
        btn.type = 'button';
        const initial = getEffectiveClipped(clipMeta.url, clipMeta.clipped);
        applyClipBtnUI(btn, initial, false);
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleClipItem(clipMeta, btn);
        });
        return btn;
    }

    function normalizeCardImages(info) {
        const list = [];
        const seen = new Set();
        const pushImg = (entry) => {
            if (!entry) return;
            const rawUrl = typeof entry === 'string' ? entry : (entry.thumbnail || entry.imageUrl || entry.url);
            const safe = safeHref(rawUrl);
            if (!safe || safe === '#' || seen.has(safe)) return;
            seen.add(safe);
            list.push({
                thumbnail: safe,
                imageUrl: typeof entry === 'object' && entry.imageUrl ? safeHref(entry.imageUrl) : safe,
                alt: (typeof entry === 'object' && entry.alt) ? entry.alt : ''
            });
        };
        if (info.thumbnail) pushImg(info.thumbnail);
        if (Array.isArray(info.images)) info.images.forEach(pushImg);
        return list.slice(0, 8);
    }

    function openCardLightbox(images, startIndex, info) {
        const M = global.JGSearchMediaModal;
        if (M && typeof M.openLightbox === 'function') {
            const modalItems = images.map((img, i) => ({
                title: info.title || '검색 이미지',
                siteName: info.source || '',
                docUrl: info.url || '',
                thumbnail: img.thumbnail,
                imageUrl: img.imageUrl || img.thumbnail,
                alt: img.alt || `${info.title || '이미지'} ${i + 1}`
            }));
            M.openLightbox(modalItems, startIndex);
            return;
        }
        const target = images[startIndex]?.imageUrl || images[startIndex]?.thumbnail || info.url;
        if (target && target !== '#') window.open(safeHref(target), '_blank', 'noopener');
    }

    function createCardMediaSection(images, info) {
        if (!Array.isArray(images) || images.length === 0) return null;

        if (images.length === 1) {
            const wrap = makeEl('div', 'jg-card-media-wrap jg-card-media-single');
            const btn = makeEl('button', 'jg-card-media-btn');
            btn.type = 'button';
            btn.setAttribute('aria-label', `${info.title || '검색 결과'} 사진 크게 보기`);
            const img = makeEl('img', 'jg-card-media-img');
            img.src = images[0].thumbnail;
            img.alt = images[0].alt || info.title || '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => wrap.remove());
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openCardLightbox(images, 0, info);
            });
            btn.appendChild(img);
            wrap.appendChild(btn);
            return wrap;
        }

        const carousel = makeEl('section', 'jg-card-media-wrap jg-card-media-carousel');
        carousel.setAttribute('aria-roledescription', 'carousel');
        carousel.setAttribute('aria-label', `${info.title || '검색 결과'} 사진 목록`);

        const controls = makeEl('div', 'jg-card-carousel-controls');
        const prevBtn = makeEl('button', 'jg-card-carousel-btn is-prev', '‹');
        prevBtn.type = 'button';
        prevBtn.dataset.direction = 'previous';
        prevBtn.setAttribute('aria-label', '이전 사진');

        const nextBtn = makeEl('button', 'jg-card-carousel-btn is-next', '›');
        nextBtn.type = 'button';
        nextBtn.dataset.direction = 'next';
        nextBtn.setAttribute('aria-label', '다음 사진');

        const countBadge = makeEl('span', 'jg-card-media-badge', `사진 ${images.length}장`);
        controls.append(prevBtn, nextBtn);

        const track = makeEl('div', 'jg-card-media-track');
        track.tabIndex = 0;
        track.setAttribute('role', 'group');
        track.setAttribute('aria-label', '좌우로 넘겨볼 수 있는 사진 목록');

        const statusEl = makeEl('p', 'jg-visually-hidden');
        statusEl.setAttribute('role', 'status');
        statusEl.setAttribute('aria-live', 'polite');

        const getSlides = () => Array.from(track.querySelectorAll('.jg-card-media-slide'));

        const syncControls = (announce = false) => {
            const slides = getSlides();
            if (slides.length <= 1) {
                controls.hidden = true;
                countBadge.hidden = true;
                if (slides.length === 0) carousel.remove();
                return;
            }
            const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
            const atStart = track.scrollLeft <= 4;
            const atEnd = track.scrollLeft >= maxScroll - 4;
            const prevWasDisabled = prevBtn.disabled;
            const nextWasDisabled = nextBtn.disabled;
            prevBtn.disabled = atStart;
            nextBtn.disabled = atEnd;
            if (!prevWasDisabled && prevBtn.disabled && document.activeElement === prevBtn) {
                nextBtn.focus();
            } else if (!nextWasDisabled && nextBtn.disabled && document.activeElement === nextBtn) {
                prevBtn.focus();
            }
            if (announce) {
                let nearestIdx = 0;
                let minDist = Infinity;
                slides.forEach((s, idx) => {
                    const dist = Math.abs(s.offsetLeft - track.scrollLeft);
                    if (dist < minDist) {
                        minDist = dist;
                        nearestIdx = idx;
                    }
                });
                statusEl.textContent = `${slides.length}장 중 ${nearestIdx + 1}번째 사진`;
            }
        };

        const stepTrack = (dir) => {
            const slides = getSlides();
            if (!slides.length) return;
            const stepPx = Math.max(140, Math.round(track.clientWidth * 0.72));
            const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
            track.scrollBy({ left: dir * stepPx, behavior });
        };

        prevBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            stepTrack(-1);
        });
        nextBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            stepTrack(1);
        });

        let rafPending = false;
        let fallbackTimer = null;
        const supportsScrollEnd = 'onscrollend' in window;
        track.addEventListener('scroll', () => {
            if (!rafPending) {
                rafPending = true;
                requestAnimationFrame(() => {
                    rafPending = false;
                    syncControls(false);
                });
            }
            if (!supportsScrollEnd) {
                clearTimeout(fallbackTimer);
                fallbackTimer = setTimeout(() => syncControls(true), 120);
            }
        }, { passive: true });
        if (supportsScrollEnd) {
            track.addEventListener('scrollend', () => syncControls(true));
        }

        images.forEach((imgItem, idx) => {
            const slide = makeEl('div', 'jg-card-media-slide');
            slide.setAttribute('role', 'group');
            slide.setAttribute('aria-roledescription', 'slide');
            slide.setAttribute('aria-label', `${images.length}장 중 ${idx + 1}번째`);

            const btn = makeEl('button', 'jg-card-media-btn');
            btn.type = 'button';
            btn.setAttribute('aria-label', `${info.title || '검색 결과'} ${idx + 1}번째 사진 크게 보기`);

            const img = makeEl('img', 'jg-card-media-img');
            img.src = imgItem.thumbnail;
            img.alt = imgItem.alt || `${info.title || ''} 사진 ${idx + 1}`;
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => {
                slide.remove();
                syncControls(false);
            });

            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openCardLightbox(images, idx, info);
            });
            btn.appendChild(img);
            slide.appendChild(btn);
            track.appendChild(slide);
        });

        carousel.append(controls, countBadge, track, statusEl);
        requestAnimationFrame(() => syncControls(false));
        return carousel;
    }

    function createEditorialItem(info, query) {
        const article = makeEl('article', info.extraClass ? `jg-result-item ${info.extraClass}` : 'jg-result-item');

        const header = makeEl('header', 'jg-result-source');
        const src = resolveSourceInfo(info.url, info.source, info.badgeIcon);

        if (info.categoryBadge && info.categoryBadge.label) {
            const tone = String(info.categoryBadge.tone || 'web').replace(/[^a-z0-9_-]/gi, '');
            header.appendChild(makeEl('span', `jg-cat-pill is-${tone}`, info.categoryBadge.label));
        }

        if (src.isInternal || !src.faviconUrl) {
            header.appendChild(makeEl('span', 'jg-source-badge-icon', src.badgeIcon || '🌐'));
        } else {
            const fav = makeEl('img', 'jg-source-favicon');
            fav.src = src.faviconUrl;
            fav.alt = '';
            fav.loading = 'lazy';
            fav.referrerPolicy = 'no-referrer';
            fav.addEventListener('error', () => {
                fav.replaceWith(makeEl('span', 'jg-source-badge-icon', '🌐'));
            });
            header.appendChild(fav);
        }

        header.appendChild(makeEl('span', 'jg-source-name', src.siteName));

        if (src.crumb) {
            header.appendChild(makeEl('span', 'jg-source-dot', '·'));
            header.appendChild(makeEl('span', 'jg-source-crumb', src.crumb));
        }

        if (info.date) {
            header.appendChild(makeEl('span', 'jg-source-dot', '·'));
            header.appendChild(makeEl('span', 'jg-source-date', info.date));
        }

        if (info.tag) {
            header.appendChild(makeEl('span', 'jg-source-tag', info.tag));
        }

        article.appendChild(header);

        const h4 = makeEl('h4', 'jg-result-title');
        const link = makeEl('a', 'jg-card-link');
        link.href = safeHref(info.url);
        if (info.external) {
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
        }
        appendHighlightedText(link, info.title || '제목 없음', query, 'jg-hl');
        h4.appendChild(link);
        article.appendChild(h4);

        if (info.desc) {
            const p = makeEl('p', 'jg-result-desc');
            appendHighlightedText(p, info.desc, query, 'jg-hl-sub');
            article.appendChild(p);
        }

        const cardImages = normalizeCardImages(info);
        const mediaSection = createCardMediaSection(cardImages, info);
        if (mediaSection) {
            article.appendChild(mediaSection);
        }

        const canClip = Boolean(info.clippable && info.url && /^https?:\/\//i.test(info.url));
        if (canClip || (info.extraAction && info.extraAction.url)) {
            const footer = makeEl('footer', 'jg-result-footer');
            if (canClip) {
                footer.appendChild(
                    createClipButton({
                        url: info.url,
                        title: info.title || '',
                        snippet: info.desc || '',
                        thumbnail: info.thumbnail || null,
                        siteName: src.siteName || '',
                        category: info.clipCategory || 'web',
                        clipped: info.clipped,
                        onToggle: info.onClipToggle
                    })
                );
                const wikiBtn = makeEl('button', 'jg-clip-btn', '📚 위키로');
                wikiBtn.type = 'button';
                wikiBtn.title = '웹봇으로 본문을 읽어 가족 위키 초안으로 보내기';
                wikiBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (wikiBtn.disabled) return;
                    const prevText = wikiBtn.textContent;
                    wikiBtn.disabled = true;
                    wikiBtn.textContent = '⏳ 초안 생성 중';
                    try {
                        const res = await fetch('/api/search/clips/wiki-draft', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            credentials: 'include',
                            body: JSON.stringify({
                                url: info.url,
                                title: info.title || '',
                                snippet: info.desc || '',
                                issueToken: true
                            })
                        });
                        const data = await res.json();
                        if (!res.ok || !data.success || !data.draftToken) {
                            alert(data.message || '위키 초안을 만들지 못했습니다.');
                            return;
                        }
                        const targetUrl = `https://j-jg.cc/go/wiki?path=${encodeURIComponent('/wiki/new?draftToken=' + data.draftToken)}`;
                        const win = window.open(targetUrl, '_blank', 'noopener');
                        if (!win) window.location.href = targetUrl;
                    } catch (_) {
                        alert('위키 초안 요청 중 통신 오류가 발생했습니다.');
                    } finally {
                        wikiBtn.disabled = false;
                        wikiBtn.textContent = prevText;
                    }
                });
                footer.appendChild(wikiBtn);
            }
            if (info.extraAction && info.extraAction.url) {
                const subLink = makeEl('a', 'jg-extra-action-link', info.extraAction.label || '바로 열기 ↗');
                subLink.href = safeHref(info.extraAction.url);
                subLink.target = '_blank';
                subLink.rel = 'noopener noreferrer';
                footer.appendChild(subLink);
            }
            article.appendChild(footer);
        }

        return article;
    }

    function createSectionShell({ icon, title, countLabel, moreTab, moreChipText, onSwitchTab }) {
        const sec = makeEl('section', 'jg-section-card');
        const hdr = makeEl('div', 'jg-section-header');
        const left = makeEl('div', 'jg-section-heading-group');

        left.appendChild(makeEl('span', 'jg-section-dot'));
        left.appendChild(makeEl('h3', 'jg-section-title', `${icon} ${title}`));
        if (countLabel) {
            left.appendChild(makeEl('span', 'jg-section-count-pill', countLabel));
        }
        hdr.appendChild(left);

        if (moreTab && typeof onSwitchTab === 'function') {
            const chip = makeEl('button', 'jg-section-more-chip', moreChipText || '전체보기 ›');
            chip.type = 'button';
            chip.addEventListener('click', () => onSwitchTab(moreTab, 1));
            hdr.appendChild(chip);
        }

        sec.appendChild(hdr);
        return sec;
    }

    function appendMoreFooterButton(sec, label, targetTab, onSwitchTab) {
        if (!sec || !targetTab || typeof onSwitchTab !== 'function') return;
        const btn = makeEl('button', 'jg-section-more-btn', label);
        btn.type = 'button';
        btn.addEventListener('click', () => onSwitchTab(targetTab, 1));
        sec.appendChild(btn);
    }

    function appendPagination(sec, meta, onPageChange) {
        if (!sec || !meta || typeof onPageChange !== 'function') return;
        const totalPages = Number(meta.totalPages) || 0;
        const currentPage = Number(meta.page) || 1;
        if (totalPages <= 1) return;

        const nav = makeEl('nav', 'jg-pagination');
        nav.setAttribute('aria-label', '검색 결과 페이지 이동');

        const windowSize = 5;
        const blockStart = Math.floor((currentPage - 1) / windowSize) * windowSize + 1;
        const blockEnd = Math.min(totalPages, blockStart + windowSize - 1);

        const prevBtn = makeEl('button', 'jg-page-btn', '‹ 이전');
        prevBtn.type = 'button';
        prevBtn.disabled = currentPage <= 1;
        prevBtn.addEventListener('click', () => onPageChange(currentPage - 1));
        nav.appendChild(prevBtn);

        for (let p = blockStart; p <= blockEnd; p += 1) {
            const pBtn = makeEl('button', p === currentPage ? 'jg-page-btn active' : 'jg-page-btn', String(p));
            pBtn.type = 'button';
            if (p === currentPage) pBtn.setAttribute('aria-current', 'page');
            pBtn.addEventListener('click', () => {
                if (p !== currentPage) onPageChange(p);
            });
            nav.appendChild(pBtn);
        }

        const nextBtn = makeEl('button', 'jg-page-btn', '다음 ›');
        nextBtn.type = 'button';
        nextBtn.disabled = currentPage >= totalPages;
        nextBtn.addEventListener('click', () => onPageChange(currentPage + 1));
        nav.appendChild(nextBtn);

        sec.appendChild(nav);
    }

    function formatTotalCount(total, fallbackLen) {
        const n = Number(total) || Number(fallbackLen) || 0;
        if (n <= 0) return '';
        return n > 999999 ? `약 ${(n / 10000).toFixed(0)}만+건` : `약 ${n.toLocaleString()}건`;
    }

    async function streamAiSummary({ mount, aiBtn, query, tab, precision = false, closable = false, onClose = null }) {
        if (!mount || !aiBtn || !query || aiBtn.disabled) return;
        const isPrecision = Boolean(precision);
        mount.replaceChildren();
        const card = makeEl('div', 'jg-ai-summary-card');
        const head = makeEl('div', 'jg-ai-summary-head');
        const badge = makeEl('span', 'jg-smart-badge', isPrecision ? '🔒 AI 정밀 요약 · 준비 중' : '✨ AI 한눈에 요약');
        const actions = makeEl('div', 'jg-ai-summary-actions');
        const upgradeBtn = makeEl('button', 'jg-ai-precision-btn', '정밀 재요약 (Gemma 4B)');
        upgradeBtn.type = 'button';
        upgradeBtn.style.display = 'none';
        upgradeBtn.title = '상위 로컬 모델(Gemma 4B)로 더 자세히 다시 요약합니다 (약 30~60초 소요)';
        upgradeBtn.addEventListener('click', () => {
            if (aiBtn.disabled) return;
            streamAiSummary({ mount, aiBtn, query, tab, precision: true, closable, onClose });
        });
        actions.appendChild(upgradeBtn);

        if (closable) {
            const closeBtn = makeEl('button', 'jg-ai-close-btn', '접기 ✕');
            closeBtn.type = 'button';
            closeBtn.setAttribute('aria-label', 'AI 요약 접기');
            closeBtn.addEventListener('click', () => {
                mount.style.display = 'none';
                if (typeof onClose === 'function') onClose();
            });
            actions.appendChild(closeBtn);
        }
        head.append(badge, actions);

        const loadingMsg = isPrecision
            ? '정밀 모델(Gemma 4B)로 더 자세히 요약하고 있어요... (약 30~60초 소요)'
            : '요약을 생성하고 있어요...';
        const scrollWrap = makeEl('div', 'jg-ai-summary-scroll');
        const body = makeEl('div', 'jg-ai-summary-body', loadingMsg);
        const note = makeEl('div', 'jg-muted-text');
        note.style.cssText = 'display:none;margin-top:8px;font-size:0.78rem;';
        scrollWrap.append(body, note);
        card.append(head, scrollWrap);
        mount.appendChild(card);
        mount.style.display = 'block';
        aiBtn.disabled = true;

        let fullText = '';
        let thinkingText = '';
        let thinkDetails = null;
        let thinkSummaryEl = null;
        let thinkBodyEl = null;
        let thinkStartedAt = 0;
        let thinkEndedAt = 0;
        let thinkTimer = null;
        let thinkFinalized = false;
        let canUpgrade = false;

        const stopThinkTimer = () => {
            if (thinkTimer) {
                clearInterval(thinkTimer);
                thinkTimer = null;
            }
        };

        const updateThinkLabel = (live) => {
            if (!thinkSummaryEl) return;
            const endTs = thinkEndedAt || Date.now();
            const sec = thinkStartedAt ? Math.max(1, Math.round((endTs - thinkStartedAt) / 1000)) : 0;
            thinkSummaryEl.textContent = live
                ? `💭 생각하는 중…${sec ? ` (${sec}초)` : ''}`
                : `💭 생각 과정 보기${sec ? ` (${sec}초)` : ''}`;
        };

        const ensureThinkPanel = (live) => {
            if (!thinkDetails) {
                thinkDetails = document.createElement('details');
                thinkDetails.className = 'jg-ai-thinking';
                thinkDetails.open = false;
                thinkSummaryEl = document.createElement('summary');
                thinkSummaryEl.className = 'jg-ai-thinking-summary';
                thinkBodyEl = document.createElement('div');
                thinkBodyEl.className = 'jg-ai-thinking-body';
                thinkDetails.append(thinkSummaryEl, thinkBodyEl);
                scrollWrap.insertBefore(thinkDetails, body);
                if (!thinkStartedAt) thinkStartedAt = Date.now();
            }
            if (live) {
                thinkDetails.classList.add('is-live');
                if (!thinkTimer && !thinkEndedAt) {
                    thinkTimer = setInterval(() => {
                        if (!thinkDetails || !thinkDetails.isConnected) return stopThinkTimer();
                        updateThinkLabel(true);
                    }, 1000);
                }
            }
            updateThinkLabel(live);
        };

        const finalizeThinkPanel = () => {
            if (!thinkDetails || thinkFinalized) return;
            thinkFinalized = true;
            if (!thinkEndedAt) thinkEndedAt = Date.now();
            stopThinkTimer();
            thinkDetails.classList.remove('is-live');
            thinkDetails.open = false;
            updateThinkLabel(false);
        };

        const appendThinking = (chunk, live) => {
            if (!chunk) return;
            thinkingText += chunk;
            ensureThinkPanel(live);
            if (thinkBodyEl) thinkBodyEl.textContent = thinkingText.trim();
        };

        const splitInlineThink = (raw) => {
            let extracted = '';
            let clean = String(raw || '').replace(/<(think|thought|reasoning)>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
                if (inner && inner.trim()) extracted += (extracted ? '\n' : '') + inner.trim();
                return '';
            });
            const openMatch = clean.match(/<(think|thought|reasoning)>([\s\S]*)$/i);
            if (openMatch) {
                if (openMatch[2] && openMatch[2].trim()) {
                    extracted += (extracted ? '\n' : '') + openMatch[2].trim();
                }
                clean = clean.slice(0, openMatch.index);
            }
            clean = clean.replace(/<\/?(think|thought|reasoning)>/gi, '');
            return { extracted, clean };
        };

        try {
            const res = await fetch('/api/search/ai-summary', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ query, tab, precision: isPrecision })
            });
            if (!res.ok || !res.body) throw new Error('STREAM_ERR');
            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buf = '';
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    try {
                        const msg = JSON.parse(line.slice(6));
                        if (msg.meta) {
                            const refs = [];
                            if (msg.meta.webBotCount > 0) refs.push(`웹봇 본문 ${msg.meta.webBotCount}건`);
                            if (msg.meta.internalTotal > 0) refs.push(`내부 자료 ${msg.meta.internalTotal}건`);
                            if (msg.meta.mode === 'local') {
                                badge.textContent = msg.meta.precision
                                    ? '🔒 AI 정밀 요약 · 로컬 모델'
                                    : '🔒 AI 한눈에 요약 · 로컬 모델';
                                canUpgrade = Boolean(msg.meta.canUpgrade);
                                const modelLabel = msg.meta.model ? ` (${msg.meta.model})` : '';
                                if (refs.length > 0 || modelLabel) {
                                    note.textContent = `${refs.length > 0 ? `${refs.join(' · ')} 참고` : '검색 결과 참고'}${modelLabel}`;
                                    note.style.display = 'block';
                                }
                            } else if (msg.meta.mode === 'instant') {
                                badge.textContent = msg.meta.offline
                                    ? '⚡ 검색 결과 핵심 정리 · 로컬 AI 오프라인'
                                    : '⚡ 검색 결과 핵심 정리';
                                canUpgrade = false;
                                const parts = [];
                                if (msg.meta.offline) parts.push('로컬 AI 서버가 꺼져 있어 검색 결과를 바로 정리했습니다.');
                                if (refs.length > 0) parts.push(`${refs.join(' · ')} 참고`);
                                if (parts.length > 0) {
                                    note.textContent = parts.join(' ');
                                    note.style.display = 'block';
                                }
                            }
                        } else if (msg.thinking) {
                            appendThinking(msg.thinking, !fullText);
                        } else if (msg.token) {
                            fullText += msg.token;
                            const { extracted, clean } = splitInlineThink(fullText);
                            if (extracted && !thinkingText) {
                                ensureThinkPanel(!clean.trim());
                                if (thinkBodyEl) thinkBodyEl.textContent = extracted;
                            }
                            if (clean.trim()) {
                                finalizeThinkPanel();
                                global.JGSearchRenderers.renderAiSummaryText(body, clean);
                            }
                        } else if (msg.error) {
                            finalizeThinkPanel();
                            body.textContent = msg.error;
                        }
                    } catch (_) {}
                }
            }
            finalizeThinkPanel();
            const finalClean = splitInlineThink(fullText).clean;
            if (!finalClean.trim() && body.textContent === loadingMsg) {
                body.textContent = '요약할 검색 자료가 충분하지 않습니다.';
            } else if (canUpgrade && finalClean.trim()) {
                upgradeBtn.style.display = 'inline-flex';
            }
        } catch (_) {
            finalizeThinkPanel();
            body.textContent = 'AI 요약 생성 중 오류가 발생했습니다.';
        } finally {
            stopThinkTimer();
            aiBtn.disabled = false;
        }
    }

    function buildDocImageMap(imageItems = []) {
        const map = new Map();
        if (!Array.isArray(imageItems)) return map;
        imageItems.forEach((it) => {
            if (!it || !it.docUrl) return;
            const thumb = safeHref(it.thumbnail || it.imageUrl);
            const full = safeHref(it.imageUrl || it.thumbnail);
            if (!thumb || thumb === '#') return;
            const key = String(it.docUrl).trim().replace(/\/+$/, '');
            if (!map.has(key)) map.set(key, []);
            map.get(key).push({ thumbnail: thumb, imageUrl: full, alt: it.title || '' });
        });
        return map;
    }

    function mergeItemImages(docUrl, baseImages, thumbnail, docImageMap) {
        const out = [];
        if (thumbnail) out.push(thumbnail);
        if (Array.isArray(baseImages)) out.push(...baseImages);
        if (docUrl && docImageMap && docImageMap.size > 0) {
            const key = String(docUrl).trim().replace(/\/+$/, '');
            const matched = docImageMap.get(key);
            if (matched) out.push(...matched);
        }
        return out;
    }

    global.JGSearchCardHelpers = {
        safeHref,
        appendHighlightedText,
        createEditorialItem,
        createClipButton,
        toggleClipItem,
        getEffectiveClipped,
        createSectionShell,
        appendMoreFooterButton,
        appendPagination,
        formatTotalCount,
        buildDocImageMap,
        mergeItemImages,
        streamAiSummary
    };
})(window);
