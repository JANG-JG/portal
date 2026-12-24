/**
 * 🤖 JG 포털 로컬 AI 비서 플로팅 챗봇 렌더러 (portal-ai-chat-render.js)
 * - portal-ai-chat.js에서 분리된 마크다운 포맷, 말풍선, 타이핑 인디케이터, 위키 저장 모듈
 */
(function() {
    'use strict';

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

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

    window.JgAiChatRender = {
        formatAiMarkdown,
        appendMessageBubble,
        appendTypingIndicator,
        removeTypingIndicator,
        scrollMessagesToBottom,
        escapeHtml
    };
})();
