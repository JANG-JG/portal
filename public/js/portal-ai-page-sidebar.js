/**
 * 🤖 JG 포털 AI 비서 - 사이드바 히스토리 및 입력창 자동 높이 조절 헬퍼 (portal-ai-page-sidebar.js)
 * - portal-ai-page.js에서 분리된 사이드바 목록 렌더링 & textarea 유틸리티 모듈
 */
(function() {
    'use strict';

    let currentSearchKeyword = '';

    /**
     * 사이드바 대화 히스토리 목록 렌더링 (키워드 검색 지원)
     */
    function renderHistorySidebar({ historyListEl, historyCountEl, keyword, onRestoreActiveSession }) {
        if (typeof keyword === 'string') currentSearchKeyword = keyword.trim().toLowerCase();
        if (!historyListEl || !window.JgAiHistory) return;
        let sessions = window.JgAiHistory.loadAllSessions();
        const activeId = window.JgAiHistory.getActiveSessionId();
        if (historyCountEl) historyCountEl.textContent = sessions.length;

        if (currentSearchKeyword) {
            sessions = sessions.filter(s => {
                const titleMatch = s.title && s.title.toLowerCase().includes(currentSearchKeyword);
                const msgMatch = s.messages && s.messages.some(m => m.content && m.content.toLowerCase().includes(currentSearchKeyword));
                return titleMatch || msgMatch;
            });
        }

        if (sessions.length === 0) {
            const emptyMsg = currentSearchKeyword ? '일치하는 대화가 없습니다.' : '저장된 대화가 없습니다.<br>새로운 질문을 시작해보세요!';
            historyListEl.innerHTML = `<div style="text-align:center;padding:2rem 1rem;color:var(--ai-text-muted);font-size:0.8rem;line-height:1.5;">${emptyMsg}</div>`;
            return;
        }

        historyListEl.innerHTML = '';
        const escapeFn = (window.JgAiRender && window.JgAiRender.escapeHtml)
            ? window.JgAiRender.escapeHtml
            : (s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));

        sessions.forEach(sess => {
            const item = document.createElement('div');
            item.className = 'ai-history-item' + (sess.id === activeId ? ' active' : '');
            const userMsgCount = sess.messages ? sess.messages.filter(m => m.role === 'user').length : 0;
            const timeStr = escapeFn(window.JgAiHistory.formatRelativeTime ? window.JgAiHistory.formatRelativeTime(sess.updatedAt) : '');
            const safeSessId = escapeFn(sess.id);

            item.innerHTML = `
                <div class="ai-history-item-info">
                    <div class="ai-history-item-title" title="${escapeFn(sess.title)}">${escapeFn(sess.title)}</div>
                    <div class="ai-history-item-meta">${timeStr} • 대화 ${userMsgCount}개</div>
                </div>
                <div class="ai-history-item-actions">
                    <button type="button" class="ai-history-action-btn ai-history-edit-btn" title="대화명 변경" data-edit-id="${safeSessId}">✏️</button>
                    <button type="button" class="ai-history-action-btn ai-history-del-btn" title="대화 삭제" data-del-id="${safeSessId}">🗑️</button>
                </div>
            `;

            item.addEventListener('click', async (e) => {
                if (e.target.closest('.ai-history-item-actions')) return;
                window.JgAiHistory.setActiveSessionId(sess.id);
                try { window.history.pushState({ sessionId: sess.id }, document.title, window.location.pathname); } catch (err) {}
                if (!sess.messages || !sess.messages.length) {
                    if (window.JgAiHistory.fetchSessionDetailAsync) await window.JgAiHistory.fetchSessionDetailAsync(sess.id);
                }
                if (typeof onRestoreActiveSession === 'function') onRestoreActiveSession();
                renderHistorySidebar({ historyListEl, historyCountEl, onRestoreActiveSession });
                if (typeof window.toggleSidebar === 'function') window.toggleSidebar(false);
            });

            const editBtn = item.querySelector('.ai-history-edit-btn');
            if (editBtn) editBtn.addEventListener('click', (e) => { e.stopPropagation(); if (window.openRenameModal) window.openRenameModal(sess.id); });

            const delBtn = item.querySelector('.ai-history-del-btn');
            if (delBtn) {
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const wasActive = (window.JgAiHistory.getActiveSessionId() === sess.id);
                    if (window.JgAiHistory.deleteSession(sess.id)) {
                        if (wasActive) {
                            try { window.history.replaceState({ sessionId: null }, document.title, window.location.pathname); } catch (e) {}
                        }
                        renderHistorySidebar({ historyListEl, historyCountEl, onRestoreActiveSession });
                        if (typeof onRestoreActiveSession === 'function') onRestoreActiveSession();
                    }
                });
            }
            historyListEl.appendChild(item);
        });
    }

    /** textarea 자동 높이 조절 및 키보드 엔터 핸들링 */
    function initInputAutoResize({ promptInputEl, getMaxPromptLength, onSubmit }) {
        if (!promptInputEl) return;
        const charCounterEl = document.getElementById('aiCharCount');
        function updateCharCount(len) {
            if (!charCounterEl) return;
            const maxLen = typeof getMaxPromptLength === 'function' ? getMaxPromptLength() : 2000;
            charCounterEl.textContent = `${len}/${maxLen}`;
            const warnThreshold = Math.floor(maxLen * 0.9);
            charCounterEl.classList.toggle('warning', len >= warnThreshold && len < maxLen);
            charCounterEl.classList.toggle('limit', len >= maxLen);
        }
        function resizeInput() {
            promptInputEl.style.height = 'auto';
            const scrollH = promptInputEl.scrollHeight;
            promptInputEl.style.height = Math.max(24, Math.min(scrollH, 120)) + 'px';
            promptInputEl.style.overflowY = (scrollH > 120) ? 'auto' : 'hidden';
        }
        promptInputEl.addEventListener('input', function() { resizeInput(); updateCharCount(this.value.length); });
        promptInputEl.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 768) {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                if (typeof onSubmit === 'function') onSubmit();
            }
        });
    }

    window.JgAiPageSidebar = {
        renderHistorySidebar,
        initInputAutoResize
    };
})();
