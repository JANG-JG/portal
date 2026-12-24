let currentBoards = {};
let statusPollInterval = null;

// 초기 데이터 로드
document.addEventListener('DOMContentLoaded', () => {
    loadConfig();
    fetchStatus();
    // 3초마다 상태 갱신
    statusPollInterval = setInterval(fetchStatus, 3000);
});

// 설정 로드
async function loadConfig() {
    try {
        const res = await fetch('/api/kindergarten/config');
        const data = await res.json();
        if (!data.success) return;

        const cfg = data.config;
        currentBoards = cfg.targetBoards || {};
        renderBoards();

        if (cfg.userIdMasked) {
            document.getElementById('userIdHint').innerText = `현재 저장된 아이디: ${cfg.userIdMasked} (보관 중)`;
        } else {
            document.getElementById('userIdHint').innerText = '아직 아이디가 등록되지 않았습니다.';
        }

        if (cfg.hddBasePath) {
            document.getElementById('hddPathDisplay').innerText = `${cfg.hddBasePath}/유치원_사진_다운로드`;
        }
    } catch (err) {
        console.error('설정 로드 실패:', err);
    }
}

// 반 목록 렌더링
function renderBoards() {
    const container = document.getElementById('boardListContainer');
    container.innerHTML = '';

    const keys = Object.keys(currentBoards);
    if (keys.length === 0) {
        container.innerHTML = '<div style="padding: 10px; font-size: 0.85rem; color: var(--text-sub); text-align: center;">등록된 게시판이 없습니다.</div>';
        return;
    }

    keys.forEach(name => {
        const url = currentBoards[name];
        const row = document.createElement('div');
        row.className = 'board-row';
        row.innerHTML = `
            <div class="board-info">
                <div class="board-name">${escapeHtml(name)}</div>
                <div class="board-url">${escapeHtml(url)}</div>
            </div>
            <button class="btn-sm btn-danger" onclick="removeBoard('${escapeHtml(name)}')">삭제</button>
        `;
        container.appendChild(row);
    });
}

// 반 추가
function addBoardRow() {
    const nameInput = document.getElementById('newBoardName');
    const urlInput = document.getElementById('newBoardUrl');
    const name = nameInput.value.trim();
    const url = urlInput.value.trim();

    if (!name || !url) {
        alert('반 이름과 게시판 URL을 모두 입력해주세요.');
        return;
    }

    currentBoards[name] = url;
    renderBoards();
    nameInput.value = '';
    urlInput.value = '';
}

// 반 삭제
function removeBoard(name) {
    if (!confirm(`'${name}' 게시판을 목록에서 제외하시겠습니까?`)) return;
    delete currentBoards[name];
    renderBoards();
}

// 반 목록 저장
async function saveBoards() {
    try {
        const res = await fetch('/api/kindergarten/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetBoards: currentBoards })
        });
        const data = await res.json();
        if (data.success) {
            alert('게시판 목록이 성공적으로 저장되었습니다.');
            loadConfig();
        } else {
            alert('저장 실패: ' + (data.error || '알 수 없는 오류'));
        }
    } catch (err) {
        alert('요청 중 오류 발생: ' + err.message);
    }
}

// 계정 정보 저장
async function saveCredentials(e) {
    e.preventDefault();
    const userId = document.getElementById('userIdInput').value.trim();
    const userPw = document.getElementById('userPwInput').value.trim();

    if (!userId && !userPw) {
        alert('변경할 아이디 또는 비밀번호를 입력해주세요.');
        return;
    }

    try {
        const body = {};
        if (userId) body.userId = userId;
        if (userPw) body.userPw = userPw;

        const res = await fetch('/api/kindergarten/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await res.json();
        if (data.success) {
            alert('계정 정보가 암호화되어 안전하게 저장되었습니다.');
            document.getElementById('userPwInput').value = '';
            loadConfig();
        } else {
            alert('저장 실패: ' + (data.error || '오류 발생'));
        }
    } catch (err) {
        alert('계정 저장 중 오류: ' + err.message);
    }
}

// 수집 실행
async function runCrawler() {
    if (!confirm('유치원 사진 자동 수집을 시작하시겠습니까?')) return;

    const btn = document.getElementById('btnRunCrawler');
    btn.disabled = true;

    try {
        const res = await fetch('/api/kindergarten/run', { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            fetchStatus();
        } else {
            alert('실행 실패: ' + (data.message || data.error));
            btn.disabled = false;
        }
    } catch (err) {
        alert('서버 요청 실패: ' + err.message);
        btn.disabled = false;
    }
}

// 상태 조회
async function fetchStatus() {
    try {
        const res = await fetch('/api/kindergarten/status');
        const data = await res.json();
        if (!data.success) return;

        const status = data.status;
        const badge = document.getElementById('statusBadge');
        const btn = document.getElementById('btnRunCrawler');
        const btnIcon = document.getElementById('btnIcon');
        const btnText = document.getElementById('btnText');

        if (status.isRunning) {
            badge.className = 'badge running';
            badge.innerText = '수집 진행 중 ⏳';
            btn.disabled = true;
            btnIcon.innerText = '⏳';
            btnText.innerText = '사진 수집 진행 중...';
        } else {
            btn.disabled = false;
            btnIcon.innerText = '▶';
            btnText.innerText = '사진 수집 시작';

            if (status.lastResult) {
                if (status.lastResult.success) {
                    badge.className = 'badge success';
                    badge.innerText = '정상 완료 ✅';
                } else {
                    badge.className = 'badge failed';
                    badge.innerText = '오류 발생 ⚠️';
                }
            } else {
                badge.className = 'badge';
                badge.innerText = '대기 중';
            }
        }

        // 마지막 결과 업데이트
        if (status.lastResult) {
            const r = status.lastResult;
            document.getElementById('lastRunStatus').innerText = r.success ? '정상 완료 ✅' : '오류 중단 ⚠️';
            document.getElementById('lastRunTime').innerText = r.executed_at || '-';
            document.getElementById('totalDownloaded').innerText = `${r.total_downloaded || 0} 장`;
            document.getElementById('totalSkipped').innerText = `${r.total_skipped_posts || 0} 개`;
        }

        // 로그 업데이트
        if (status.logs && status.logs.length > 0) {
            const logBox = document.getElementById('logBox');
            const text = status.logs.map(l => `[${l.time}] ${l.text}`).join('\n');
            logBox.innerText = text;
            logBox.scrollTop = logBox.scrollHeight;
        }
    } catch (err) {
        console.error('상태 조회 오류:', err);
    }
}

// 누적 일지 조회
async function viewHistoryLog() {
    try {
        const res = await fetch('/api/kindergarten/history-log');
        const data = await res.json();
        if (data.success && data.log) {
            alert('📋 [최근 누적 일지 기록]\n\n' + data.log.content);
        } else {
            alert('누적 일지를 불러올 수 없습니다.');
        }
    } catch (err) {
        alert('일지 조회 실패: ' + err.message);
    }
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}
