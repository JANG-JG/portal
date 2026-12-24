/**
 * 🤖 JG 포털 AI 비서 - 타이핑 인디케이터 및 스트리밍 버블 렌더러 (portal-ai-render-stream.js)
 * - portal-ai-render.js에서 분리된 점진적/실시간 SSE 스트리밍 렌더링 모듈
 */
(function() {
    'use strict';

    function getRenderer() {
        return window.JgAiRender || {};
    }

    function escapeHtmlFallback(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function esc(str) {
        const fn = getRenderer().escapeHtml;
        return typeof fn === 'function' ? fn(str) : escapeHtmlFallback(str);
    }

    function renderMd(text) {
        const fn = getRenderer().renderMarkdown;
        return typeof fn === 'function' ? fn(text) : esc(text);
    }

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
            const appendFn = getRenderer().appendMessageBubble;
            return typeof appendFn === 'function' ? appendFn(container, 'assistant', '', timestamp) : null;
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
                contentEl.innerHTML = renderMd(fullText);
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
                    contentEl.innerHTML = renderMd(sliceText) + '<span class="ai-typing-cursor"></span>';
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
                    contentEl.innerHTML = renderMd(accumulatedText) + '<span class="ai-typing-cursor"></span>';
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
                            return `<a class="ai-source-link" href="${esc(url)}"${targetAttr}><span class="ai-source-badge">${esc(src.source || '참고')}</span><span class="ai-source-text">${esc(src.title || url)}</span></a>`;
                        }).filter(Boolean).join('');
                        if (safeLinks) {
                            sourcesHtml = `<div class="ai-sources-box"><div class="ai-sources-title"><span>📚</span><span>참고한 포털·웹 문서</span></div><div class="ai-sources-list">${safeLinks}</div></div>`;
                        }
                    }
                    contentEl.innerHTML = renderMd(accumulatedText) + sourcesHtml;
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
                    const noticeHtml = `<span class="ai-stream-aborted-badge">⏹️ ${esc(msg)}</span>`;
                    contentEl.innerHTML = (accumulatedText ? renderMd(accumulatedText) + '<br>' : '') + noticeHtml;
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
                    const errorHtml = `<div class="ai-stream-error-notice" style="color:var(--ai-accent-red, #dc2626); font-size:13px; margin-top:8px; line-height:1.5;">⚠️ ${esc(errorMsg)}</div>`;
                    contentEl.innerHTML = (accumulatedText ? renderMd(accumulatedText) + '<br>' : '') + errorHtml;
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

    window.JgAiRenderStream = {
        appendTypingIndicator,
        removeTypingIndicator,
        streamAssistantBubble,
        createStreamingBubble
    };
})();
