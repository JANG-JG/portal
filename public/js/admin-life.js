/**
 * JG Portal 통합 관리자 센터 - 생활·가족 도구 (tab-life) 프론트엔드 모듈
 * admin-life.js
 */
(function () {
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(v) : String(v ?? ''));

    function setText(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    }

    async function loadAdminLifeSummary() {
        try {
            const res = await fetch('/api/admin/life/summary', { credentials: 'same-origin' });
            const data = await res.json();
            if (!data.success) throw new Error(data.message || '조회 실패');

            renderCalendarSection(data.calendar || {});
            renderMemoSection(data.memo || {});
            renderKindergartenSection(data.kindergarten || {});
        } catch (err) {
            const calBody = document.getElementById('lifeCalUpcomingBody');
            if (calBody) calBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:1.25rem; color:#ef4444;">현황을 불러오지 못했습니다.</td></tr>`;
        }
    }

    function renderCalendarSection(cal) {
        const s = cal.stats || {};
        setText('lifeCalTotal', `${s.total || 0}건`);
        setText('lifeCalFamily', `${s.familyCount || 0}건`);
        setText('lifeCalUpcoming', `${s.upcomingCount || 0}건`);
        setText('lifeCalNotify', `${s.notifyCount || 0}건`);

        const badgeWrap = document.getElementById('lifeCalByUserBadges');
        if (badgeWrap) {
            const list = cal.byUser || [];
            badgeWrap.innerHTML = list.length
                ? list.map((u) => `<span class="badge-admin-chip">👤 ${esc(u.userId)}: <strong>${Number(u.cnt || 0)}건</strong></span>`).join('')
                : '<span style="font-size:0.82rem; color:#64748b;">등록된 일정 통계가 없습니다.</span>';
        }

        const tbody = document.getElementById('lifeCalUpcomingBody');
        if (!tbody) return;
        const rows = cal.upcomingEvents || [];
        if (!rows.length) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.25rem; color:#64748b;">등록된 가족 공유 또는 본인 일정이 없습니다.</td></tr>';
            return;
        }
        tbody.innerHTML = rows.map((ev) => {
            const scopeBadge = ev.isFamily
                ? '<span class="badge-online">가족 공유</span>'
                : '<span class="badge-admin-chip">본인</span>';
            const notifyLabel = ev.notifyTiming && ev.notifyTiming !== 'none' ? `🔔 ${esc(ev.notifyTiming)}` : '없음';
            const stateLabel = ev.isCompleted ? '✅ 완료' : (ev.isPast ? '📅 지난 일정' : '⏳ 예정');
            return `<tr>
                <td><strong>${esc(ev.date)}</strong> ${ev.time ? `<span style="color:#64748b; font-size:0.8rem;">${esc(ev.time)}</span>` : ''}</td>
                <td>${scopeBadge} <span style="font-size:0.78rem; color:#64748b;">${esc(ev.category)}</span></td>
                <td>${esc(ev.title)}</td>
                <td style="font-size:0.82rem;">${notifyLabel}</td>
                <td style="font-size:0.82rem;">${stateLabel}</td>
            </tr>`;
        }).join('');
    }

    function formatMemoCategory(cat) {
        const map = {
            idea: '💡 아이디어',
            todo: '✅ 할 일',
            important: '⭐ 중요',
            scrap: '📰 스크랩',
            news: '📰 뉴스 스크랩',
            shopping: '🛒 장보기',
            general: '📝 일반'
        };
        const key = String(cat || '').trim().toLowerCase();
        return map[key] || String(cat || '일반');
    }

    function renderMemoSection(memo) {
        const s = memo.stats || {};
        const cats = memo.byCategory || [];
        const users = memo.byUser || [];
        setText('lifeMemoTotal', `${s.total || 0}건`);
        setText('lifeMemoPinned', `${s.pinnedCount || 0}건`);
        setText('lifeMemoCatCount', `${cats.length}개`);
        setText('lifeMemoUserCount', `${users.length}명`);

        const distWrap = document.getElementById('lifeMemoDistribution');
        if (distWrap) {
            const chips = [
                ...cats.map((c) => `<span class="badge-admin-chip">${esc(formatMemoCategory(c.category))}: <strong>${Number(c.cnt || 0)}</strong></span>`),
                ...users.map((u) => `<span class="badge-admin-chip">👤 ${esc(u.userId)}: <strong>${Number(u.cnt || 0)}건</strong></span>`)
            ];
            distWrap.innerHTML = chips.length ? chips.join('') : '<span style="font-size:0.82rem; color:#64748b;">메모 분포 데이터가 없습니다.</span>';
        }

        const tbody = document.getElementById('lifeMemoMyBody');
        if (!tbody) return;
        const rows = memo.myMemos || [];
        if (!rows.length) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1.25rem; color:#64748b;">관리자 본인 메모가 없습니다.</td></tr>';
            return;
        }
        tbody.innerHTML = rows.map((m) => `<tr>
            <td>${m.isPinned ? '📌 고정' : '-'}</td>
            <td><span class="badge-admin-chip">${esc(formatMemoCategory(m.category))}</span></td>
            <td><strong>${esc(m.title)}</strong></td>
            <td style="font-size:0.82rem; color:#64748b;">${esc((m.updatedAt || '').slice(0, 16))}</td>
        </tr>`).join('');
    }

    function renderKindergartenSection(kg) {
        const cfg = kg.config || {};
        const st = kg.status || {};
        const isRunning = Boolean(st.isRunning || st.running);
        setText('lifeKgRunState', isRunning ? '🔄 수집 실행 중' : '🟢 대기 중');
        setText('lifeKgAccount', cfg.userId || (cfg.hasCredentials ? '설정됨' : '미설정'));
        const boards = Array.isArray(cfg.targetBoards) ? cfg.targetBoards : [];
        setText('lifeKgBoardsCount', `${boards.length}개`);
        setText('lifeKgSavePath', cfg.hddBasePath || '기본 경로');

        const logBox = document.getElementById('lifeKgLogBox');
        if (logBox) {
            const recentLogs = Array.isArray(st.logs) ? st.logs.join('\n') : (st.lastOutput || st.message || '최근 실행 로그가 없습니다.');
            logBox.textContent = recentLogs || '최근 실행 로그가 없습니다.';
        }
    }

    async function runAdminKindergartenCrawl() {
        const btn = document.getElementById('lifeKgRunBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await fetch('/api/kindergarten/run', { method: 'POST', credentials: 'same-origin' });
            const data = await res.json();
            if (typeof showToast === 'function') {
                showToast(data.message || (data.success ? '유치원 사진 수집을 시작했습니다.' : '수집 실행 실패'), data.success ? 'success' : 'error');
            }
            await loadAdminLifeSummary();
        } catch (err) {
            if (typeof showToast === 'function') showToast('유치원 사진 수집 실행 요청 중 오류가 발생했습니다.', 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function loadAdminKindergartenHistoryLog() {
        const logBox = document.getElementById('lifeKgLogBox');
        if (logBox) logBox.textContent = '누적 이력 로그를 불러오는 중...';
        try {
            const res = await fetch('/api/kindergarten/history-log', { credentials: 'same-origin' });
            const data = await res.json();
            if (logBox) {
                logBox.textContent = data.success ? (data.log || '기록된 누적 로그가 없습니다.') : (data.error || '로그 조회 실패');
            }
        } catch (err) {
            if (logBox) logBox.textContent = '누적 로그 조회 중 오류가 발생했습니다.';
        }
    }

    window.loadAdminLifeSummary = loadAdminLifeSummary;
    window.runAdminKindergartenCrawl = runAdminKindergartenCrawl;
    window.loadAdminKindergartenHistoryLog = loadAdminKindergartenHistoryLog;
})();
