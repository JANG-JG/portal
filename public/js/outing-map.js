/**
 * 🗺️ 우리 가족 나들이·맛집 지도 렌더러 (Leaflet)
 * - 좌표가 있는 장소들을 상태별 컬러 마커로 표시하고, XSS 안전한 팝업 제공
 */
(function (global) {
    let mapInstance = null;
    let markerLayer = null;

    function esc(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function ensureMap() {
        if (mapInstance) return mapInstance;
        if (typeof global.L === 'undefined') return null;
        const container = document.getElementById('outingMapCanvas');
        if (!container) return null;

        mapInstance = global.L.map(container, {
            center: [37.45, 127.1],
            zoom: 10,
            zoomControl: true
        });

        global.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap'
        }).addTo(mapInstance);

        markerLayer = global.L.layerGroup().addTo(mapInstance);
        return mapInstance;
    }

    function markerColor(place) {
        if (place.revisit_badge) return '#d97706';
        if (place.status === 'visited' || place.status === 'favorite') return '#059669';
        return '#0f172a';
    }

    function render(places) {
        const map = ensureMap();
        const noticeEl = document.getElementById('mapCoordNotice');
        if (!map || !markerLayer) {
            if (noticeEl) noticeEl.textContent = '지도 라이브러리를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.';
            return;
        }

        markerLayer.clearLayers();
        const withCoords = (places || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
        const bounds = [];

        for (const p of withCoords) {
            const color = markerColor(p);
            const marker = global.L.circleMarker([p.lat, p.lng], {
                radius: 9,
                fillColor: color,
                color: '#ffffff',
                weight: 2,
                opacity: 1,
                fillOpacity: 0.92
            });

            const naverUrl = `https://map.naver.com/p/search/${encodeURIComponent(p.name + (p.region ? ' ' + p.region : ''))}`;
            const kakaoUrl = `https://map.kakao.com/link/to/${encodeURIComponent(p.name)},${p.lat},${p.lng}`;

            const popupHtml = `
                <div style="min-width:170px;font-family:Pretendard,sans-serif;">
                    <div style="font-size:11px;color:#64748b;margin-bottom:2px;">${esc(p.category)}${p.revisit_badge ? ' · ⭐ 재방문 강추' : ''}</div>
                    <div style="font-size:14px;font-weight:700;color:#0f172a;margin-bottom:4px;">${esc(p.name)}</div>
                    ${p.address ? `<div style="font-size:11.5px;color:#475569;margin-bottom:6px;">${esc(p.address)}</div>` : ''}
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <a href="${naverUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:#0f172a;font-weight:600;text-decoration:underline;">네이버지도</a>
                        <a href="${kakaoUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:#0f172a;font-weight:600;text-decoration:underline;">카카오맵</a>
                    </div>
                </div>
            `;
            marker.bindPopup(popupHtml);
            marker.addTo(markerLayer);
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

        if (noticeEl) {
            const total = (places || []).length;
            noticeEl.textContent = withCoords.length > 0
                ? `총 ${total}개 중 좌표가 등록된 ${withCoords.length}개 장소를 지도에 표시하고 있어요. (검정: 가고 싶은 곳 · 초록: 다녀온 곳 · 노랑: 재방문 강추)`
                : '좌표가 등록된 장소가 아직 없습니다. 장소를 저장할 때 지역이나 주소를 함께 넣으면 지도에 자동으로 표시돼요.';
        }
    }

    global.OutingMap = { render };
})(window);
