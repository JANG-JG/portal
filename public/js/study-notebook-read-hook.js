/**
 * ==============================================================================
 * 자유 스케치북 「🔊 글씨 읽어주기」 연동 훅 (study-notebook-read-hook.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 6] 뉴트럴 카드
 * - 기존 자유 스케치북(studioKind === 'free') 도구바에 글씨 인식·낭독 버튼을 추가
 * ==============================================================================
 */
(function () {
    'use strict';

    function exportCanvasOnWhite(drawCanvas, maxWidth = 960) {
        const srcW = drawCanvas.width || 800;
        const srcH = drawCanvas.height || 500;
        const scale = srcW > maxWidth ? maxWidth / srcW : 1;
        const out = document.createElement('canvas');
        out.width = Math.max(1, Math.round(srcW * scale));
        out.height = Math.max(1, Math.round(srcH * scale));
        const octx = out.getContext('2d');
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, out.width, out.height);
        octx.drawImage(drawCanvas, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
    }

    function speakResult(text, lang = 'ko') {
        const resolved = lang === 'en' ? 'en-US' : 'ko-KR';
        if (window.StudyTts && typeof window.StudyTts.speak === 'function') {
            window.StudyTts.speak(text, { lang: resolved });
            return;
        }
        if ('speechSynthesis' in window) {
            try {
                window.speechSynthesis.cancel();
                const u = new SpeechSynthesisUtterance(text);
                u.lang = resolved;
                window.speechSynthesis.speak(u);
            } catch (_) {}
        }
    }

    function attachFreeSketchReadButton({ actionsBar, container, getContext, toastFn }) {
        if (!actionsBar || !container || typeof getContext !== 'function') return;

        let activeLang = 'ko';
        let busy = false;

        const langBtn = document.createElement('button');
        langBtn.type = 'button';
        langBtn.className = 'study-btn study-btn-outline';
        langBtn.textContent = '🇰🇷 한글 읽기';
        langBtn.title = '한글/영어 글씨 인식 모드 전환';
        langBtn.addEventListener('click', () => {
            activeLang = activeLang === 'ko' ? 'en' : 'ko';
            langBtn.textContent = activeLang === 'ko' ? '🇰🇷 한글 읽기' : '🔤 영어 읽기';
        });

        const readBtn = document.createElement('button');
        readBtn.type = 'button';
        readBtn.className = 'study-btn study-btn-primary';
        readBtn.textContent = '🔊 글씨 읽어주기';

        const resultBox = document.createElement('div');
        resultBox.className = 'no-print';
        resultBox.hidden = true;
        resultBox.style.cssText = 'margin-top:10px; padding:12px 14px; background:#ffffff; border:1px solid #e2e8f0; border-radius:14px; box-sizing:border-box; max-width:100%;';

        readBtn.addEventListener('click', async () => {
            if (busy) return;
            const ctxObj = getContext();
            if (!ctxObj?.drawCanvas || !ctxObj.hasAnyPaint) {
                if (typeof toastFn === 'function') toastFn('먼저 스케치북에 글씨를 써 보세요! ✏️');
                return;
            }
            busy = true;
            readBtn.disabled = true;
            readBtn.textContent = '🔎 글씨 읽는 중...';

            try {
                const imageDataUrl = exportCanvasOnWhite(ctxObj.drawCanvas, 960);
                const res = await fetch('/api/study/notebook/recognize', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        childId: ctxObj.childId || 'first',
                        imageDataUrl,
                        lang: activeLang,
                        mode: 'write',
                        saveToWordbook: true
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || data.success === false) {
                    if (typeof toastFn === 'function') toastFn(data.message || '글씨를 읽지 못했어요.');
                    return;
                }
                const r = data.result || {};
                resultBox.hidden = false;
                resultBox.innerHTML = '';

                const head = document.createElement('div');
                head.style.cssText = 'display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px;';
                const title = document.createElement('strong');
                title.style.cssText = 'font-size:1.25rem; color:#0f172a;';
                title.textContent = r.readable ? `${r.emoji || '✨'} ${r.text}` : '🤔 글씨를 잘 알아보지 못했어요';

                const link = document.createElement('a');
                link.href = `/study/notebook?child=${encodeURIComponent(ctxObj.childId || 'first')}`;
                link.className = 'study-link-btn study-btn-outline';
                link.style.cssText = 'font-size:0.8rem; min-height:32px; padding:4px 10px;';
                link.textContent = '📒 말하는 종합장 열기';
                head.append(title, link);
                resultBox.appendChild(head);

                if (r.readable && r.explanation) {
                    const p = document.createElement('p');
                    p.style.cssText = 'margin:0 0 6px; font-size:0.9rem; font-weight:700; color:#334155;';
                    p.textContent = r.explanation;
                    resultBox.appendChild(p);
                }
                if (r.writingTip) {
                    const tip = document.createElement('div');
                    tip.style.cssText = 'font-size:0.84rem; font-weight:700; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:8px 10px;';
                    tip.textContent = `💡 ${r.writingTip}`;
                    resultBox.appendChild(tip);
                }

                if (r.readable && r.text) {
                    if (window.StudyFx) window.StudyFx.success();
                    speakResult(r.text, r.lang || activeLang);
                } else {
                    speakResult(r.writingTip || '글씨를 조금 더 크게 써 볼까요?', 'ko');
                }
            } catch (_) {
                if (typeof toastFn === 'function') toastFn('글씨를 읽는 중 오류가 발생했어요.');
            } finally {
                busy = false;
                readBtn.disabled = false;
                readBtn.textContent = '🔊 글씨 읽어주기';
            }
        });

        actionsBar.append(langBtn, readBtn);
        container.appendChild(resultBox);
    }

    window.StudyNotebookReadHook = {
        attachFreeSketchReadButton
    };
})();
