/**
 * 📲 PWA 공유 받기(Share Target) 클라이언트 로직 (share-target.js)
 * - URL/텍스트 안전 정제(http/https만 허용) 및 추천 저장소 자동 판별
 * - 나들이·맛집 찜, 검색 클립, 개인 메모장으로 원탭 저장
 */
(function (global) {
    'use strict';

    const MAP_HOST_PATTERNS = [
        'map.naver.com',
        'naver.me',
        'place.map.kakao.com',
        'map.kakao.com',
        'kko.to',
        'maps.app.goo.gl',
        'catchtable.co.kr',
        'app.catchtable.co.kr'
    ];

    function sanitizeHttpUrl(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        try {
            const u = new URL(s);
            if (u.protocol === 'http:' || u.protocol === 'https:') {
                return u.href;
            }
        } catch (_) {}
        return '';
    }

    function extractFirstHttpUrl(text) {
        const raw = String(text || '');
        const match = raw.match(/https?:\/\/[^\s"'<>]+/i);
        if (!match) return '';
        const trimmed = match[0].replace(/[),.;!?]+$/, '');
        return sanitizeHttpUrl(trimmed);
    }

    function parseShareParams(search) {
        const params = new URLSearchParams(search || '');
        const title = String(params.get('title') || '').trim().slice(0, 200);
        const text = String(params.get('text') || '').trim().slice(0, 4000);
        const rawUrl = String(params.get('url') || '').trim();
        const url = sanitizeHttpUrl(rawUrl) || extractFirstHttpUrl(text);
        return { title, text, url };
    }

    function detectRecommendation(url, title, text) {
        if (url) {
            try {
                const parsed = new URL(url);
                const host = parsed.hostname.toLowerCase();
                const pathLower = parsed.pathname.toLowerCase();
                const isMapHost = MAP_HOST_PATTERNS.some((p) => host === p || host.endsWith(`.${p}`));
                const isGoogleMaps = (host === 'www.google.com' || host === 'google.com' || host === 'maps.google.com') &&
                    (pathLower.startsWith('/maps') || host.startsWith('maps.'));
                if (isMapHost || isGoogleMaps) {
                    return { dest: 'outing', label: '추천: 나들이·맛집 찜' };
                }
                return { dest: 'clip', label: '추천: 검색 클립' };
            } catch (_) {}
        }
        const combined = `${title} ${text}`;
        if (/맛집|카페|식당|키즈카페|놀이터|박물관|공원|나들이/.test(combined)) {
            return { dest: 'outing', label: '추천: 나들이·맛집 찜' };
        }
        return { dest: 'memo', label: '추천: 개인 메모장' };
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { sanitizeHttpUrl, extractFirstHttpUrl, parseShareParams, detectRecommendation };
    }

    if (typeof document === 'undefined') return;

    function setStatus(message, kind, destHref, destLabel) {
        const box = document.getElementById('shareStatusBox');
        const link = document.getElementById('shareGoDestLink');
        if (box) {
            box.hidden = false;
            box.className = 'share-status';
            if (kind === 'success') box.classList.add('is-success');
            if (kind === 'error') box.classList.add('is-error');
            box.textContent = message;
        }
        if (link) {
            if (destHref) {
                link.href = destHref;
                link.textContent = destLabel || '저장한 화면 열기';
                link.hidden = false;
            } else {
                link.hidden = true;
            }
        }
    }

    function setButtonsDisabled(disabled) {
        document.querySelectorAll('[data-save-dest]').forEach((btn) => {
            btn.disabled = Boolean(disabled);
        });
    }

    function applyRecommendation(dest, label) {
        const badge = document.getElementById('shareRecommendBadge');
        if (badge) badge.textContent = label;
        document.querySelectorAll('[data-save-dest]').forEach((btn) => {
            btn.classList.toggle('is-recommended', btn.dataset.saveDest === dest);
        });
    }

    async function saveToOuting({ title, url, text }) {
        let payload = {
            name: (title || text.split('\n')[0] || (url ? '공유된 장소' : '')).trim().slice(0, 80),
            category: '나들이',
            source_url: url,
            ai_summary: text && text !== url ? text.slice(0, 200) : ''
        };

        const parseInput = url || `${title} ${text}`.trim();
        if (parseInput) {
            try {
                const parseRes = await fetch('/api/outing/parse', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ input: parseInput.slice(0, 1000) })
                });
                if (parseRes.ok) {
                    const parsed = await parseRes.json();
                    if (parsed && parsed.success && parsed.draft) {
                        const d = parsed.draft;
                        payload = {
                            name: String(d.name || payload.name || '공유된 장소').slice(0, 80),
                            category: d.category || '나들이',
                            indoor_outdoor: d.indoor_outdoor || 'both',
                            region: String(d.region || '').slice(0, 50),
                            address: String(d.address || '').slice(0, 150),
                            lat: d.lat,
                            lng: d.lng,
                            tags: Array.isArray(d.tags) ? d.tags : [],
                            source_url: sanitizeHttpUrl(d.source_url) || url,
                            ai_summary: String(d.ai_summary || payload.ai_summary || '').slice(0, 200)
                        };
                    }
                }
            } catch (_) {}
        }

        if (!payload.name) {
            throw new Error('장소 이름이나 링크를 입력해 주세요.');
        }

        const res = await fetch('/api/outing/places/quick', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error((data && data.message) || '나들이 찜 저장에 실패했습니다.');
        }
        return data.alreadyExists
            ? { message: `이미 나들이·맛집 찜에 등록된 장소입니다 (${payload.name}).`, href: '/outing', label: '나들이·맛집 열기' }
            : { message: `나들이·맛집 찜에 저장했습니다 (${payload.name}).`, href: '/outing', label: '나들이·맛집 열기' };
    }

    async function saveToClip({ title, url, text }) {
        const body = url
            ? { sourceType: 'url', url, title: title.slice(0, 200), snippet: text.slice(0, 400) }
            : { sourceType: 'note', title: title.slice(0, 120), content: text.slice(0, 4000) };

        if (!url && !text) {
            throw new Error('저장할 링크나 내용을 입력해 주세요.');
        }

        const res = await fetch('/api/search/clips', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error((data && data.message) || '검색 클립 저장에 실패했습니다.');
        }
        return { message: '검색 클립 보관함에 저장했습니다.', href: '/search', label: '통합 검색 열기' };
    }

    async function saveToMemo({ title, url, text }) {
        const contentParts = [];
        if (text && text !== url) contentParts.push(text);
        if (url && !text.includes(url)) contentParts.push(url);
        const content = contentParts.join('\n\n').trim() || title;
        if (!content) {
            throw new Error('저장할 메모 내용을 입력해 주세요.');
        }

        const res = await fetch('/api/memos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: title.slice(0, 120),
                content: content.slice(0, 4000),
                category: url ? 'scrap' : 'memo'
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error((data && data.message) || '메모 저장에 실패했습니다.');
        }
        return { message: '개인 메모장에 안전하게 암호화하여 저장했습니다.', href: '/memo', label: '메모장 열기' };
    }

    function readFormValues() {
        const titleEl = document.getElementById('shareTitleInput');
        const urlEl = document.getElementById('shareUrlInput');
        const textEl = document.getElementById('shareTextInput');
        const rawUrl = urlEl ? urlEl.value.trim() : '';
        const safeUrl = sanitizeHttpUrl(rawUrl);
        if (rawUrl && !safeUrl) {
            throw new Error('올바른 http 또는 https 링크 주소만 저장할 수 있습니다.');
        }
        return {
            title: titleEl ? titleEl.value.trim() : '',
            url: safeUrl,
            text: textEl ? textEl.value.trim() : ''
        };
    }

    async function handleSave(dest) {
        let values;
        try {
            values = readFormValues();
        } catch (err) {
            setStatus(err.message, 'error');
            return;
        }

        setButtonsDisabled(true);
        setStatus('저장하는 중입니다...', 'info');
        try {
            let outcome;
            if (dest === 'outing') outcome = await saveToOuting(values);
            else if (dest === 'clip') outcome = await saveToClip(values);
            else outcome = await saveToMemo(values);
            setStatus(outcome.message, 'success', outcome.href, outcome.label);
        } catch (err) {
            setStatus(err.message || '저장 중 오류가 발생했습니다.', 'error');
        } finally {
            setButtonsDisabled(false);
        }
    }

    function init() {
        const parsed = parseShareParams(global.location.search);
        const titleEl = document.getElementById('shareTitleInput');
        const urlEl = document.getElementById('shareUrlInput');
        const textEl = document.getElementById('shareTextInput');

        if (titleEl) titleEl.value = parsed.title;
        if (urlEl) urlEl.value = parsed.url;
        if (textEl) textEl.value = parsed.text;

        const rec = detectRecommendation(parsed.url, parsed.title, parsed.text);
        applyRecommendation(rec.dest, rec.label);

        const refreshRec = () => {
            const urlVal = sanitizeHttpUrl(urlEl ? urlEl.value : '');
            const r = detectRecommendation(urlVal, titleEl ? titleEl.value : '', textEl ? textEl.value : '');
            applyRecommendation(r.dest, r.label);
        };
        if (urlEl) urlEl.addEventListener('blur', refreshRec);
        if (titleEl) titleEl.addEventListener('blur', refreshRec);

        document.querySelectorAll('[data-save-dest]').forEach((btn) => {
            btn.addEventListener('click', () => handleSave(btn.dataset.saveDest));
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(typeof window !== 'undefined' ? window : globalThis);
