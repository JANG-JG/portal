/**
 * 🖼️ JG 통합 스마트 검색 - 결과 카드 미디어·캐러셀·이미지 매핑 헬퍼 (search-card-media.js)
 * - search-card-helpers.js에서 분리된 카드 썸네일, 캐러셀, 라이트박스 연동 로직
 */
(function (global) {
    'use strict';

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

    global.JGSearchCardMedia = {
        normalizeCardImages,
        openCardLightbox,
        createCardMediaSection,
        buildDocImageMap,
        mergeItemImages
    };
})(window);
