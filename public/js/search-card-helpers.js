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

        const Media = global.JGSearchCardMedia;
        const cardImages = Media ? Media.normalizeCardImages(info) : [];
        const mediaSection = Media ? Media.createCardMediaSection(cardImages, info) : null;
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

    const buildDocImageMap = (imageItems = []) =>
        (global.JGSearchCardMedia ? global.JGSearchCardMedia.buildDocImageMap(imageItems) : new Map());
    const mergeItemImages = (docUrl, baseImages, thumbnail, docImageMap) =>
        (global.JGSearchCardMedia ? global.JGSearchCardMedia.mergeItemImages(docUrl, baseImages, thumbnail, docImageMap) : (Array.isArray(baseImages) ? baseImages : []));
    const streamAiSummary = (opts) =>
        (global.JGSearchCardAi ? global.JGSearchCardAi.streamAiSummary(opts) : Promise.resolve());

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
