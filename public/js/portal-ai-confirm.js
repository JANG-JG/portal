/**
 * 🛡️ JG 포털 AI 비서 - 1단계 실행 전 확인 카드 & 원클릭 취소 UI (portal-ai-confirm.js)
 * - 절제된 화이트 서피스(#ffffff) + 1px 뉴트럴 보더(#e2e8f0) [규칙 6-7]
 * - XSS 원천 차단: 모든 동적 텍스트는 textContent 전용 삽입
 * - 접근성: 네이티브 <button>, aria-live="polite" 상태 영역, 최소 높이 40px
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 6] 360px 모바일 완벽 대응
 */
(function () {
    'use strict';

    async function handleUndoClick(btn, statusEl) {
        const undoToken = btn && btn.dataset ? btn.dataset.undoToken : '';
        if (!undoToken) return;
        btn.disabled = true;
        btn.textContent = '취소 중...';
        try {
            const res = await fetch('/api/ai/action/undo', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ undoToken })
            });
            const data = await res.json().catch(() => ({}));
            if (data.success) {
                btn.textContent = '등록 취소됨';
                btn.classList.add('is-done');
                if (statusEl) {
                    statusEl.textContent = '↩️ 방금 등록한 내역을 안전하게 취소했어요.';
                    statusEl.className = 'ai-confirm-status is-cancelled';
                }
            } else {
                btn.disabled = false;
                btn.textContent = '↩️ 방금 등록 취소';
                if (statusEl) {
                    statusEl.textContent = data.message || '취소할 수 없는 상태입니다.';
                    statusEl.className = 'ai-confirm-status is-error';
                }
            }
        } catch (_) {
            btn.disabled = false;
            btn.textContent = '↩️ 방금 등록 취소';
            if (statusEl) {
                statusEl.textContent = '취소 요청 중 통신 오류가 발생했어요.';
                statusEl.className = 'ai-confirm-status is-error';
            }
        }
    }

    function renderConfirmCard(containerEl, pendingAction) {
        if (!containerEl || !pendingAction || !pendingAction.confirmToken) return null;

        const card = document.createElement('div');
        card.className = 'ai-confirm-card';
        card.setAttribute('role', 'group');
        const headingId = 'aiConfirmTitle_' + String(pendingAction.confirmToken).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
        card.setAttribute('aria-labelledby', headingId);

        const titleEl = document.createElement('div');
        titleEl.id = headingId;
        titleEl.className = 'ai-confirm-title';
        titleEl.textContent = pendingAction.title || '실행 전 확인';
        card.appendChild(titleEl);

        if (Array.isArray(pendingAction.summaryLines) && pendingAction.summaryLines.length > 0) {
            const listEl = document.createElement('ul');
            listEl.className = 'ai-confirm-list';
            pendingAction.summaryLines.forEach((line) => {
                const li = document.createElement('li');
                li.textContent = String(line || '');
                listEl.appendChild(li);
            });
            card.appendChild(listEl);
        }

        const actionsEl = document.createElement('div');
        actionsEl.className = 'ai-confirm-actions';

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'ai-confirm-btn is-primary';
        confirmBtn.textContent = pendingAction.confirmLabel || '등록 확인';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ai-confirm-btn is-secondary';
        cancelBtn.textContent = pendingAction.cancelLabel || '취소';

        const statusEl = document.createElement('div');
        statusEl.className = 'ai-confirm-status';
        statusEl.setAttribute('role', 'status');
        statusEl.setAttribute('aria-live', 'polite');

        async function submitDecision(decision) {
            confirmBtn.disabled = true;
            cancelBtn.disabled = true;
            statusEl.textContent = decision === 'cancel' ? '취소 처리 중...' : '처리 중...';
            statusEl.className = 'ai-confirm-status';

            try {
                const res = await fetch('/api/ai/action/confirm', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        confirmToken: String(pendingAction.confirmToken),
                        decision
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (data.success && data.cancelled) {
                    card.classList.add('is-resolved');
                    actionsEl.innerHTML = '';
                    statusEl.textContent = '요청하신 작업을 취소했어요.';
                    statusEl.className = 'ai-confirm-status is-cancelled';
                } else if (data.success) {
                    card.classList.add('is-resolved');
                    actionsEl.innerHTML = '';
                    const cleanMsg = String(data.message || '완료되었어요!')
                        .replace(/\*\*/g, '')
                        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
                    statusEl.textContent = cleanMsg.split('\n')[0] || '정상적으로 처리되었어요.';
                    statusEl.className = 'ai-confirm-status is-success';

                    if (data.undoToken) {
                        const undoBtn = document.createElement('button');
                        undoBtn.type = 'button';
                        undoBtn.className = 'ai-confirm-btn is-secondary';
                        undoBtn.dataset.undoToken = String(data.undoToken);
                        undoBtn.textContent = '↩️ 방금 등록 취소';
                        undoBtn.addEventListener('click', () => handleUndoClick(undoBtn, statusEl));
                        actionsEl.appendChild(undoBtn);
                    }
                } else {
                    statusEl.textContent = data.message || '처리할 수 없는 요청입니다.';
                    statusEl.className = 'ai-confirm-status is-error';
                    if (res.status >= 500) {
                        confirmBtn.disabled = false;
                        cancelBtn.disabled = false;
                    }
                }
            } catch (_) {
                statusEl.textContent = '서버 연결 오류가 발생했어요. 잠시 후 다시 시도해 주세요.';
                statusEl.className = 'ai-confirm-status is-error';
                confirmBtn.disabled = false;
                cancelBtn.disabled = false;
            }
        }

        confirmBtn.addEventListener('click', () => submitDecision('confirm'));
        cancelBtn.addEventListener('click', () => submitDecision('cancel'));

        actionsEl.appendChild(confirmBtn);
        actionsEl.appendChild(cancelBtn);
        card.appendChild(actionsEl);
        card.appendChild(statusEl);
        containerEl.appendChild(card);
        return card;
    }

    window.JgAiConfirm = {
        renderConfirmCard
    };
})();
