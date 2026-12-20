/**
 * 🤖 JG 포털 AI 비서 - 마크다운 및 메시지 버블 렌더링 엔진 (portal-ai-render.js)
 * - [핵심 기능] XSS 방어 후 안전 서식 복원, 에디토리얼 레이아웃 렌더링, 코드/위키 복사 상호작용
 * - [규칙 3] 500줄 이하 모듈화 | [규칙 4] AI 서식 복원 무결성 준수
 */
(function() {
    'use strict';

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    /**
     * 🛡️ 마크다운 및 <strong> 태그 안전 렌더러
     */
    function renderAiMarkdown(text) {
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

        // 4. 🛡️ 안전한 서식 태그 복원 (<strong>, <b>, <em>, <mark>, <del>, <br>)
        safe = safe.replace(/&lt;strong&gt;([\s\S]*?)&lt;\/strong&gt;/gi, '<strong>$1</strong>');
        safe = safe.replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/gi, '<strong>$1</strong>');
        safe = safe.replace(/&lt;em&gt;([\s\S]*?)&lt;\/em&gt;/gi, '<em>$1</em>');
        safe = safe.replace(/&lt;mark&gt;([\s\S]*?)&lt;\/mark&gt;/gi, '<mark class="ai-highlight">$1</mark>');
        safe = safe.replace(/&lt;del&gt;([\s\S]*?)&lt;\/del&gt;/gi, '<del>$1</del>');
        safe = safe.replace(/&lt;br\s*\/?&gt;/gi, '<br>');

        // 5. 마크다운 헤딩 (#, ##, ###, ####)
        safe = safe.replace(/^[ \t]*#{1,2}[ \t]+(.*)$/gm, '<strong class="ai-md-heading ai-md-h3">$1</strong>');
        safe = safe.replace(/^[ \t]*#{3,4}[ \t]+(.*)$/gm, '<strong class="ai-md-heading ai-md-h4">$1</strong>');

        // 5-1. 표준 볼드 및 언더스코어 강조 쌍 (**...**, __...__)
        safe = safe.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
        safe = safe.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');

        // 5-2. 불완전 볼드 쌍 복원 (**...*) - 닫는 별표가 1개만 입력된 경우
        safe = safe.replace(/\*\*([^*\n]+?)\*(?!\*)/g, '<strong>$1</strong>');

        // 5-3. 목록/헤더 라인에서 열리고 닫히지 않은 볼드 스마트 복원 (예: 3. **🏏 스포츠 뉴스: ...)
        safe = safe.replace(/(^[ \t]*(?:\d+\.\s*|[•\-*]\s*)?)\*\*([^*\n]+)$/gm, '$1<strong>$2</strong>');

        // 5-4. 인라인에서 열리고 닫히지 않은 볼드 복원 (콜론 앞까지 또는 남은 ** 감싸기)
        safe = safe.replace(/\*\*([^*\n:]{2,30}):/g, '<strong>$1</strong>:');
        safe = safe.replace(/\*\*([^*\n]+)/g, '<strong>$1</strong>');

        // 5-5. 이탤릭 및 보조 강조 (*...*)
        safe = safe.replace(/(?<![*\w])\*([^*\n\s][^*\n]*?[^*\n\s])\*(?![*\w])/g, '<em>$1</em>');

        // 5-6. 문장 끝에 무의식적으로 남은 단독 별표 정제 (예: "확인!*" -> "확인!")
        safe = safe.replace(/([가-힣a-zA-Z0-9!?~.)])\*+([ \t]*)$/gm, '$1$2');

        // 5-7. 취소선, 링크, 불릿 리스트 변환
        safe = safe.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
        safe = safe.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" class="ai-link">$1</a>');
        safe = safe.replace(/^[ \t]*[-*][ \t]+(.*)$/gm, '• $1');

        // 6. 인라인 코드 복원
        safe = safe.replace(/__AI_INLINE_CODE_(\d+)__/g, (match, idx) => {
            const item = inlineCodes[parseInt(idx, 10)];
            return `<code class="ai-inline-code">${escapeHtml(item || '')}</code>`;
        });

        // 7. 코드 블록 복원
        safe = safe.replace(/__AI_CODE_BLOCK_(\d+)__/g, (match, idx) => {
            const block = codeBlocks[parseInt(idx, 10)];
            if (!block) return '';
            return `
                <div class="ai-code-wrapper">
                    <div class="ai-code-header">
                        <span>${escapeHtml(block.lang)}</span>
                        <button type="button" class="ai-code-copy-btn" onclick="window.copyAiCodeText(this)">복사</button>
                    </div>
                    <pre class="ai-code-pre"><code>${escapeHtml(block.code || '')}</code></pre>
                </div>
            `;
        });

        // 8. 줄바꿈
        safe = safe.replace(/\n/g, '<br>');
        safe = safe.replace(/<\/div><br>/g, '</div>');

        return safe;
    }

    /**
     * 메시지 버블 DOM 추가
     */
    function appendMessageBubble(container, role, text, timestamp) {
        if (!container) return;

        const row = document.createElement('div');
        row.className = `ai-bubble-row ${role}`;

        let htmlContent = '';
        if (role === 'assistant') {
            htmlContent = renderAiMarkdown(text);
        } else {
            htmlContent = escapeHtml(text).replace(/\n/g, '<br>');
        }

        const timeStr = (window.JgAiHistory && window.JgAiHistory.formatMessageDateTime) ? window.JgAiHistory.formatMessageDateTime(timestamp) : '';
        const isEligibleForWiki = (role === 'assistant' && text.length >= 25 && !text.includes('가족 위키에') && !text.includes('무엇을 도와드릴까요'));

        let actionsHtml = '';
        if (role === 'assistant') {
            const wikiBtnHtml = isEligibleForWiki ? `
                <button type="button" class="ai-bubble-action-btn wiki" onclick="window.saveBubbleToWiki(this)">
                    <span>📚</span><span>가족 위키로 저장</span>
                </button>
            ` : '';
            actionsHtml = `
                <div class="ai-bubble-actions">
                    <button type="button" class="ai-bubble-action-btn copy" onclick="window.copyBubbleText(this)" title="대화 내용 복사">
                        <span>📋</span><span>내용 복사</span>
                    </button>
                    ${wikiBtnHtml}
                </div>
            `;
        }

        const metaHtml = (role === 'user') ? `
            <div class="ai-bubble-meta">
                <button type="button" class="ai-user-copy-btn" onclick="window.copyBubbleText(this)" title="내용 복사">📋 복사</button>
                ${timeStr ? `<span class="ai-bubble-time">${timeStr}</span>` : ''}
            </div>
        ` : (timeStr ? `<span class="ai-bubble-time">${timeStr}</span>` : '');

        row.innerHTML = `
            <div class="ai-bubble-wrap">
                <div class="ai-bubble">
                    <div class="ai-bubble-content">${htmlContent}</div>
                    ${actionsHtml}
                </div>
                ${metaHtml}
            </div>
        `;

        row.dataset.rawText = text;
        container.appendChild(row);
        return row;
    }

    /**
     * 웰컴 히어로 카드 렌더링
     */
    function renderHeroWelcomeCard(container, config = {}) {
        if (!container) return;
        const icon = (config && config.heroIcon && config.heroIcon.trim()) ? escapeHtml(config.heroIcon.trim()) : '🤖';
        const title = (config && config.heroTitle && config.heroTitle.trim()) ? escapeHtml(config.heroTitle.trim()) : 'AI 비서에게 무엇이든 물어보세요';
        const desc = (config && config.heroDescription && config.heroDescription.trim())
            ? escapeHtml(config.heroDescription.trim()).replace(/\n/g, '<br>')
            : 'JG 포털 로컬 AI가 질문에 친절하고 안전하게 답변해 드립니다.';

        const hero = document.createElement('div');
        hero.className = 'ai-hero-card';
        hero.innerHTML = `
            <div class="ai-hero-icon">${icon}</div>
            <h2 class="ai-hero-title">${title}</h2>
            <p class="ai-hero-desc">${desc}</p>
        `;
        container.appendChild(hero);
    }

    /**
     * 클립보드 복사 헬퍼
     */
    function fallbackCopy(text, callback) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            callback(ok);
        } catch (e) {
            callback(false);
        }
    }

    /**
     * 말풍선 본문 복사
     */
    window.copyBubbleText = function(btn) {
        const row = btn.closest('.ai-bubble-row');
        if (!row) return;

        const rawText = row.dataset.rawText || (row.querySelector('.ai-bubble-content') ? row.querySelector('.ai-bubble-content').innerText.trim() : '');
        if (!rawText) return;

        const originalHtml = btn.innerHTML;
        const isUserBtn = btn.classList.contains('ai-user-copy-btn');

        function setFeedback(success) {
            btn.innerHTML = success ? (isUserBtn ? '✅ 복사 완료' : '<span>✅</span><span>복사 완료</span>') : '<span>❌</span><span>실패</span>';
            btn.disabled = true;
            setTimeout(() => {
                btn.innerHTML = originalHtml;
                btn.disabled = false;
            }, 1500);
        }

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(rawText).then(() => setFeedback(true)).catch(() => fallbackCopy(rawText, setFeedback));
        } else {
            fallbackCopy(rawText, setFeedback);
        }
    };

    /**
     * 코드 블록 복사 버튼
     */
    window.copyAiCodeText = function(btn) {
        const wrapper = btn.closest('.ai-code-wrapper');
        const codeEl = wrapper ? wrapper.querySelector('code') : null;
        if (!codeEl) return;

        navigator.clipboard.writeText(codeEl.textContent).then(() => {
            const originalText = btn.textContent;
            btn.textContent = '복사됨 ✓';
            setTimeout(() => { btn.textContent = originalText; }, 1800);
        }).catch(() => {
            btn.textContent = '실패';
        });
    };

    /**
     * ↩️ 방금 AI 대화로 등록한 항목 즉시 취소
     */
    window.undoAiBubbleAction = async function(btn) {
        const undoToken = btn?.dataset?.undoToken || '';
        if (!undoToken) return;

        btn.disabled = true;
        btn.innerHTML = '<span>⏳</span><span>취소 중...</span>';
        try {
            const res = await fetch('/api/ai/action/undo', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ undoToken })
            });
            const data = await res.json();
            if (data.success) {
                btn.innerHTML = '<span>✅</span><span>등록 취소됨</span>';
                btn.style.backgroundColor = '#fee2e2';
                const row = btn.closest('.ai-bubble-row');
                const contentEl = row ? row.querySelector('.ai-bubble-content') : null;
                if (contentEl && data.message) {
                    const notice = document.createElement('div');
                    notice.style.cssText = 'margin-top:8px; padding:8px 10px; border-radius:8px; background:#fef2f2; color:#991b1b; font-size:13px;';
                    notice.innerHTML = renderAiMarkdown(data.message);
                    contentEl.appendChild(notice);
                }
            } else {
                btn.innerHTML = '<span>⚠️</span><span>취소 불가</span>';
                setTimeout(() => {
                    btn.innerHTML = '<span>↩️</span><span>방금 등록 취소</span>';
                    btn.disabled = false;
                }, 2000);
            }
        } catch (_) {
            btn.innerHTML = '<span>⚠️</span><span>오류</span>';
            btn.disabled = false;
        }
    };

    /**
     * 원터치 가족 위키 저장 연동
     */
    window.saveBubbleToWiki = async function(btn) {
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
                btn.style.backgroundColor = '#d1fae5';
                const successMsg = `가족 위키에 **[${data.category}] ${data.title}** 문서를 등록했습니다! 📚\n\n👉 [**위키 문서 바로가기**](${data.view_url})`;
                if (window.JgAiRenderEvents && typeof window.JgAiRenderEvents.onWikiSuccess === 'function') {
                    window.JgAiRenderEvents.onWikiSuccess(successMsg);
                }
            } else {
                btn.disabled = false;
                btn.innerHTML = '<span>❌</span><span>실패 (다시 시도)</span>';
            }
        } catch (e) {
            btn.disabled = false;
            btn.innerHTML = '<span>❌</span><span>연결 오류</span>';
        }
    };

    /**
     * 타이핑 대기 인디케이터
     */
    function appendTypingIndicator(container, id) {
        if (!container) return;
        const row = document.createElement('div');
        row.id = id;
        row.className = 'ai-bubble-row assistant';
        row.innerHTML = `
            <div class="ai-bubble-wrap">
                <div class="ai-bubble">
                    <div class="ai-typing-indicator">
                        <span class="ai-typing-text">AI 비서가 생각하는 중입니다</span>
                        <span class="ai-typing-timer" style="font-size:12px; color:var(--ai-text-muted); margin-left:4px; font-variant-numeric:tabular-nums;">(1초)</span>
                        <span class="ai-typing-dots">
                            <span class="ai-typing-dot"></span>
                            <span class="ai-typing-dot"></span>
                            <span class="ai-typing-dot"></span>
                        </span>
                    </div>
                </div>
            </div>
        `;
        container.appendChild(row);
        const startTime = Date.now();
        const timerEl = row.querySelector('.ai-typing-timer');
        row._typingTimer = setInterval(() => {
            if (!row.isConnected) {
                clearInterval(row._typingTimer);
                return;
            }
            const sec = Math.max(1, Math.round((Date.now() - startTime) / 1000));
            if (timerEl) timerEl.textContent = `(${sec}초)`;
        }, 1000);
    }

    function removeTypingIndicator(id) {
        const el = document.getElementById(id);
        if (el) {
            if (el._typingTimer) clearInterval(el._typingTimer);
            el.remove();
        }
    }

    /**
     * ⚡ 클로드/제미나이 스타일 점진적 타이핑 스트리밍 렌더러
     * @param {HTMLElement} container 메시지 컨테이너
     * @param {string} fullText 완성된 답변 전체 텍스트
     * @param {number} timestamp 수신 시각 타임스탬프
     * @param {Object} options { onProgress: Function, onComplete: Function }
     */
    function streamAssistantBubble(container, fullText, timestamp, options = {}) {
        if (!container) return null;
        if (!fullText) {
            return appendMessageBubble(container, 'assistant', '', timestamp);
        }

        const row = document.createElement('div');
        row.className = 'ai-bubble-row assistant';
        row.dataset.rawText = fullText;

        const timeStr = (window.JgAiHistory && window.JgAiHistory.formatMessageDateTime) ? window.JgAiHistory.formatMessageDateTime(timestamp) : '';
        const isEligibleForWiki = (fullText.length >= 25 && !fullText.includes('가족 위키에') && !fullText.includes('무엇을 도와드릴까요'));

        const wikiBtnHtml = isEligibleForWiki ? `
            <button type="button" class="ai-bubble-action-btn wiki" onclick="window.saveBubbleToWiki(this)">
                <span>📚</span><span>가족 위키로 저장</span>
            </button>
        ` : '';

        const actionsHtml = `
            <div class="ai-bubble-actions" style="display:none;">
                <button type="button" class="ai-bubble-action-btn copy" onclick="window.copyBubbleText(this)" title="대화 내용 복사">
                    <span>📋</span><span>내용 복사</span>
                </button>
                ${wikiBtnHtml}
            </div>
        `;

        const metaHtml = timeStr ? `<span class="ai-bubble-time">${timeStr}</span>` : '';

        row.innerHTML = `
            <div class="ai-bubble-wrap">
                <div class="ai-bubble">
                    <div class="ai-bubble-content"><span class="ai-typing-cursor"></span></div>
                    ${actionsHtml}
                </div>
                ${metaHtml}
            </div>
        `;

        container.appendChild(row);

        const contentEl = row.querySelector('.ai-bubble-content');
        const actionsEl = row.querySelector('.ai-bubble-actions');

        const len = fullText.length;
        // 템포 계산: 전체 텍스트를 약 60~75프레임 (약 1.0~1.3초) 동안 매끄럽게 흘려보냄
        const step = Math.max(1, Math.ceil(len / 70));
        let currentIndex = 0;
        let isDone = false;

        function finish() {
            if (isDone) return;
            isDone = true;
            clearInterval(timer);
            if (contentEl) {
                contentEl.innerHTML = renderAiMarkdown(fullText);
            }
            if (actionsEl) {
                actionsEl.style.display = 'flex';
            }
            if (typeof options.onComplete === 'function') {
                options.onComplete(fullText);
            }
        }

        // 사용자가 말풍선을 클릭/터치하면 즉시 전체 내용 표시 (스킵)
        row.addEventListener('click', finish, { once: true });

        const timer = setInterval(() => {
            currentIndex += step;
            if (currentIndex >= len) {
                finish();
            } else {
                const sliceText = fullText.slice(0, currentIndex);
                if (contentEl) {
                    contentEl.innerHTML = renderAiMarkdown(sliceText) + '<span class="ai-typing-cursor"></span>';
                }
                if (typeof options.onProgress === 'function') {
                    options.onProgress();
                }
            }
        }, 16);

        return row;
    }

    /**
     * ⚡ 실시간 SSE 토큰 스트리밍 버블 생성기
     */
    function createStreamingBubble(container, timestamp) {
        if (!container) return null;

        const row = document.createElement('div');
        row.className = 'ai-bubble-row assistant';

        const timeStr = (window.JgAiHistory && window.JgAiHistory.formatMessageDateTime) ? window.JgAiHistory.formatMessageDateTime(timestamp) : '';
        const metaHtml = timeStr ? `<span class="ai-bubble-time">${timeStr}</span>` : '';

        row.innerHTML = `
            <div class="ai-bubble-wrap">
                <div class="ai-bubble">
                    <div class="ai-bubble-content"><span class="ai-typing-cursor"></span></div>
                    <div class="ai-bubble-actions" style="display:none;"></div>
                </div>
                ${metaHtml}
            </div>
        `;

        container.appendChild(row);

        const contentEl = row.querySelector('.ai-bubble-content');
        const actionsEl = row.querySelector('.ai-bubble-actions');
        let accumulatedText = '', isDone = false, isThinkingClosed = false;
        let thinkingText = '', thinkingEl = null;
        const thinkStartTime = Date.now();
        let thinkingStartedAt = null;
        let thinkingEndedAt = null;

        // 💭 생각하는 과정 패널 (portal-ai-thinking.js 위임: 생각 중 펼침 → 답변 시작 시 자동 접힘)
        const renderThinking = (open, extraOpts = {}) => {
            if (window.JgAiThinking) {
                thinkingEl = window.JgAiThinking.render(thinkingEl, contentEl, thinkingText, Object.assign({
                    open,
                    live: !isDone && !isThinkingClosed,
                    startedAt: thinkingStartedAt || thinkStartTime,
                    endedAt: thinkingEndedAt
                }, extraOpts));
            }
        };

        function refreshActions() {
            if (!actionsEl) return;
            const isEligibleForWiki = (accumulatedText.length >= 25 && !accumulatedText.includes('가족 위키에') && !accumulatedText.includes('무엇을 도와드릴까요'));
            const wikiBtnHtml = isEligibleForWiki ? `
                <button type="button" class="ai-bubble-action-btn wiki" onclick="window.saveBubbleToWiki(this)">
                    <span>📚</span><span>가족 위키로 저장</span>
                </button>
            ` : '';
            actionsEl.innerHTML = `
                <button type="button" class="ai-bubble-action-btn copy" onclick="window.copyBubbleText(this)" title="대화 내용 복사">
                    <span>📋</span><span>내용 복사</span>
                </button>
                ${wikiBtnHtml}
            `;
            actionsEl.style.display = 'flex';
        }

        return {
            element: row,
            appendThinking(token) {
                if (isDone || !token) return;
                if (!thinkingStartedAt) thinkingStartedAt = Date.now();
                thinkingText += token;
                // 아직 답변 본문이 시작되지 않았으면 펼친 상태 유지, 시작되었으면 닫힌 상태로 내용만 누적
                renderThinking(isThinkingClosed ? false : (thinkingEl ? undefined : true));
            },
            appendToken(token) {
                if (isDone || !token) return;
                if (!isThinkingClosed) {
                    isThinkingClosed = true;
                    if (!thinkingEndedAt) thinkingEndedAt = Date.now();
                    renderThinking(false);
                }

                // 🛡️ 혹시 토큰에 생각 태그가 포함되어 유입된 경우 자동 격리
                let cleanToken = token;
                const thoughtMatch = cleanToken.match(/<(think|thought|reasoning)>([\s\S]*?)<\/(think|thought|reasoning)>/i);
                if (thoughtMatch) {
                    thinkingText += (thinkingText ? '\n' : '') + thoughtMatch[2].trim();
                    renderThinking(false);
                    cleanToken = cleanToken.replace(/<(think|thought|reasoning)>[\s\S]*?<\/(think|thought|reasoning)>/gi, '');
                }
                cleanToken = cleanToken.replace(/<\/?(think|thought|reasoning)>/gi, '').replace(/\[\/?(think|thought|reasoning)\]/gi, '');

                accumulatedText += cleanToken;
                row.dataset.rawText = accumulatedText;
                if (contentEl) {
                    contentEl.innerHTML = renderAiMarkdown(accumulatedText) + '<span class="ai-typing-cursor"></span>';
                }
            },
            complete(fullText, finalThinking, doneData) {
                if (isDone) return;
                isDone = true; isThinkingClosed = true;
                if (!thinkingEndedAt) thinkingEndedAt = Date.now();

                if (typeof fullText === 'string') {
                    // 생각 태그 정제 및 마크다운 중복 괄호 복원
                    let cleaned = fullText
                        .replace(/<(think|thought|reasoning)>[\s\S]*?<\/(think|thought|reasoning)>/gi, '')
                        .replace(/<\/?(think|thought|reasoning)>/gi, '')
                        .replace(/\[\/?(think|thought|reasoning)\]/gi, '')
                        .replace(/\[([^\]\n]+)\]\]/g, '[$1]')
                        .replace(/\[\[([^\]\n]+)\]/g, '[$1]');

                    // 프론트엔드 2차 방어: 본문 시작부 영문 독백, Done!, 메타 표 누출 정제
                    cleaned = cleaned.replace(/^[a-zA-Z]{2,}(?:[\s,.'’"“”-]+[a-zA-Z0-9]{1,}){2,}[\s\S]*?(?:Done!|\n+|$)/i, '').trim();
                    cleaned = cleaned.replace(/^\|?\s*(?:사용자\s*요청|최종\s*분석|요청\s*사항)[\s\S]*?\|\s*(?:\n+|$)/i, '').trim();
                    cleaned = cleaned.replace(/^[a-zA-Z]{2,20}\.\s*(?:\n+|$)/i, '').trim();
                    const metaRegex = /^(?:(?:Okay|Ok|오케이|알겠습니다|자,)\s*[,.]?\s*)?(?:사용자(?:가|는|의|에게|에|를)|요청(?:한|하신|내용|사항)|질문(?:한|하신|내용)|전문\s*분석|추론\s*(?:내용|과정)|답변\s*(?:계획|작성))[\s\S]*?(?=\n\n|\n[#\-*]|\n\d+\.\s|안녕하세요|네,\s|오늘의|실시간|현재|[가-힣]{2,10}(?:님|께))/i;
                    cleaned = cleaned.replace(metaRegex, '').trim();

                    accumulatedText = cleaned;
                }
                if (typeof finalThinking === 'string' && finalThinking.trim()) {
                    thinkingText = finalThinking.trim();
                }

                let durationSec = undefined;
                if (doneData && typeof doneData.thinkDurationSec === 'number') {
                    durationSec = doneData.thinkDurationSec;
                } else if (doneData && doneData.totalDuration) {
                    durationSec = Math.max(1, Math.round(doneData.totalDuration / 1e9));
                } else if (thinkingStartedAt && thinkingEndedAt) {
                    durationSec = Math.max(1, Math.round((thinkingEndedAt - thinkingStartedAt) / 1000));
                } else if (thinkingText) {
                    durationSec = Math.max(1, Math.round((Date.now() - thinkStartTime) / 1000));
                }

                renderThinking(false, { durationSec, endedAt: thinkingEndedAt });
                row.dataset.rawText = accumulatedText;
                if (contentEl) {
                    let sourcesHtml = '';
                    const sources = Array.isArray(doneData?.sources) ? doneData.sources : [];
                    if (sources.length > 0) {
                        const safeLinks = sources.map((src) => {
                            const url = String(src?.url || '').trim();
                            const isSafe = url.startsWith('https://') || url.startsWith('http://') || (url.startsWith('/') && !url.startsWith('//'));
                            if (!isSafe) return '';
                            const targetAttr = url.startsWith('/') ? '' : ' target="_blank" rel="noopener noreferrer"';
                            return `<a class="ai-source-link" href="${escapeHtml(url)}"${targetAttr}><span class="ai-source-badge">${escapeHtml(src.source || '참고')}</span><span class="ai-source-text">${escapeHtml(src.title || url)}</span></a>`;
                        }).filter(Boolean).join('');
                        if (safeLinks) {
                            sourcesHtml = `<div class="ai-sources-box"><div class="ai-sources-title"><span>📚</span><span>참고한 포털·웹 문서</span></div><div class="ai-sources-list">${safeLinks}</div></div>`;
                        }
                    }
                    contentEl.innerHTML = renderAiMarkdown(accumulatedText) + sourcesHtml;
                }
                if (doneData && doneData.pendingAction && contentEl && window.JgAiConfirm && typeof window.JgAiConfirm.renderConfirmCard === 'function') {
                    window.JgAiConfirm.renderConfirmCard(contentEl, doneData.pendingAction);
                }
                refreshActions();
                if (doneData && doneData.undoToken && actionsEl) {
                    const undoBtn = document.createElement('button');
                    undoBtn.type = 'button';
                    undoBtn.className = 'ai-bubble-action-btn undo';
                    undoBtn.dataset.undoToken = String(doneData.undoToken);
                    undoBtn.innerHTML = '<span>↩️</span><span>방금 등록 취소</span>';
                    undoBtn.onclick = function() { window.undoAiBubbleAction(this); };
                    actionsEl.appendChild(undoBtn);
                }
            },
            abort(msg = '생성이 중단되었습니다.') {
                if (isDone) return;
                isDone = true; isThinkingClosed = true;
                if (!thinkingEndedAt) thinkingEndedAt = Date.now();
                renderThinking(false, { endedAt: thinkingEndedAt });
                row.dataset.rawText = accumulatedText;
                if (contentEl) {
                    const noticeHtml = `<span class="ai-stream-aborted-badge">⏹️ ${escapeHtml(msg)}</span>`;
                    contentEl.innerHTML = (accumulatedText ? renderAiMarkdown(accumulatedText) + '<br>' : '') + noticeHtml;
                }
                if (accumulatedText) {
                    refreshActions();
                }
            },
            fail(errorMsg = '오류가 발생했습니다.') {
                if (isDone) return;
                isDone = true; isThinkingClosed = true;
                if (!thinkingEndedAt) thinkingEndedAt = Date.now();
                renderThinking(false, { endedAt: thinkingEndedAt });
                row.dataset.rawText = accumulatedText ? (accumulatedText + '\n\n' + errorMsg) : errorMsg;
                if (contentEl) {
                    const errorHtml = `<div class="ai-stream-error-notice" style="color:var(--ai-accent-red, #dc2626); font-size:13px; margin-top:8px; line-height:1.5;">⚠️ ${escapeHtml(errorMsg)}</div>`;
                    contentEl.innerHTML = (accumulatedText ? renderAiMarkdown(accumulatedText) + '<br>' : '') + errorHtml;
                }
                if (accumulatedText) {
                    refreshActions();
                }
            },
            getRawText() {
                return accumulatedText;
            }
        };
    }

    // 전역 렌더러 노출
    window.JgAiRender = {
        escapeHtml: escapeHtml,
        renderMarkdown: renderAiMarkdown,
        appendMessageBubble: appendMessageBubble,
        streamAssistantBubble: streamAssistantBubble,
        createStreamingBubble: createStreamingBubble,
        appendTypingIndicator: appendTypingIndicator,
        removeTypingIndicator: removeTypingIndicator,
        renderHeroWelcomeCard: renderHeroWelcomeCard
    };
})();
