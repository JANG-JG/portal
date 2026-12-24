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

    const chatRender = window.JgAiChatRender || {};
    const appendMessageBubble = (role, text, timestamp, opts = null) => chatRender.appendMessageBubble?.(role, text, timestamp, opts);
    const appendTypingIndicator = (id) => chatRender.appendTypingIndicator?.(id);
    const removeTypingIndicator = (id) => chatRender.removeTypingIndicator?.(id);
    const scrollMessagesToBottom = () => chatRender.scrollMessagesToBottom?.();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAiChat);
    } else {
        initAiChat();
    }
})();
