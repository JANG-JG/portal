/**
 * JG Portal 통합 관리자 센터 - PM2 콘솔 로그, 텔레그램 테스트, 전체 DB 백업 모듈
 * admin-monitor-logs.js
 */

// 7. PM2 실시간 서버 콘솔 로그 조회 (최신 50줄) 및 실시간 필터
let rawPm2Logs = '';
let currentPm2FilterLevel = 'all';

function setPm2LogFilter(level) {
    currentPm2FilterLevel = level;
    ['btnFilterAll', 'btnFilterError', 'btnFilterWarn'].forEach(id => {
        const btn = document.getElementById(id);
        if (!btn) return;
        const isActive = (id === 'btnFilterAll' && level === 'all') ||
                         (id === 'btnFilterError' && level === 'error') ||
                         (id === 'btnFilterWarn' && level === 'warn');
        btn.style.background = isActive ? (level === 'error' ? '#ef4444' : level === 'warn' ? '#d97706' : '#2563eb') : 'transparent';
        btn.style.color = isActive ? '#fff' : (id === 'btnFilterError' ? '#ef4444' : id === 'btnFilterWarn' ? '#d97706' : '#64748b');
    });
    filterPm2ConsoleLogs();
}

let currentPm2LogOrder = 'bottom'; // 'bottom' (터미널 방식: 아래가 최신) | 'top' (최신순: 위가 최신)

function togglePm2LogOrder() {
    currentPm2LogOrder = currentPm2LogOrder === 'bottom' ? 'top' : 'bottom';
    const btn = document.getElementById('btnToggleLogOrder');
    if (btn) {
        btn.textContent = currentPm2LogOrder === 'bottom' ? '⬇️ 터미널순' : '⬆️ 최신순';
    }
    filterPm2ConsoleLogs();
}

function scrollPm2LogsToBottom() {
    const consoleEl = document.getElementById('pm2LogConsole');
    if (!consoleEl) return;
    if (currentPm2LogOrder === 'bottom') {
        requestAnimationFrame(() => {
            consoleEl.scrollTop = consoleEl.scrollHeight;
            setTimeout(() => {
                consoleEl.scrollTop = consoleEl.scrollHeight;
            }, 50);
        });
    }
}

function filterPm2ConsoleLogs() {
    const consoleEl = document.getElementById('pm2LogConsole');
    const searchInput = document.getElementById('pm2LogSearchInput');
    if (!consoleEl) return;
    const keyword = searchInput ? searchInput.value.trim().toLowerCase() : '';
    if (!rawPm2Logs) {
        consoleEl.textContent = '현재 기록된 로그가 없습니다.';
        return;
    }
    const lines = rawPm2Logs.split('\n');
    const filtered = lines.filter(line => {
        const lower = line.toLowerCase();
        if (currentPm2FilterLevel === 'error') {
            const isError = lower.includes('error') || lower.includes('err') || 
                            lower.includes('failed') || lower.includes('fail') || 
                            lower.includes('exception') || lower.includes('alert') || 
                            line.includes('🚨') || line.includes('❌') || 
                            line.includes('오류') || line.includes('경보') || line.includes('실패');
            if (!isError) return false;
        }
        if (currentPm2FilterLevel === 'warn') {
            const isWarn = lower.includes('warn') || lower.includes('warning') || 
                           lower.includes('caution') || line.includes('⚠️') || 
                           line.includes('주의') || line.includes('경고');
            if (!isWarn) return false;
        }
        if (keyword && !lower.includes(keyword)) return false;
        return true;
    });

    if (currentPm2LogOrder === 'top') {
        filtered.reverse();
    }

    if (filtered.length === 0) {
        consoleEl.textContent = `[조건에 일치하는 로그 라인이 없습니다 (필터: ${currentPm2FilterLevel}, 검색어: '${keyword}')]`;
    } else {
        consoleEl.textContent = filtered.join('\n');
        if (currentPm2LogOrder === 'bottom') {
            scrollPm2LogsToBottom();
        } else {
            consoleEl.scrollTop = 0;
        }
    }
}

async function fetchPm2Logs() {
    const consoleEl = document.getElementById('pm2LogConsole');
    const selectEl = document.getElementById('pm2LogProcessSelect');
    const proc = selectEl ? selectEl.value : 'all';
    if (!consoleEl) return;

    try {
        const url = proc && proc !== 'all' 
            ? `/api/admin/pm2/logs?process=${encodeURIComponent(proc)}&lines=50`
            : `/api/admin/pm2/logs?lines=50`;
        const res = await fetch(url);
        const data = await res.json();
        if (data.success) {
            rawPm2Logs = stripAnsi(data.logs) || '현재 기록된 로그가 없습니다.';
            filterPm2ConsoleLogs();
        } else {
            consoleEl.textContent = '로그 로딩 실패: ' + (data.logs || '오류 발생');
        }
    } catch (err) {
        consoleEl.textContent = '로그 통신 오류: ' + err.message;
    }
}

// 8. PM2 로그 비우기 (flush)
async function clearPm2Logs() {
    const selectEl = document.getElementById('pm2LogProcessSelect');
    const proc = selectEl ? selectEl.value : 'all';
    const targetName = proc === 'all' ? '전체 PM2' : proc;
    if (!confirm(`[${targetName}] 로그 파일을 비우시겠습니까?`)) return;

    try {
        showToast(`[${targetName}] 로그 비우는 중...`);
        const res = await fetch('/api/admin/pm2/flush', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ processName: proc === 'all' ? '' : proc })
        });
        const data = await res.json();
        if (data.success) {
            showToast(data.message);
            fetchPm2Logs();
        } else {
            showToast(data.message, true);
        }
    } catch (err) {
        showToast('로그 비우기 실패: ' + err.message, true);
    }
}

// 8-1. 서버 장애 텔레그램 알림 연동 테스트 발송
async function testTelegramAlert() {
    if (!confirm('서버 장애 경보 텔레그램 봇으로 테스트 메시지를 발송하시겠습니까?')) return;
    try {
        showToast('텔레그램 테스트 메시지 전송 중...');
        const res = await fetch('/api/admin/system/test-telegram', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        if (data.success) {
            showToast('✅ ' + data.message);
        } else {
            showToast('❌ ' + data.message, true);
        }
    } catch (err) {
        showToast('텔레그램 테스트 실패: ' + err.message, true);
    }
}

// 9. 전체 DB 일괄 ZIP 다운로드
async function downloadAllDatabases() {
    showToast('전체 DB 백업 파일을 압축 생성 중입니다. 잠시만 기다려주세요...');
    try {
        const res = await fetch('/api/admin/backup/all');
        if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            throw new Error(errJson.message || `HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const nowStr = typeof window.formatAdminKst === 'function' ? window.formatAdminKst(new Date(), 'compact') : new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-:\s]/g, '');
        a.download = `jg_all_databases_${nowStr}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        showToast('✅ 전체 DB 백업 압축 파일(.zip) 다운로드가 완료되었습니다!');
    } catch (err) {
        console.error('[일괄 백업 다운로드 실패]', err);
        showToast('❌ 전체 DB 백업 실패: ' + err.message, true);
    }
}

Object.assign(window, {
    fetchPm2Logs, clearPm2Logs, setPm2LogFilter,
    filterPm2ConsoleLogs, togglePm2LogOrder, scrollPm2LogsToBottom,
    downloadAllDatabases, testTelegramAlert
});
