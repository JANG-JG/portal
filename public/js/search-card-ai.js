/**
 * ✨ JG 통합 스마트 검색 - AI 요약 스트리밍 렌더러 (search-card-ai.js)
 * - search-card-helpers.js에서 분리된 AI 한눈에 요약 SSE 스트리밍 및 생각 과정 패널 로직
 */
(function (global) {
    'use strict';

    function makeEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    async function streamAiSummary({ mount, aiBtn, query, tab, precision = false, closable = false, onClose = null }) {
        if (!mount || !aiBtn || !query || aiBtn.disabled) return;
        const isPrecision = Boolean(precision);
        mount.replaceChildren();
        const card = makeEl('div', 'jg-ai-summary-card');
        const head = makeEl('div', 'jg-ai-summary-head');
        const badge = makeEl('span', 'jg-smart-badge', isPrecision ? '🔒 AI 정밀 요약 · 준비 중' : '✨ AI 한눈에 요약');
        const actions = makeEl('div', 'jg-ai-summary-actions');
        const upgradeBtn = makeEl('button', 'jg-ai-precision-btn', '정밀 재요약 (Gemma 4B)');
        upgradeBtn.type = 'button';
        upgradeBtn.style.display = 'none';
        upgradeBtn.title = '상위 로컬 모델(Gemma 4B)로 더 자세히 다시 요약합니다 (약 30~60초 소요)';
        upgradeBtn.addEventListener('click', () => {
            if (aiBtn.disabled) return;
            streamAiSummary({ mount, aiBtn, query, tab, precision: true, closable, onClose });
        });
        actions.appendChild(upgradeBtn);

        if (closable) {
            const closeBtn = makeEl('button', 'jg-ai-close-btn', '접기 ✕');
            closeBtn.type = 'button';
            closeBtn.setAttribute('aria-label', 'AI 요약 접기');
            closeBtn.addEventListener('click', () => {
                mount.style.display = 'none';
                if (typeof onClose === 'function') onClose();
            });
            actions.appendChild(closeBtn);
        }
        head.append(badge, actions);

        const loadingMsg = isPrecision
            ? '정밀 모델(Gemma 4B)로 더 자세히 요약하고 있어요... (약 30~60초 소요)'
            : '요약을 생성하고 있어요...';
        const scrollWrap = makeEl('div', 'jg-ai-summary-scroll');
        const body = makeEl('div', 'jg-ai-summary-body', loadingMsg);
        const note = makeEl('div', 'jg-muted-text');
        note.style.cssText = 'display:none;margin-top:8px;font-size:0.78rem;';
        scrollWrap.append(body, note);
        card.append(head, scrollWrap);
        mount.appendChild(card);
        mount.style.display = 'block';
        aiBtn.disabled = true;

        let fullText = '';
        let thinkingText = '';
        let thinkDetails = null;
        let thinkSummaryEl = null;
        let thinkBodyEl = null;
        let thinkStartedAt = 0;
        let thinkEndedAt = 0;
        let thinkTimer = null;
        let thinkFinalized = false;
        let canUpgrade = false;

        const stopThinkTimer = () => {
            if (thinkTimer) {
                clearInterval(thinkTimer);
                thinkTimer = null;
            }
        };

        const updateThinkLabel = (live) => {
            if (!thinkSummaryEl) return;
            const endTs = thinkEndedAt || Date.now();
            const sec = thinkStartedAt ? Math.max(1, Math.round((endTs - thinkStartedAt) / 1000)) : 0;
            thinkSummaryEl.textContent = live
                ? `💭 생각하는 중…${sec ? ` (${sec}초)` : ''}`
                : `💭 생각 과정 보기${sec ? ` (${sec}초)` : ''}`;
        };

        const ensureThinkPanel = (live) => {
            if (!thinkDetails) {
                thinkDetails = document.createElement('details');
                thinkDetails.className = 'jg-ai-thinking';
                thinkDetails.open = false;
                thinkSummaryEl = document.createElement('summary');
                thinkSummaryEl.className = 'jg-ai-thinking-summary';
                thinkBodyEl = document.createElement('div');
                thinkBodyEl.className = 'jg-ai-thinking-body';
                thinkDetails.append(thinkSummaryEl, thinkBodyEl);
                scrollWrap.insertBefore(thinkDetails, body);
                if (!thinkStartedAt) thinkStartedAt = Date.now();
            }
            if (live) {
                thinkDetails.classList.add('is-live');
                if (!thinkTimer && !thinkEndedAt) {
                    thinkTimer = setInterval(() => {
                        if (!thinkDetails || !thinkDetails.isConnected) return stopThinkTimer();
                        updateThinkLabel(true);
                    }, 1000);
                }
            }
            updateThinkLabel(live);
        };

        const finalizeThinkPanel = () => {
            if (!thinkDetails || thinkFinalized) return;
            thinkFinalized = true;
            if (!thinkEndedAt) thinkEndedAt = Date.now();
            stopThinkTimer();
            thinkDetails.classList.remove('is-live');
            thinkDetails.open = false;
            updateThinkLabel(false);
        };

        const appendThinking = (chunk, live) => {
            if (!chunk) return;
            thinkingText += chunk;
            ensureThinkPanel(live);
            if (thinkBodyEl) thinkBodyEl.textContent = thinkingText.trim();
        };

        const splitInlineThink = (raw) => {
            let extracted = '';
            let clean = String(raw || '').replace(/<(think|thought|reasoning)>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
                if (inner && inner.trim()) extracted += (extracted ? '\n' : '') + inner.trim();
                return '';
            });
            const openMatch = clean.match(/<(think|thought|reasoning)>([\s\S]*)$/i);
            if (openMatch) {
                if (openMatch[2] && openMatch[2].trim()) {
                    extracted += (extracted ? '\n' : '') + openMatch[2].trim();
                }
                clean = clean.slice(0, openMatch.index);
            }
            clean = clean.replace(/<\/?(think|thought|reasoning)>/gi, '');
            return { extracted, clean };
        };

        try {
            const res = await fetch('/api/search/ai-summary', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ query, tab, precision: isPrecision })
            });
            if (!res.ok || !res.body) throw new Error('STREAM_ERR');
            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buf = '';
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    try {
                        const msg = JSON.parse(line.slice(6));
                        if (msg.meta) {
                            const refs = [];
                            if (msg.meta.webBotCount > 0) refs.push(`웹봇 본문 ${msg.meta.webBotCount}건`);
                            if (msg.meta.internalTotal > 0) refs.push(`내부 자료 ${msg.meta.internalTotal}건`);
                            if (msg.meta.mode === 'local') {
                                badge.textContent = msg.meta.precision
                                    ? '🔒 AI 정밀 요약 · 로컬 모델'
                                    : '🔒 AI 한눈에 요약 · 로컬 모델';
                                canUpgrade = Boolean(msg.meta.canUpgrade);
                                const modelLabel = msg.meta.model ? ` (${msg.meta.model})` : '';
                                if (refs.length > 0 || modelLabel) {
                                    note.textContent = `${refs.length > 0 ? `${refs.join(' · ')} 참고` : '검색 결과 참고'}${modelLabel}`;
                                    note.style.display = 'block';
                                }
                            } else if (msg.meta.mode === 'instant') {
                                badge.textContent = msg.meta.offline
                                    ? '⚡ 검색 결과 핵심 정리 · 로컬 AI 오프라인'
                                    : '⚡ 검색 결과 핵심 정리';
                                canUpgrade = false;
                                const parts = [];
                                if (msg.meta.offline) parts.push('로컬 AI 서버가 꺼져 있어 검색 결과를 바로 정리했습니다.');
                                if (refs.length > 0) parts.push(`${refs.join(' · ')} 참고`);
                                if (parts.length > 0) {
                                    note.textContent = parts.join(' ');
                                    note.style.display = 'block';
                                }
                            }
                        } else if (msg.thinking) {
                            appendThinking(msg.thinking, !fullText);
                        } else if (msg.token) {
                            fullText += msg.token;
                            const { extracted, clean } = splitInlineThink(fullText);
                            if (extracted && !thinkingText) {
                                ensureThinkPanel(!clean.trim());
                                if (thinkBodyEl) thinkBodyEl.textContent = extracted;
                            }
                            if (clean.trim()) {
                                finalizeThinkPanel();
                                global.JGSearchRenderers.renderAiSummaryText(body, clean);
                            }
                        } else if (msg.error) {
                            finalizeThinkPanel();
                            body.textContent = msg.error;
                        }
                    } catch (_) {}
                }
            }
            finalizeThinkPanel();
            const finalClean = splitInlineThink(fullText).clean;
            if (!finalClean.trim() && body.textContent === loadingMsg) {
                body.textContent = '요약할 검색 자료가 충분하지 않습니다.';
            } else if (canUpgrade && finalClean.trim()) {
                upgradeBtn.style.display = 'inline-flex';
            }
        } catch (_) {
            finalizeThinkPanel();
            body.textContent = 'AI 요약 생성 중 오류가 발생했습니다.';
        } finally {
            stopThinkTimer();
            aiBtn.disabled = false;
        }
    }

    global.JGSearchCardAi = {
        streamAiSummary
    };
})(window);
