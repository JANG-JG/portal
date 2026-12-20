/**
 * 🗺️ 포털 메인 홈 '이번 주말 나들이·맛집' 미니 카드 렌더러 (portal-outing-widget.js)
 * - /api/outing/recommendations/weekend 에서 주말 날씨 1줄 + 추천 장소 최대 2곳 표시
 * - 클릭 시 /outing 으로 이동, 오류/미로그인 시에도 깔끔한 기본 안내 유지
 */
(function () {
    'use strict';

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    async function loadPortalOutingWidget() {
        const wxEl = document.getElementById('portalOutingMiniWeather');
        const listEl = document.getElementById('portalOutingMiniList');
        const hintEl = document.getElementById('portalOutingMiniHint');
        if (!wxEl || !listEl) return;

        try {
            const res = await fetch('/api/outing/recommendations/weekend', {
                credentials: 'same-origin'
            });
            if (!res.ok) throw new Error('load failed');
            const payload = await res.json();
            const data = payload && payload.data;
            if (!data) throw new Error('empty');

            const sat = data.weather?.sat;
            const sun = data.weather?.sun;
            const wxParts = [];
            if (sat) wxParts.push(`토 ${sat.icon || ''}${sat.condition || ''} ${sat.min || ''}~${sat.max || ''}`);
            if (sun) wxParts.push(`일 ${sun.icon || ''}${sun.condition || ''} ${sun.min || ''}~${sun.max || ''}`);
            wxEl.textContent = wxParts.length > 0
                ? wxParts.join(' · ')
                : `${data.weekend_sat?.slice(5) || ''}~${data.weekend_sun?.slice(5) || ''} 주말 추천`;

            const candidates = Array.isArray(data.candidates) ? data.candidates.slice(0, 2) : [];
            if (candidates.length === 0) {
                listEl.innerHTML = '<div class="portal-outing-mini-empty">근교 맛집·아이 동반 장소를 바로 찾아보세요.</div>';
                return;
            }

            listEl.innerHTML = candidates.map((c) => {
                const badge = c.is_discovered ? '근교 추천' : '내 찜';
                const driveTxt = Number.isFinite(Number(c.drive_min)) ? ` · 차 약 ${c.drive_min}분` : '';
                const meta = [c.category || '나들이', c.region || ''].filter(Boolean).join(' · ') + driveTxt;
                return `
                    <a href="/outing" class="portal-outing-mini-item">
                        <div class="portal-outing-mini-body">
                            <div class="portal-outing-mini-name">${esc(c.name)}</div>
                            <div class="portal-outing-mini-meta">${esc(meta)}</div>
                        </div>
                        <span class="portal-outing-mini-badge">${esc(badge)}</span>
                    </a>
                `;
            }).join('');

            if (hintEl && data.calendar?.freeDays?.length > 0) {
                hintEl.textContent = `일정 여유: ${data.calendar.freeDays.join('·')}`;
            }
        } catch (_) {
            wxEl.textContent = '주말 나들이와 근교 맛집을 바로 찾아보세요.';
            listEl.innerHTML = '';
        }
    }

    document.addEventListener('DOMContentLoaded', loadPortalOutingWidget);
})();
