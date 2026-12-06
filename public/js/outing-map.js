/**
 * 🗺️ 우리 가족 나들이·맛집 지도 렌더러 (1순위: 카카오맵 JS SDK · 2순위: Leaflet 폴백)
 * - 좌표가 있는 장소들을 상태별 컬러 마커로 표시하고, XSS 안전한 정보창 + 길찾기 링크 제공
 */
(function (global) {
    'use strict';

    let kakaoSdkPromise = null;
    let kakaoMap = null;
    let kakaoMarkers = [];
    let kakaoActiveInfo = null;

    let leafletMap = null;
    let leafletLayer = null;

    function esc(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function markerColor(place) {
        if (place.revisit_badge) return '#d97706';
        if (place.status === 'visited' || place.status === 'favorite') return '#059669';
        return '#0f172a';
    }

    function buildPopupHtml(p) {
        const query = encodeURIComponent(`${p.name}${p.region ? ' ' + p.region : ''}`);
        const naverUrl = `https://map.naver.com/p/search/${query}`;
        const kakaoUrl = `https://map.kakao.com/link/to/${encodeURIComponent(p.name)},${p.lat},${p.lng}`;
        const tmapUrl = `https://apis.openapi.sk.com/tmap/app/routes?appKey=&name=${encodeURIComponent(p.name)}&lon=${p.lng}&lat=${p.lat}`;

        return `
            <div style="min-width:190px;max-width:250px;padding:10px 12px;font-family:Pretendard,sans-serif;line-height:1.4;">
                <div style="font-size:11px;color:#64748b;margin-bottom:2px;">${esc(p.category)}${p.revisit_badge ? ' · ⭐ 재방문 강추' : ''}</div>
                <div style="font-size:14px;font-weight:700;color:#0f172a;margin-bottom:4px;word-break:keep-all;">${esc(p.name)}</div>
                ${p.address ? `<div style="font-size:11.5px;color:#475569;margin-bottom:6px;word-break:keep-all;">${esc(p.address)}</div>` : ''}
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <a href="${naverUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:#0f172a;font-weight:600;text-decoration:underline;">네이버지도</a>
                    <a href="${kakaoUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:#0f172a;font-weight:600;text-decoration:underline;">카카오맵</a>
                    <a href="${tmapUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:#0f172a;font-weight:600;text-decoration:underline;">티맵</a>
                </div>
            </div>
        `;
    }

    function updateNotice(places, withCoords, engineLabel) {
        const noticeEl = document.getElementById('mapCoordNotice');
        if (!noticeEl) return;
        const total = (places || []).length;
        noticeEl.textContent = withCoords.length > 0
            ? `[${engineLabel}] 총 ${total}개 중 좌표가 등록된 ${withCoords.length}개 장소를 표시하고 있어요. (검정: 가고 싶은 곳 · 초록: 다녀온 곳 · 노랑: 재방문 강추)`
            : `[${engineLabel}] 좌표가 등록된 장소가 아직 없습니다. 장소를 저장할 때 지역이나 주소를 함께 넣으면 지도에 자동으로 표시돼요.`;
    }

    // ===== 1순위: 카카오맵 JS SDK =====
    function loadKakaoSdk(appKey) {
        if (!appKey) return Promise.reject(new Error('KAKAO_JS_KEY 없음'));
        if (global.kakao && global.kakao.maps && global.kakao.maps.LatLng) {
            return Promise.resolve(global.kakao.maps);
        }
        if (kakaoSdkPromise) return kakaoSdkPromise;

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
                reject(new Error('카카오맵 SDK 로드 실패'));
            };
            document.head.appendChild(script);
        });
        return kakaoSdkPromise;
    }

    function createKakaoPinImage(maps, color) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="34" viewBox="0 0 26 34"><path d="M13 1C6.4 1 1 6.4 1 13c0 8.8 12 20 12 20s12-11.2 12-20C25 6.4 19.6 1 13 1z" fill="${color}" stroke="#ffffff" stroke-width="2"/><circle cx="13" cy="13" r="4.5" fill="#ffffff"/></svg>`;
        const uri = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
        return new maps.MarkerImage(uri, new maps.Size(26, 34), { offset: new maps.Point(13, 34) });
    }

    function renderKakao(maps, places, withCoords) {
        const container = document.getElementById('outingMapCanvas');
        if (!container) return;

        if (leafletMap) {
            try { leafletMap.remove(); } catch (_) {}
            leafletMap = null;
            leafletLayer = null;
            container.innerHTML = '';
        }

        if (!kakaoMap) {
            kakaoMap = new maps.Map(container, {
                center: new maps.LatLng(36.35, 127.38),
                level: 9
            });
            kakaoMap.addControl(new maps.ZoomControl(), maps.ControlPosition.RIGHT);
            maps.event.addListener(kakaoMap, 'click', () => {
                if (kakaoActiveInfo) {
                    kakaoActiveInfo.close();
                    kakaoActiveInfo = null;
                }
            });
        }

        for (const m of kakaoMarkers) m.setMap(null);
        kakaoMarkers = [];
        if (kakaoActiveInfo) {
            kakaoActiveInfo.close();
            kakaoActiveInfo = null;
        }

        const bounds = new maps.LatLngBounds();

        for (const p of withCoords) {
            const pos = new maps.LatLng(p.lat, p.lng);
            const marker = new maps.Marker({
                position: pos,
                image: createKakaoPinImage(maps, markerColor(p)),
                title: p.name
            });
            marker.setMap(kakaoMap);

            const infoWindow = new maps.InfoWindow({
                content: buildPopupHtml(p),
                removable: true
            });

            maps.event.addListener(marker, 'click', () => {
                if (kakaoActiveInfo) kakaoActiveInfo.close();
                infoWindow.open(kakaoMap, marker);
                kakaoActiveInfo = infoWindow;
            });

            kakaoMarkers.push(marker);
            bounds.extend(pos);
        }

        setTimeout(() => {
            if (!kakaoMap) return;
            kakaoMap.relayout();
            if (withCoords.length === 1) {
                kakaoMap.setCenter(new maps.LatLng(withCoords[0].lat, withCoords[0].lng));
                kakaoMap.setLevel(4);
            } else if (withCoords.length > 1) {
                kakaoMap.setBounds(bounds, 36, 36, 36, 36);
            }
        }, 80);

        updateNotice(places, withCoords, '카카오맵');
    }

    // ===== 2순위: Leaflet (OSM) 자동 폴백 =====
    function ensureLeaflet() {
        if (leafletMap) return leafletMap;
        if (typeof global.L === 'undefined') return null;
        const container = document.getElementById('outingMapCanvas');
        if (!container) return null;

        leafletMap = global.L.map(container, {
            center: [36.35, 127.38],
            zoom: 8,
            zoomControl: true
        });
        global.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap'
        }).addTo(leafletMap);
        leafletLayer = global.L.layerGroup().addTo(leafletMap);
        return leafletMap;
    }

    function renderLeaflet(places, withCoords) {
        const map = ensureLeaflet();
        const noticeEl = document.getElementById('mapCoordNotice');
        if (!map || !leafletLayer) {
            if (noticeEl) noticeEl.textContent = '지도 라이브러리를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.';
            return;
        }

        leafletLayer.clearLayers();
        const bounds = [];

        for (const p of withCoords) {
            const marker = global.L.circleMarker([p.lat, p.lng], {
                radius: 9,
                fillColor: markerColor(p),
                color: '#ffffff',
                weight: 2,
                opacity: 1,
                fillOpacity: 0.92
            });
            marker.bindPopup(buildPopupHtml(p));
            marker.addTo(leafletLayer);
            bounds.push([p.lat, p.lng]);
        }

        setTimeout(() => {
            map.invalidateSize();
            if (bounds.length === 1) {
                map.setView(bounds[0], 14);
            } else if (bounds.length > 1) {
                map.fitBounds(bounds, { padding: [28, 28], maxZoom: 14 });
            }
        }, 60);

        updateNotice(places, withCoords, 'OpenStreetMap 폴백');
    }

    function render(places, kakaoJsKey) {
        const withCoords = (places || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
        const appKey = String(kakaoJsKey || '').trim();

        if (appKey) {
            loadKakaoSdk(appKey)
                .then((maps) => renderKakao(maps, places, withCoords))
                .catch(() => renderLeaflet(places, withCoords));
        } else {
            renderLeaflet(places, withCoords);
        }
    }

    global.OutingMap = { render };
})(window);
