/**
 * JG Portal 통합 관리자 센터 - 통합 관제 홈 (한눈 요약 & 이상징후) 모듈
 * admin-overview-home.js
 */
(function () {
    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function setText(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function applySignalTone(elId, level) {
        const el = document.getElementById(elId);
        if (!el) return;
        if (level === 'ok') el.style.color = '#15803d';
        else if (level === 'warn') el.style.color = '#b45309';
        else if (level === 'error') el.style.color = '#b91c1c';
        else el.style.color = '#0f172a';
    }

    async function loadOverviewHomeBriefing() {
        const checkedEl = document.getElementById('overviewHomeCheckedAt');
        if (checkedEl) checkedEl.textContent = '최신 서버·서비스 상태를 불러오는 중...';

        try {
            const res = await fetch('/api/admin/overview-briefing', { cache: 'no-store' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!data || !data.success) throw new Error('INVALID_RESPONSE');

            if (checkedEl) {
                checkedEl.textContent = `마지막 확인: ${data.checkedAt || '-'}`;
            }

            // 1. 4대 핵심 인프라 신호등
            const h = data.health || {};
            const p = h.primary || {};
            const pOk = p.status === 'ok';
            setText('ovSigPrimary', pOk ? '🟢 정상 운영 중' : '🟡 점검 필요');
            applySignalTone('ovSigPrimary', pOk ? 'ok' : 'warn');
            const diskStr = typeof p.diskPct === 'number' ? `디스크 ${p.diskPct}%` : '디스크 -';
            const pm2Str = p.pm2Total ? `PM2 ${p.pm2Online}/${p.pm2Total}` : 'PM2 확인';
            setText('ovSigPrimarySub', `${pm2Str} · RAM ${p.memPct ?? '-'}% · ${diskStr}`);

            const s = h.secondary || {};
            setText('ovSigSecondary', s.online ? '🟢 연결 정상' : '🟡 응답 없음');
            applySignalTone('ovSigSecondary', s.online ? 'ok' : 'warn');
            setText('ovSigSecondarySub', s.online ? 'HP 노트북 · 가족 위키 응답 중' : '절전 또는 LAN 연결 점검 필요');

            const t = h.tunnel || {};
            setText('ovSigTunnel', t.status === 'ok' ? '🟢 외부 접속 정상' : '🟡 확인 필요');
            applySignalTone('ovSigTunnel', t.status === 'ok' ? 'ok' : 'warn');
            setText('ovSigTunnelSub', t.online
                ? 'cloudflared 온라인 · https://j-jg.cc'
                : (t.pm2Available === false ? 'PM2 조회 실패 · 터널 상태 확인 필요' : '터널 프로세스 중지 또는 미감지'));

            const b = h.backup || {};
            if (b.found) {
                const bOk = b.status === 'ok';
                setText('ovSigBackup', bOk ? '🟢 최신 백업 확보' : '🟡 백업 경과');
                applySignalTone('ovSigBackup', bOk ? 'ok' : 'warn');
                setText('ovSigBackupSub', `${b.ageHours}시간 전 (${b.latestAt || '-'})`);
            } else {
                setText('ovSigBackup', '🟡 백업 파일 확인 필요');
                applySignalTone('ovSigBackup', 'warn');
                setText('ovSigBackupSub', '통합 백업 센터에서 백업을 점검하세요');
            }

            // 2. 이상징후 & 활성 공지 배너 영역
            const alertsBox = document.getElementById('overviewHomeAlertsBox');
            if (alertsBox) {
                const parts = [];
                if (data.activeNotice && data.activeNotice.message) {
                    parts.push(
                        `<div style="display:flex; align-items:center; justify-content:space-between; gap:0.6rem; flex-wrap:wrap; padding:0.65rem 0.85rem; border-radius:0.65rem; background:#eff6ff; border:1px solid #bfdbfe; color:#1e40af; font-size:0.83rem; margin-bottom:0.55rem;">` +
                        `<span>📢 <strong>게시 중인 가족 공지:</strong> ${esc(data.activeNotice.message)}</span>` +
                        `<button type="button" class="btn-admin btn-admin-outline btn-admin-sm" onclick="switchAdminTabAndSub('tab-modules', 'subpane-modules-notice')">수정</button>` +
                        `</div>`
                    );
                }

                const alerts = Array.isArray(data.alerts) ? data.alerts : [];
                if (alerts.length === 0) {
                    parts.push(
                        `<div style="padding:0.7rem 0.9rem; border-radius:0.65rem; background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; font-size:0.84rem; font-weight:600;">` +
                        `✅ 감지된 이상징후가 없습니다. 모든 핵심 서비스가 안정적으로 동작 중입니다.` +
                        `</div>`
                    );
                } else {
                    parts.push(alerts.map((a) => {
                        const isErr = a.level === 'error';
                        const bg = isErr ? '#fef2f2' : '#fffbeb';
                        const bd = isErr ? '#fecaca' : '#fde68a';
                        const fg = isErr ? '#991b1b' : '#92400e';
                        const icon = isErr ? '🔴' : '🟡';
                        const tab = esc(a.targetTab || 'tab-overview');
                        const sub = esc(a.targetSub || 'subpane-overview-processes');
                        return (
                            `<div style="display:flex; align-items:center; justify-content:space-between; gap:0.6rem; flex-wrap:wrap; padding:0.65rem 0.85rem; border-radius:0.65rem; background:${bg}; border:1px solid ${bd}; color:${fg}; font-size:0.83rem; margin-bottom:0.45rem;">` +
                            `<div style="min-width:0;"><strong>${icon} ${esc(a.title)}</strong><div style="font-size:0.76rem; opacity:0.9; margin-top:0.12rem;">${esc(a.detail)}</div></div>` +
                            `<button type="button" class="btn-admin btn-admin-outline btn-admin-sm" onclick="switchAdminTabAndSub('${tab}', '${sub}')">바로 확인</button>` +
                            `</div>`
                        );
                    }).join(''));
                }
                alertsBox.innerHTML = parts.join('');
            }

            // 3. 오늘의 가족 서비스 KPI (오늘 건수 + 누적/최근 활동 일자 함께 표시)
            const k = data.kpis || {};
            const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');
            setText('ovKpiUsers', `${fmt(k.usersCount)}명`);
            setText('ovKpiUsersSub', `오늘 로그인 실패 ${fmt(k.loginFailToday)}건`);
            setText('ovKpiAi', `${fmt(k.aiTodayCount)}건`);
            setText('ovKpiAiSub', `누적 ${fmt(k.aiTotalCount)}건${k.aiLatestAt ? ` · 최근 ${k.aiLatestAt}` : ''}`);
            setText('ovKpiBlood', `${fmt(k.bloodTodayCount)}건`);
            setText('ovKpiBloodSub', `누적 ${fmt(k.bloodTotalCount)}건${k.bloodLatestAt ? ` · 최근 ${k.bloodLatestAt}` : ''}`);
            setText('ovKpiNews', `${fmt(k.newsTodayCount)}건`);
            setText('ovKpiNewsSub', `누적 ${fmt(k.newsTotalCount)}건`);
            setText('ovKpiAlbum', `${fmt(k.albumTotalCount)}장`);
            setText('ovKpiAlbumSub', `게시물 ${fmt(k.albumPostsCount)}개`);
            setText('ovKpiStudy', `${fmt(k.studyTodayCount)}건`);
            setText('ovKpiStudySub', `누적 ${fmt(k.studyTotalCount)}건${k.studyLatestAt ? ` · 최근 ${k.studyLatestAt}` : ''}`);
        } catch (err) {
            if (checkedEl) checkedEl.textContent = '상태 정보를 불러오지 못했습니다. 새로고침을 눌러주세요.';
        }
    }

    async function runOverviewQuickAction(actionKey, btnEl) {
        const endpoints = {
            backup: { url: '/api/admin/backup/run', label: '전체 DB 백업' },
            news: { url: '/api/admin/news/trigger', label: '뉴스 즉시 수집' },
            weather: { url: '/api/admin/schedulers/weather_refresh/run', label: '날씨 캐시 갱신' }
        };
        const target = endpoints[actionKey];
        if (!target) return;

        const origText = btnEl ? btnEl.textContent : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = `⏳ ${target.label} 실행 중...`;
        }
        try {
            const res = await fetch(target.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success !== false) {
                if (typeof window.showAdminToast === 'function') {
                    window.showAdminToast(data.message || `${target.label} 요청이 완료되었습니다.`, 'success');
                } else {
                    alert(data.message || `${target.label} 요청이 완료되었습니다.`);
                }
                setTimeout(loadOverviewHomeBriefing, 800);
            } else {
                const msg = data.message || `${target.label} 실행에 실패했습니다.`;
                if (typeof window.showAdminToast === 'function') window.showAdminToast(msg, 'error');
                else alert(msg);
            }
        } catch (e) {
            if (typeof window.showAdminToast === 'function') {
                window.showAdminToast(`${target.label} 요청 중 통신 오류가 발생했습니다.`, 'error');
            }
        } finally {
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.textContent = origText;
            }
        }
    }

    window.loadOverviewHomeBriefing = loadOverviewHomeBriefing;
    window.runOverviewQuickAction = runOverviewQuickAction;
})();
