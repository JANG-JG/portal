/**
 * 🤖 JG 포털 로컬 AI 비서 (LG EXAONE 4.0) 챗봇 프론트엔드 엔진 (portal-ai-chat.js)
 * - 우하단 플로팅 비서 버튼 및 실시간 대화창 제어
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화 | [규칙 6] 360px 모바일 완벽 호환
 */
(function() {
    'use strict';

    let chatHistory = [];
    let isSending = false;

    function lockBodyScroll() {
        if (window.innerWidth <= 768) {
            const scrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
            document.body.dataset.aiScrollY = scrollY;
            Object.assign(document.body.style, { position: 'fixed', top: `-${scrollY}px`, left: '0', right: '0', width: '100%', overflow: 'hidden' });
            document.body.classList.add('ai-chat-modal-open');
        }
    }
    function unlockBodyScroll() {
        if (document.body.classList.contains('ai-chat-modal-open') || document.body.dataset.aiScrollY !== undefined) {
            const scrollY = parseInt(document.body.dataset.aiScrollY || '0', 10);
            Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '', overflow: '' });
            delete document.body.dataset.aiScrollY;
            document.body.classList.remove('ai-chat-modal-open');
            window.scrollTo(0, scrollY);
        }
    }

    /**
     * 안드로이드 가상 키보드 팝업 시 뷰포트 크기 및 위치 실시간 보정
     */
    function handleVisualViewportResize() {
        const win = document.getElementById('aiChatWindow');
        if (!win || win.style.display !== 'flex') return;
        if (window.innerWidth > 768) return;

        if (window.visualViewport) {
            const vp = window.visualViewport;
            // 키보드가 올라온 가용 뷰포트 높이와 위치에 정확히 동기화
            Object.assign(win.style, { height: `${vp.height}px`, top: `${vp.offsetTop}px`, bottom: 'auto', position: 'fixed' });
            window.scrollTo(0, 0);
            scrollMessagesToBottom();
        }
    }

    /**
     * AI 챗봇 UI 초기화
     */
    function initAiChat() {
        if (document.getElementById('aiChatFabBtn')) return;

        // 1. 플로팅 트리거 버튼 생성
        const fab = document.createElement('button');
        fab.id = 'aiChatFabBtn';
        fab.className = 'ai-fab-btn';
        fab.type = 'button';
        fab.innerHTML = '<span class="ai-fab-pulse"></span><span id="aiFabIcon">🤖</span><span>AI 비서</span>';
        fab.onclick = function() { window.location.href = '/ai'; };
        document.body.appendChild(fab);

        // 런타임 설정 비동기 반영
        fetch('/api/ai/config').then(r => r.json()).then(d => {
            if (d && d.success && d.config) {
                if (d.config.heroIcon) {
                    const iconEl = document.getElementById('aiFabIcon');
                    if (iconEl) iconEl.textContent = d.config.heroIcon;
                }
                if (d.config.welcomeMessage && window.JgAiHistory && typeof window.JgAiHistory.setCustomWelcomeMessage === 'function') {
                    window.JgAiHistory.setCustomWelcomeMessage(d.config.welcomeMessage);
                }
            }
        }).catch(() => {});

        // 2. 모바일 백드롭 딤 오버레이 생성 (배경 터치 및 스크롤 방지)
        const backdrop = document.createElement('div');
        backdrop.id = 'aiChatBackdrop';
        backdrop.className = 'ai-chat-backdrop';
        backdrop.onclick = () => toggleAiChatWindow(false);
        document.body.appendChild(backdrop);

        // 3. 대화창 모달 생성
        const win = document.createElement('div');
        win.id = 'aiChatWindow';
        win.className = 'ai-chat-window';
        win.innerHTML = `
            <div class="ai-chat-header">
                <div class="ai-chat-header-title">
                    <button type="button" class="ai-header-btn ai-header-btn-icon-only" onclick="toggleAiHistoryDrawer()" title="지난 대화 목록 보기" id="aiChatHistoryToggleBtn">💬</button>
                    <div class="ai-chat-avatar">🤖</div>
                    <div style="min-width:0; overflow:hidden;">
                        <div class="ai-chat-name">
                            <span id="aiChatCurrentTitle" style="max-width:130px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:inline-block;">우리 집 AI 비서</span>
                            <span class="ai-chat-badge" id="aiChatOnlineStatus">LG 엑사원 🟢</span>
                        </div>
                    </div>
                </div>
                <div class="ai-chat-header-actions">
                    <button type="button" class="ai-header-btn" onclick="startNewAiSession()" title="새 대화 시작" id="aiChatNewSessionBtn">➕ 새 대화</button>
                    <button type="button" class="ai-chat-close-btn" onclick="toggleAiChatWindow(false)" title="대화창 닫기">✕</button>
                </div>
            </div>
            <!-- 대화 목록 서랍 (History Drawer) -->
            <div class="ai-chat-history-drawer" id="aiChatHistoryDrawer">
                <div class="ai-history-header">
                    <div class="ai-history-title-area"><span>💬</span><span>지난 대화 목록</span></div>
                    <button type="button" class="ai-history-close-btn" onclick="toggleAiHistoryDrawer(false)" title="대화 목록 닫기">✕</button>
                </div>
                <div class="ai-history-actions-bar">
                    <button type="button" class="ai-new-session-full-btn" onclick="startNewAiSession()"><span>➕</span><span>새 대화 시작하기</span></button>
                </div>
                <div class="ai-history-list" id="aiHistoryList"></div>
            </div>

            <div class="ai-chat-messages" id="aiChatMessages">
                <div class="ai-bubble-row assistant">
                    <div class="ai-bubble">
                        안녕하세요! JG 포털 AI 비서(LG EXAONE 4.0)입니다. 🇰🇷<br>
                        궁금한 점이 있으시면 무엇이든 편하게 물어보세요! 😊
                    </div>
                </div>
            </div>

            <!-- 빠른 질문 칩 바 (전체 서비스 통합) -->
            <div class="ai-quick-prompts">
                <button type="button" class="ai-prompt-chip" onclick="handleQuickPrompt('오늘 챙겨야 할 주요 일정과 메모 알려줘')">📅 오늘 일정</button>
                <button type="button" class="ai-prompt-chip" onclick="handleQuickPrompt('오늘 주요 뉴스와 실시간 속보 알려줘')">📰 주요 뉴스</button>
                <button type="button" class="ai-prompt-chip" onclick="handleQuickPrompt('오늘 날씨와 외출 옷차림 팁 알려줘')">🌤️ 날씨 팁</button>
                <button type="button" class="ai-prompt-chip" onclick="handleQuickPrompt('주서버와 보조서버 가동 상태 알려줘')">🖥️ 서버 상태</button>
            </div>
            <form class="ai-chat-input-bar" onsubmit="handleSendAiMessage(event)">
                <input type="text" id="aiChatInput" class="ai-chat-input" placeholder="메시지를 입력하세요..." autocomplete="off">
                <button type="submit" id="aiChatSendBtn" class="ai-chat-send-btn">전송</button>
            </form>`;
        document.body.appendChild(win);

        // 안드로이드 키보드 팝업 시 화면 튕김 방지 리스너 바인딩
        const input = win.querySelector('#aiChatInput');
        if (input) {
            input.addEventListener('focus', () => {
                if (window.innerWidth <= 768) {
                    window.scrollTo(0, 0);
                    setTimeout(() => {
                        window.scrollTo(0, 0);
                        handleVisualViewportResize();
                    }, 100);
                }
            });
        }

        // 저장된 활성 대화 세션 복원
        restoreActiveSessionUI();
    }

    /**
     * 대화창 열기/닫기 토글
     */
    window.toggleAiChatWindow = function(forceState) {
        const win = document.getElementById('aiChatWindow');
        const backdrop = document.getElementById('aiChatBackdrop');
        if (!win) return;

        const isCurrentlyOpen = (win.style.display === 'flex');
        const nextState = (typeof forceState === 'boolean') ? forceState : !isCurrentlyOpen;

        if (nextState) {
            lockBodyScroll();
            win.style.display = 'flex';
            if (backdrop) backdrop.classList.add('active');
            if (window.visualViewport) {
                window.visualViewport.addEventListener('resize', handleVisualViewportResize);
                window.visualViewport.addEventListener('scroll', handleVisualViewportResize);
                handleVisualViewportResize();
            }
            const input = document.getElementById('aiChatInput');
            if (input) setTimeout(() => input.focus(), 150);
            scrollMessagesToBottom();
        } else {
            win.style.display = 'none';
            if (backdrop) backdrop.classList.remove('active');
            Object.assign(win.style, { height: '', top: '', bottom: '', position: '' });
            if (window.visualViewport) {
                window.visualViewport.removeEventListener('resize', handleVisualViewportResize);
                window.visualViewport.removeEventListener('scroll', handleVisualViewportResize);
            }
            const drawer = document.getElementById('aiChatHistoryDrawer');
            if (drawer) drawer.classList.remove('active');
            unlockBodyScroll();
        }
    };

    window.openAiChatModal = function(initialQuery) {
        if (initialQuery && typeof initialQuery === 'string') {
            window.location.href = '/ai?q=' + encodeURIComponent(initialQuery);
        } else {
            window.location.href = '/ai';
        }
    };

    /**
     * 현재 활성 세션 대화 복원
     */
    function restoreActiveSessionUI() {
        const msgContainer = document.getElementById('aiChatMessages');
        if (!msgContainer || !window.JgAiHistory) return;

        const session = window.JgAiHistory.getActiveSession();
        msgContainer.innerHTML = '';
        chatHistory = [];

        if (session && Array.isArray(session.messages)) {
            session.messages.forEach(msg => {
                appendMessageBubble(msg.role, msg.content, msg.timestamp || session.createdAt);
                chatHistory.push({ role: msg.role, content: msg.content, timestamp: msg.timestamp });
            });
            updateSessionTitleUI(session.title);
        } else {
            const welcome = window.JgAiHistory.DEFAULT_WELCOME_MSG;
            appendMessageBubble(welcome.role, welcome.content, Date.now());
            updateSessionTitleUI('새 대화');
        }
        scrollMessagesToBottom();
    }

    /**
     * 헤더 세션 제목 UI 갱신
     */
    function updateSessionTitleUI(title) {
        const titleEl = document.getElementById('aiChatCurrentTitle');
        if (titleEl) {
            titleEl.textContent = title || '우리 집 AI 비서';
            titleEl.title = title || '우리 집 AI 비서';
        }
    }

    /**
     * 새 대화 세션 시작
     */
    window.startNewAiSession = function() {
        if (window.JgAiHistory) {
            window.JgAiHistory.createNewSession();
            chatHistory = [];
            restoreActiveSessionUI();
            window.toggleAiHistoryDrawer(false);
            const input = document.getElementById('aiChatInput');
            if (input) { input.value = ''; input.focus(); }
        }
    };

    /**
     * 대화 목록 서랍 열기/닫기 토글
     */
    window.toggleAiHistoryDrawer = function(forceState) {
        const drawer = document.getElementById('aiChatHistoryDrawer');
        const listEl = document.getElementById('aiHistoryList');
        if (!drawer) return;

        const isOpen = drawer.classList.contains('active');
        const nextState = (typeof forceState === 'boolean') ? forceState : !isOpen;

        if (nextState) {
            drawer.classList.add('active');
            if (window.JgAiHistory && listEl) {
                window.JgAiHistory.renderHistoryList(listEl, () => {
                    restoreActiveSessionUI();
                    drawer.classList.remove('active');
                });
            }
        } else {
            drawer.classList.remove('active');
        }
    };

    /**
     * 빠른 추천 질문 클릭 핸들러
     */
    window.handleQuickPrompt = function(promptText) {
        const input = document.getElementById('aiChatInput');
        if (input) {
            input.value = promptText;
            handleSendAiMessage();
        }
    };

    /**
     * 메시지 전송 처리
     */
    window.handleSendAiMessage = async function(e) {
        if (e) e.preventDefault();
        if (isSending) return;

        const input = document.getElementById('aiChatInput');
        const sendBtn = document.getElementById('aiChatSendBtn');
        const msgContainer = document.getElementById('aiChatMessages');
        if (!input || !msgContainer) return;

        const text = input.value.trim();
        if (!text) return;

        // 1. 이번 질문 이전의 최근 히스토리(최대 4개) 추출 (새 대화일 때는 빈 배열 [])
        const priorHistory = chatHistory.slice(-4);
        const userTimestamp = Date.now();
        appendMessageBubble('user', text, userTimestamp);
        chatHistory.push({ role: 'user', content: text, timestamp: userTimestamp });
        if (window.JgAiHistory) {
            const updated = window.JgAiHistory.addMessageToActiveSession('user', text, userTimestamp);
            if (updated) updateSessionTitleUI(updated.title);
        }
        input.value = '';
        const isTouchOrMobile = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || (window.innerWidth <= 768);
        if (isTouchOrMobile) {
            input.blur();
        } else {
            input.focus();
        }

        // 2. 대기 인디케이터 표시
        isSending = true;
        if (sendBtn) sendBtn.disabled = true;
        const typingId = 'typingIndicator_' + Date.now();
        appendTypingIndicator(typingId);
        scrollMessagesToBottom();

        try {
            const res = await fetch('/api/ai/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: text,
                    history: priorHistory
                })
            });

            removeTypingIndicator(typingId);

            const aiTimestamp = Date.now();
            if (!res.ok) {
                appendMessageBubble('assistant', '죄송합니다. 로컬 AI 비서 응답 중 일시적인 오류가 발생했습니다.', aiTimestamp);
                return;
            }

            const data = await res.json();
            if (data.success && data.answer) {
                const bubbleRow = appendMessageBubble('assistant', data.answer, aiTimestamp, {
                    pendingAction: data.pendingAction || null,
                    undoToken: data.undoToken || null
                });
                if (bubbleRow && data.pendingAction && window.JgAiConfirm && typeof window.JgAiConfirm.renderConfirmCard === 'function') {
                    const bubbleEl = bubbleRow.querySelector('.ai-bubble');
                    if (bubbleEl) window.JgAiConfirm.renderConfirmCard(bubbleEl, data.pendingAction);
                }
                chatHistory.push({ role: 'assistant', content: data.answer, timestamp: aiTimestamp });
                if (window.JgAiHistory) {
                    window.JgAiHistory.addMessageToActiveSession('assistant', data.answer, aiTimestamp);
                }
            } else {
                appendMessageBubble('assistant', data.message || '답변을 생성하지 못했습니다.', aiTimestamp);
            }
        } catch (err) {
            removeTypingIndicator(typingId);
            appendMessageBubble('assistant', '로컬 PC와의 연결이 원활하지 않습니다. (PC의 Ollama 구동 상태를 확인해 주세요)', Date.now());
        } finally {
            isSending = false;
            if (sendBtn) sendBtn.disabled = false;
            scrollMessagesToBottom();
        }
    };

    function formatAiMarkdown(text) {
        if (!text) return '';

        // 1. 코드 블록 보호 (``` ... ```)
        const codeBlocks = [];
        let str = String(text).replace(/```([a-zA-Z0-9_\-]+)?\n([\s\S]*?)```/g, (match, lang, code) => {
            const placeholder = `__AI_CODE_BLOCK_${codeBlocks.length}__`;
            codeBlocks.push({ lang: lang || 'text', code });
            return placeholder;
        });

        // 2. 인라인 코드 보호 (`...`)
        const inlineCodes = [];
        str = str.replace(/`([^`\n]+)`/g, (match, code) => {
            const placeholder = `__AI_INLINE_CODE_${inlineCodes.length}__`;
            inlineCodes.push(code);
            return placeholder;
        });

        // 3. XSS 방지를 위한 기본 HTML 이스케이프
        let safe = escapeHtml(str);

        // 4. 🛡️ 안전한 서식 태그 복원 및 마크다운 변환
        safe = safe.replace(/&lt;strong&gt;([\s\S]*?)&lt;\/strong&gt;/gi, '<strong>$1</strong>')
                   .replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/gi, '<strong>$1</strong>')
                   .replace(/&lt;em&gt;([\s\S]*?)&lt;\/em&gt;/gi, '<em>$1</em>')
                   .replace(/&lt;mark&gt;([\s\S]*?)&lt;\/mark&gt;/gi, '<mark class="ai-highlight">$1</mark>')
                   .replace(/&lt;del&gt;([\s\S]*?)&lt;\/del&gt;/gi, '<del>$1</del>')
                   .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
                   .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
                   .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
                   .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
                   .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:#2563eb; text-decoration:underline; font-weight:700;">$1</a>')
                   .replace(/^[ \t]*[-*][ \t]+(.*)$/gm, '• $1');

        // 6. 인라인 코드 복원
        safe = safe.replace(/__AI_INLINE_CODE_(\d+)__/g, (match, idx) => {
            const item = inlineCodes[parseInt(idx, 10)];
            return `<code style="background:#f1f5f9;color:#0f172a;padding:2px 5px;border-radius:4px;font-size:0.88em;font-family:monospace;">${escapeHtml(item || '')}</code>`;
        });

        // 7. 코드 블록 복원
        safe = safe.replace(/__AI_CODE_BLOCK_(\d+)__/g, (match, idx) => {
            const block = codeBlocks[parseInt(idx, 10)];
            if (!block) return '';
            return `<pre style="background:#1e293b;color:#f8fafc;padding:10px 12px;border-radius:8px;font-size:0.85rem;overflow-x:auto;margin:6px 0;font-family:monospace;"><code>${escapeHtml(block.code || '')}</code></pre>`;
        });

        // 8. 줄바꿈
        safe = safe.replace(/\n/g, '<br>');
        safe = safe.replace(/<\/pre><br>/g, '</pre>');

        return safe;
    }

    function appendMessageBubble(role, text, timestamp, opts = null) {
        const msgContainer = document.getElementById('aiChatMessages');
        if (!msgContainer) return null;

        const row = document.createElement('div');
        row.className = `ai-bubble-row ${role}`;

        let htmlContent = '';
        if (role === 'assistant') {
            htmlContent = formatAiMarkdown(text);
        } else {
            htmlContent = escapeHtml(text).replace(/\n/g, '<br>');
        }

        const timeStr = (window.JgAiHistory && window.JgAiHistory.formatMessageDateTime) ? window.JgAiHistory.formatMessageDateTime(timestamp) : '';
        const isEligible = role === 'assistant' && text.length >= 25 && !text.includes('가족 위키에') && !text.includes('무엇을 도와드릴까요') && !(opts && opts.pendingAction);
        const wikiBtn = isEligible ? `<div style="margin-top:6px;display:flex;justify-content:flex-end;"><button type="button" class="ai-bubble-wiki-btn" style="font-size:11px;padding:3px 8px;border-radius:12px;border:1px solid #a7f3d0;background:#ecfdf5;color:#065f46;cursor:pointer;display:inline-flex;align-items:center;gap:3px;" onclick="window.saveChatBubbleToWiki(this)"><span>📚</span><span>위키로 저장</span></button></div>` : '';

        row.innerHTML = `<div class="ai-bubble-wrap"><div class="ai-bubble">${htmlContent}${wikiBtn}</div>${timeStr ? `<span class="ai-bubble-time">${timeStr}</span>` : ''}</div>`;
        if (opts && opts.undoToken) {
            const bubbleEl = row.querySelector('.ai-bubble');
            if (bubbleEl) {
                const undoWrap = document.createElement('div');
                undoWrap.style.cssText = 'margin-top:6px;display:flex;justify-content:flex-end;';
                const undoBtn = document.createElement('button');
                undoBtn.type = 'button';
                undoBtn.className = 'ai-confirm-btn is-secondary';
                undoBtn.dataset.undoToken = String(opts.undoToken);
                undoBtn.textContent = '↩️ 방금 등록 취소';
                undoBtn.onclick = async () => {
                    undoBtn.disabled = true;
                    undoBtn.textContent = '취소 중...';
                    try {
                        const r = await fetch('/api/ai/action/undo', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ undoToken: undoBtn.dataset.undoToken })
                        });
                        const d = await r.json().catch(() => ({}));
                        undoBtn.textContent = d.success ? '✅ 등록 취소됨' : (d.message || '취소 불가');
                    } catch (_) {
                        undoBtn.disabled = false;
                        undoBtn.textContent = '↩️ 방금 등록 취소';
                    }
                };
                undoWrap.appendChild(undoBtn);
                bubbleEl.appendChild(undoWrap);
            }
        }
        if (isEligible) row.dataset.rawText = text;
        msgContainer.appendChild(row);
        return row;
    }

    window.saveChatBubbleToWiki = async function(btn) {
        const row = btn.closest('.ai-bubble-row');
        const rawText = row ? row.dataset.rawText : '';
        if (!rawText) return;
        btn.disabled = true;
        btn.innerHTML = '<span>⏳</span><span>위키 등록 중...</span>';
        try {
            const res = await fetch('/api/ai/publish-to-wiki', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: rawText })
            });
            const data = await res.json();
            if (data.success) {
                btn.innerHTML = '<span>✅</span><span>위키 등록 완료</span>';
                btn.style.background = '#d1fae5';
                const successMsg = `가족 위키에 **[${data.category}] ${data.title}** 문서를 등록했습니다! 📚\n\n👉 [**위키 문서 바로가기**](${data.view_url})`;
                appendMessageBubble('assistant', successMsg, Date.now());
                if (window.JgAiHistory) window.JgAiHistory.addMessageToActiveSession('assistant', successMsg, Date.now());
                scrollMessagesToBottom();
            } else {
                btn.disabled = false;
                btn.innerHTML = '<span>❌</span><span>실패 (다시 시도)</span>';
            }
        } catch (e) {
            btn.disabled = false;
            btn.innerHTML = '<span>❌</span><span>연결 오류</span>';
        }
    };

    function appendTypingIndicator(id) {
        const msgContainer = document.getElementById('aiChatMessages');
        if (!msgContainer) return;
        const row = document.createElement('div');
        row.id = id;
        row.className = 'ai-bubble-row assistant';
        row.innerHTML = `<div class="ai-bubble" style="color:var(--hm-text-muted);font-size:0.8rem;display:flex;align-items:center;gap:6px;"><span>생각하는 중...</span><span class="ai-fab-pulse" style="width:6px;height:6px;"></span></div>`;
        msgContainer.appendChild(row);
    }

    function removeTypingIndicator(id) {
        const el = document.getElementById(id);
        if (el) el.remove();
    }

    function scrollMessagesToBottom() {
        const c = document.getElementById('aiChatMessages');
        if (c) c.scrollTop = c.scrollHeight;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAiChat);
    } else {
        initAiChat();
    }
})();
