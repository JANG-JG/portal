/**
 * 📍 JG 통합 검색 - 카카오맵 즉답 위젯 렌더러 (search-map-widget.js)
 * - 초기 정적/잠금 미니맵 미리보기 + [지도 펼치기] 클릭 시 대화형 다중 마커(①~⑤) 및 목록 확장
 * - [내 현재 위치로 찾기] GPS 반경 재검색 및 카카오맵·네이버지도·길찾기 연동
 * - XSS 방지를 위해 모든 API 텍스트는 textContent로만 바인딩
 */
(function (global) {
    'use strict';

    let kakaoSdkPromise = null;
    let activeSdkKey = '';

    function makeEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function safeHref(url) {
        if (!url || typeof url !== 'string') return '#';
        const trimmed = url.trim();
        if (trimmed.startsWith('/') || trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('tel:')) {
            return trimmed;
        }
        return '#';
    }

    function loadKakaoMapsSdk(appKey) {
        if (!appKey) return Promise.reject(new Error('KAKAO_JS_KEY 없음'));
        if (global.kakao && global.kakao.maps && global.kakao.maps.LatLng) {
            return Promise.resolve(global.kakao.maps);
        }
        if (kakaoSdkPromise && activeSdkKey === appKey) return kakaoSdkPromise;

        activeSdkKey = appKey;
        kakaoSdkPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(appKey)}&autoload=false`;
            script.async = true;
            script.onload = () => {
                if (global.kakao && global.kakao.maps && typeof global.kakao.maps.load === 'function') {
                    global.kakao.maps.load(() => resolve(global.kakao.maps));
                } else {
                    kakaoSdkPromise = null;
                    reject(new Error('카카오맵 SDK 초기화 실패'));
                }
            };
            script.onerror = () => {
                kakaoSdkPromise = null;
                reject(new Error('카카오맵 SDK 스크립트 로드 실패'));
            };
            document.head.appendChild(script);
        });
        return kakaoSdkPromise;
    }

    function formatDistance(meters) {
        if (!Number.isFinite(meters) || meters <= 0) return '';
        if (meters >= 1000) return `${(meters / 1000).toFixed(1)}km`;
        return `${Math.round(meters)}m`;
    }

    function copyText(text, btn) {
        if (!text || !navigator.clipboard) return;
        navigator.clipboard.writeText(text).then(() => {
            const orig = btn.textContent;
            btn.textContent = '복사됨 ✓';
            setTimeout(() => { btn.textContent = orig; }, 1500);
        }).catch(() => {});
    }

    function mapSearchCategoryToOuting(pl) {
        const grp = String(pl.categoryGroup || '');
        const txt = `${pl.name || ''} ${pl.category || ''}`;
        if (grp === 'CE7' || /카페|베이커리|빵집|디저트/.test(txt)) return '카페';
        if (grp === 'FD6' || /음식|식당|맛집|국밥|칼국수|고기|한식|일식|중식|양식|분식/.test(txt)) return '맛집';
        if (grp === 'AD5' || /숙소|호텔|펜션|리조트/.test(txt)) return '숙소';
        if (/어린이|키즈|체험|동물원|아쿠아리움|과학관/.test(txt)) return '키즈';
        return '나들이';
    }

    function createQuickSaveOutingButton(pl) {
        const btn = makeEl('button', 'jg-map-save-outing-btn', '🤍 나들이 찜');
        btn.type = 'button';
        btn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            if (btn.dataset.saved === '1') return;
            btn.disabled = true;
            const prev = btn.textContent;
            btn.textContent = '저장 중...';
            try {
                const addr = pl.roadAddress || pl.address || '';
                const parts = addr.split(/\s+/).filter(Boolean);
                const region = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : (parts[0] || '');
                const res = await fetch('/api/outing/places/quick', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: pl.name,
                        category: mapSearchCategoryToOuting(pl),
                        region,
                        address: addr,
                        lat: pl.lat,
                        lng: pl.lng,
                        source_url: pl.kakaoUrl || '',
                        ai_summary: pl.category || ''
                    })
                });
                if (res.status === 401) {
                    btn.textContent = '로그인 필요';
                    btn.disabled = false;
                    setTimeout(() => { btn.textContent = prev; }, 2200);
                    return;
                }
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.message || '실패');
                btn.dataset.saved = '1';
                btn.classList.add('is-saved');
                btn.textContent = data.alreadyExists ? '❤️ 이미 찜됨' : '❤️ 나들이 찜됨';
            } catch (_) {
                btn.textContent = '저장 실패';
                btn.disabled = false;
                setTimeout(() => { btn.textContent = prev; }, 1800);
            }
        });
        return btn;
    }

    function createPlaceItemCard(pl, idx, opts = {}) {
        const item = makeEl('div', 'jg-map-place-item');
        if (opts.active) item.classList.add('is-active');

        const numBadge = makeEl('span', 'jg-map-num-badge', String(idx + 1));
        const body = makeEl('div', 'jg-map-item-body');

        const head = makeEl('div', 'jg-map-item-head');
        head.appendChild(makeEl('strong', 'jg-map-item-name', pl.name));
        if (pl.category) head.appendChild(makeEl('span', 'jg-map-item-cat', pl.category));
        const dStr = formatDistance(pl.distance);
        if (dStr) head.appendChild(makeEl('span', 'jg-map-dist-pill', dStr));
        body.appendChild(head);

        const addr = pl.roadAddress || pl.address;
        if (addr) {
            const addrRow = makeEl('div', 'jg-map-addr-row');
            addrRow.appendChild(makeEl('span', 'jg-map-item-addr', addr));
            const cBtn = makeEl('button', 'jg-map-copy-btn', '복사');
            cBtn.type = 'button';
            cBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                copyText(addr, cBtn);
            });
            addrRow.appendChild(cBtn);
            body.appendChild(addrRow);
        }
        if (pl.phone) {
            const tel = makeEl('a', 'jg-map-phone-link', `📞 ${pl.phone}`);
            tel.href = safeHref(`tel:${pl.phone}`);
            tel.addEventListener('click', (ev) => ev.stopPropagation());
            body.appendChild(tel);
        }

        const extLinks = makeEl('div', 'jg-map-item-links');
        [
            { label: '카카오맵', url: pl.kakaoUrl },
            { label: '네이버지도', url: pl.naverUrl },
            { label: '🧭 길찾기', url: pl.directionsUrl }
        ].forEach((lk) => {
            if (!lk.url) return;
            const a = makeEl('a', 'jg-map-mini-link', lk.label);
            a.href = safeHref(lk.url);
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.addEventListener('click', (ev) => ev.stopPropagation());
            extLinks.appendChild(a);
        });
        extLinks.appendChild(createQuickSaveOutingButton(pl));
        body.appendChild(extLinks);

        item.append(numBadge, body);

        if (pl.thumbnail && /^https?:\/\//i.test(pl.thumbnail)) {
            const img = document.createElement('img');
            img.className = 'jg-place-thumb';
            img.src = safeHref(pl.thumbnail);
            img.alt = `${pl.name} 사진`;
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.decoding = 'async';
            img.addEventListener('error', () => img.remove());
            item.appendChild(img);
        }

        if (typeof opts.onFocus === 'function') {
            item.addEventListener('click', () => opts.onFocus());
        }
        return item;
    }

    function render(mount, data, nav = {}) {
        if (!mount || !data || !Array.isArray(data.places) || data.places.length === 0) return;
        mount.replaceChildren();

        const places = data.places;
        const primary = places[0];
        let isExpanded = Boolean(data.defaultExpanded && places.length > 1);
        let mapInstance = null;
        let markers = [];
        let activeInfoWindow = null;

        const card = makeEl('div', `jg-smart-card jg-map-card${isExpanded ? ' is-expanded' : ''}`);

        // 1. 상단 헤더 (배지 + 기준 위치 + 내 위치 재검색)
        const topRow = makeEl('div', 'jg-map-top-row');
        const badgeGroup = makeEl('div', 'jg-map-badge-group');
        const badgeLabel = isExpanded ? `🍽️ 추천 장소 · 맛집 TOP ${places.length}` : '📍 지역 · 지도 즉답';
        badgeGroup.appendChild(makeEl('span', 'jg-smart-badge', badgeLabel));
        if (data.anchorLabel) {
            badgeGroup.appendChild(makeEl('span', 'jg-map-anchor-pill', data.anchorLabel));
        }
        topRow.appendChild(badgeGroup);

        const gpsBtn = makeEl('button', 'jg-map-gps-btn', '🎯 내 현재 위치로 찾기');
        gpsBtn.type = 'button';
        gpsBtn.addEventListener('click', () => {
            if (!navigator.geolocation) {
                gpsBtn.textContent = '위치 기능 미지원';
                return;
            }
            gpsBtn.disabled = true;
            gpsBtn.textContent = '위치 확인 중...';
            navigator.geolocation.getCurrentPosition(
                async (pos) => {
                    try {
                        const lat = pos.coords.latitude;
                        const lng = pos.coords.longitude;
                        const q = data.rawQuery || data.query;
                        const res = await fetch(
                            `/api/search/map-nearby?q=${encodeURIComponent(q)}&lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
                            { credentials: 'include' }
                        );
                        const json = await res.json();
                        if (json && json.success && json.widget && json.widget.data) {
                            render(mount, json.widget.data, nav);
                            return;
                        }
                        gpsBtn.textContent = '주변 결과 없음';
                    } catch (_) {
                        gpsBtn.textContent = '조회 실패';
                    } finally {
                        gpsBtn.disabled = false;
                    }
                },
                () => {
                    gpsBtn.disabled = false;
                    gpsBtn.textContent = '위치 권한 필요';
                },
                { enableHighAccuracy: false, timeout: 7000, maximumAge: 60000 }
            );
        });
        topRow.appendChild(gpsBtn);
        card.appendChild(topRow);

        // 2. 메인 컴팩트 영역 (대표 장소 요약 + 잠금 미니맵)
        const mainGrid = makeEl('div', 'jg-map-main-grid');

        const infoCol = makeEl('div', 'jg-map-primary-info');
        const titleRow = makeEl('div', 'jg-map-title-row');
        titleRow.appendChild(makeEl('h4', 'jg-map-place-title', primary.name));
        if (primary.category) {
            titleRow.appendChild(makeEl('span', 'jg-map-cat-pill', primary.category));
        }
        infoCol.appendChild(titleRow);

        const fullAddr = primary.roadAddress || primary.address;
        if (fullAddr) {
            const addrRow = makeEl('div', 'jg-map-addr-row');
            addrRow.appendChild(makeEl('span', 'jg-map-addr-text', fullAddr));
            const copyBtn = makeEl('button', 'jg-map-copy-btn', '주소 복사');
            copyBtn.type = 'button';
            copyBtn.addEventListener('click', () => copyText(fullAddr, copyBtn));
            addrRow.appendChild(copyBtn);
            infoCol.appendChild(addrRow);
        }
        if (primary.roadAddress && primary.address && primary.roadAddress !== primary.address) {
            infoCol.appendChild(makeEl('div', 'jg-map-jibun-text', `(지번) ${primary.address}`));
        }

        const metaRow = makeEl('div', 'jg-map-meta-row');
        if (primary.phone) {
            const telLink = makeEl('a', 'jg-map-phone-link', `📞 ${primary.phone}`);
            telLink.href = safeHref(`tel:${primary.phone}`);
            metaRow.appendChild(telLink);
        }
        const distLabel = formatDistance(primary.distance);
        if (distLabel) {
            metaRow.appendChild(makeEl('span', 'jg-map-dist-pill', distLabel));
        }
        if (metaRow.childNodes.length > 0) infoCol.appendChild(metaRow);

        mainGrid.appendChild(infoCol);

        // 미니맵 컨테이너
        const mapBox = makeEl('div', 'jg-map-canvas-wrap');
        const mapCanvas = makeEl('div', 'jg-map-canvas');
        const mapFallback = makeEl('div', 'jg-map-fallback');
        mapFallback.appendChild(makeEl('div', 'jg-map-fallback-icon', '🗺️'));
        mapFallback.appendChild(makeEl('div', 'jg-map-fallback-title', `${primary.name}`));
        mapFallback.appendChild(makeEl('div', 'jg-muted-text', '지도를 불러오는 중이거나 외부 지도로 바로 이동할 수 있습니다.'));
        mapBox.append(mapCanvas, mapFallback);
        mainGrid.appendChild(mapBox);

        card.appendChild(mainGrid);

        // 3. 액션 버튼 바 (지도 펼치기/접기 + 카카오맵 + 네이버지도 + 길찾기)
        const actionBar = makeEl('div', 'jg-map-action-bar');
        const expandBtn = makeEl(
            'button',
            'jg-map-btn jg-map-btn-primary',
            isExpanded
                ? '🗺️ 지도 접기 ▲'
                : (places.length > 1 ? `🗺️ 지도 펼치기 (${places.length}곳)` : '🗺️ 지도 크게 보기')
        );
        expandBtn.type = 'button';

        const kakaoLink = makeEl('a', 'jg-map-btn jg-map-btn-kakao', '카카오맵 열기');
        kakaoLink.href = safeHref(primary.kakaoUrl);
        kakaoLink.target = '_blank';
        kakaoLink.rel = 'noopener noreferrer';

        const naverLink = makeEl('a', 'jg-map-btn jg-map-btn-naver', '네이버지도 열기');
        naverLink.href = safeHref(primary.naverUrl);
        naverLink.target = '_blank';
        naverLink.rel = 'noopener noreferrer';

        const dirLink = makeEl('a', 'jg-map-btn jg-map-btn-outline', '🧭 길찾기');
        dirLink.href = safeHref(primary.directionsUrl);
        dirLink.target = '_blank';
        dirLink.rel = 'noopener noreferrer';

        actionBar.append(expandBtn, kakaoLink, naverLink, dirLink);
        card.appendChild(actionBar);

        // 4. 다중 장소 목록 (①~⑤, 맛집·장소 검색은 즉시 펼침)
        const listWrap = makeEl('div', 'jg-map-places-list');
        listWrap.style.display = isExpanded ? 'flex' : 'none';

        places.forEach((pl, idx) => {
            const item = createPlaceItemCard(pl, idx, {
                active: idx === 0,
                onFocus: () => {
                    listWrap.querySelectorAll('.jg-map-place-item').forEach((el) => el.classList.remove('is-active'));
                    item.classList.add('is-active');
                    focusPlaceOnMap(idx);
                }
            });
            listWrap.appendChild(item);
        });
        card.appendChild(listWrap);

        if (places.length > 1 && global.JGSearchCardHelpers && typeof nav.onSwitchTab === 'function') {
            global.JGSearchCardHelpers.appendMoreFooterButton(
                card,
                '📍 맛집·지역 탭에서 업종별 15곳씩 더보기 ›',
                'local',
                nav.onSwitchTab
            );
        }

        mount.appendChild(card);

        function focusPlaceOnMap(idx) {
            if (!mapInstance || !global.kakao || !global.kakao.maps) return;
            const target = places[idx];
            if (!target || !target.lat || !target.lng) return;
            const pos = new global.kakao.maps.LatLng(target.lat, target.lng);
            mapInstance.panTo(pos);
            const marker = markers[idx];
            if (marker && activeInfoWindow) {
                const iwBox = makeEl('div', 'jg-map-iw-box');
                iwBox.appendChild(makeEl('strong', '', `${idx + 1}. ${target.name}`));
                activeInfoWindow.setContent(iwBox);
                activeInfoWindow.open(mapInstance, marker);
            }
        }

        function applyMapMode(expanded) {
            isExpanded = expanded;
            card.classList.toggle('is-expanded', expanded);
            listWrap.style.display = expanded ? 'flex' : 'none';
            expandBtn.textContent = expanded
                ? '🗺️ 지도 접기 ▲'
                : (places.length > 1 ? `🗺️ 지도 펼치기 (${places.length}곳)` : '🗺️ 지도 크게 보기');

            if (mapInstance && global.kakao && global.kakao.maps) {
                mapInstance.setDraggable(expanded);
                mapInstance.setZoomable(expanded);
                setTimeout(() => {
                    mapInstance.relayout();
                    if (expanded && places.length > 1) {
                        const bounds = new global.kakao.maps.LatLngBounds();
                        places.forEach((p) => {
                            if (p.lat && p.lng) bounds.extend(new global.kakao.maps.LatLng(p.lat, p.lng));
                        });
                        mapInstance.setBounds(bounds);
                    } else {
                        mapInstance.setCenter(new global.kakao.maps.LatLng(primary.lat, primary.lng));
                        mapInstance.setLevel(4);
                    }
                }, 60);
            }
        }

        expandBtn.addEventListener('click', () => {
            applyMapMode(!isExpanded);
        });

        // 카카오맵 SDK 지연 로드 및 초기 모드(단일 잠금 vs 다중 펼침) 반영
        if (data.kakaoJsKey) {
            loadKakaoMapsSdk(data.kakaoJsKey)
                .then((kMaps) => {
                    mapFallback.style.display = 'none';
                    const centerPos = new kMaps.LatLng(primary.lat, primary.lng);
                    mapInstance = new kMaps.Map(mapCanvas, {
                        center: centerPos,
                        level: 4,
                        draggable: isExpanded,
                        scrollwheel: isExpanded
                    });
                    const zoomCtrl = new kMaps.ZoomControl();
                    mapInstance.addControl(zoomCtrl, kMaps.ControlPosition.RIGHT);

                    activeInfoWindow = new kMaps.InfoWindow({ removable: true });
                    const bounds = new kMaps.LatLngBounds();
                    markers = places.map((pl, idx) => {
                        const pos = new kMaps.LatLng(pl.lat, pl.lng);
                        bounds.extend(pos);
                        const marker = new kMaps.Marker({
                            map: mapInstance,
                            position: pos,
                            title: pl.name
                        });
                        kMaps.event.addListener(marker, 'click', () => {
                            if (!isExpanded) applyMapMode(true);
                            listWrap.querySelectorAll('.jg-map-place-item').forEach((el, i) => {
                                el.classList.toggle('is-active', i === idx);
                            });
                            focusPlaceOnMap(idx);
                        });
                        return marker;
                    });
                    if (isExpanded && places.length > 1) {
                        mapInstance.setBounds(bounds);
                    }
                })
                .catch(() => {
                    mapCanvas.style.display = 'none';
                    mapFallback.style.display = 'flex';
                });
        } else {
            mapCanvas.style.display = 'none';
            mapFallback.style.display = 'flex';
        }
    }

    global.JGSearchMapWidget = {
        render,
        loadSdk: loadKakaoMapsSdk,
        createPlaceItemCard
    };
})(window);
