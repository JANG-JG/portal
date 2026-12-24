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

    // 스트리밍 및 타이핑 인디케이터 (portal-ai-render-stream.js 위임)
    const streamApi = window.JgAiRenderStream || {};
    const appendTypingIndicator = (container, id) => streamApi.appendTypingIndicator?.(container, id);
    const removeTypingIndicator = (id) => streamApi.removeTypingIndicator?.(id);
    const streamAssistantBubble = (container, fullText, timestamp, options = {}) => streamApi.streamAssistantBubble?.(container, fullText, timestamp, options);
    const createStreamingBubble = (container, timestamp) => streamApi.createStreamingBubble?.(container, timestamp);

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
