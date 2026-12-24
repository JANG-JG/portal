/**
 * ==============================================================================
 * 학습지 따라쓰기 캔버스 렌더러 (study-sheet-trace.js)
 * - study-sheet.js에서 분리된 손가락/펜 따라쓰기 & 지우개 인터랙션 모듈
 * ==============================================================================
 */
(function () {
    'use strict';

    function renderTraceBlock(container, blk, deps = {}) {
        const { escapeHtml, speakText, showToast } = deps;
        const rawWord = String(blk.targetWord || '').trim();
        const chars = Array.from(rawWord);
        const nonSpaceCount = chars.filter((ch) => !/\s/.test(ch)).length;

        const meta = document.createElement('div');
        meta.className = 'trace-meta-bar';
        meta.innerHTML = `
            <span class="trace-word-label">${escapeHtml(blk.emoji || '✏️')} <strong>${escapeHtml(rawWord)}</strong> <span class="trace-praise-badge" style="display:none; margin-left:6px; padding:2px 8px; border-radius:999px; background:#dcfce7; color:#15803d; font-size:0.78rem; font-weight:800;">⭐ 잘 썼어요!</span></span>
            <div class="trace-toolbar no-print" role="group" aria-label="따라쓰기 도구">
                <button type="button" class="study-btn trace-tool-btn active" data-tool="pen" aria-pressed="true">✏️ 쓰기</button>
                <button type="button" class="study-btn trace-tool-btn" data-tool="eraser" aria-pressed="false">🧽 지우개</button>
                <button type="button" class="study-btn study-btn-outline trace-tool-btn btn-clear-canvas">🧹 다 지우기</button>
            </div>
        `;
        const praiseBadge = meta.querySelector('.trace-praise-badge');

        const wrap = document.createElement('div');
        wrap.className = 'trace-wrap trace-wrap-roomy';
        wrap.dataset.tool = 'pen';

        const guide = document.createElement('div');
        guide.className = nonSpaceCount >= 6 ? 'trace-guide trace-guide--dense' : 'trace-guide';
        guide.setAttribute('aria-hidden', 'true');
        guide.innerHTML = chars.length
            ? chars.map((ch) => /\s/.test(ch) ? '<div class="trace-char-gap"></div>' : `<div class="trace-char-box"><span>${escapeHtml(ch)}</span></div>`).join('')
            : '<div class="trace-char-box"></div>';

        const canvas = document.createElement('canvas');
        canvas.className = 'trace-canvas';
        wrap.append(guide, canvas);
        container.append(meta, wrap);

        const ctx = canvas.getContext('2d');
        let activeTool = 'pen', hasInk = false, drawing = false, strokeDistance = 0, lastPos = null, praised = false;

        const applyToolStyle = () => {
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            const isEraser = activeTool === 'eraser';
            ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
            ctx.lineWidth = isEraser ? 32 : 10;
            ctx.strokeStyle = '#ea580c';
        };

        const resizeCanvas = () => {
            const rect = wrap.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const targetW = Math.max(200, Math.floor(rect.width * dpr));
            const targetH = Math.max(160, Math.floor(rect.height * dpr));
            if (targetW === canvas.width && targetH === canvas.height) return;

            let snapshot = null;
            if (canvas.width > 0 && canvas.height > 0 && hasInk) {
                snapshot = document.createElement('canvas');
                snapshot.width = canvas.width;
                snapshot.height = canvas.height;
                snapshot.getContext('2d').drawImage(canvas, 0, 0);
            }
            canvas.width = targetW;
            canvas.height = targetH;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            if (snapshot) {
                ctx.globalCompositeOperation = 'source-over';
                ctx.drawImage(snapshot, 0, 0, rect.width, rect.height);
            }
            applyToolStyle();
        };
        requestAnimationFrame(resizeCanvas);
        wrap.closest('.worksheet-block')?.addEventListener('study:step-activated', resizeCanvas);
        if (typeof ResizeObserver === 'function') {
            new ResizeObserver(resizeCanvas).observe(wrap);
        } else {
            window.addEventListener('resize', resizeCanvas);
        }

        const getPos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
        const applyStrokeWidth = (e) => {
            if (activeTool === 'eraser') { ctx.lineWidth = 32; return; }
            ctx.lineWidth = (e && e.pointerType === 'pen' && e.pressure > 0) ? (5.2 + Math.min(1, e.pressure) * 10.8) : 10;
        };
        const beginStroke = (p, e) => {
            drawing = true; lastPos = p;
            if (activeTool === 'pen') hasInk = true;
            applyToolStyle(); applyStrokeWidth(e);
            ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 0.01, p.y + 0.01); ctx.stroke();
        };
        const moveStroke = (p, e) => {
            if (!drawing) return;
            if (activeTool === 'pen' && e && e.pointerType === 'pen' && e.pressure > 0) applyStrokeWidth(e);
            if (activeTool === 'pen' && lastPos) {
                strokeDistance += Math.hypot(p.x - lastPos.x, p.y - lastPos.y);
                if (!praised && strokeDistance >= Math.max(110, nonSpaceCount * 42)) {
                    praised = true;
                    if (praiseBadge) praiseBadge.style.display = 'inline-block';
                    showToast(`✍️ "${rawWord}" 정말 예쁘게 잘 따라 썼어요! ⭐`);
                }
            }
            lastPos = p;
            ctx.lineTo(p.x, p.y); ctx.stroke();
        };
        const endDraw = () => { drawing = false; lastPos = null; };
        if (window.StudyTablet && window.StudyTablet.bindDrawingCanvas) {
            window.StudyTablet.bindDrawingCanvas(canvas, { getPos, onStart: beginStroke, onMove: moveStroke, onEnd: endDraw, onResize: resizeCanvas });
        } else {
            canvas.addEventListener('pointerdown', (e) => { if (e.isPrimary !== false) { canvas.setPointerCapture(e.pointerId); beginStroke(getPos(e), e); } });
            canvas.addEventListener('pointermove', (e) => moveStroke(getPos(e), e));
            canvas.addEventListener('pointerup', endDraw);
            canvas.addEventListener('pointercancel', endDraw);
        }

        const toolBtns = Array.from(meta.querySelectorAll('[data-tool]'));
        const selectTool = (nextTool) => {
            activeTool = nextTool; wrap.dataset.tool = activeTool;
            toolBtns.forEach((b) => {
                const on = b.dataset.tool === activeTool;
                b.classList.toggle('active', on);
                b.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
            applyToolStyle();
        };
        toolBtns.forEach((btn) => btn.addEventListener('click', () => selectTool(btn.dataset.tool)));
        const hwCtrl = window.StudyHangulTrace
            ? window.StudyHangulTrace.enhanceTraceBlock({ meta, wrap, rawWord, speakFn: speakText, toastFn: showToast, onSelectFreeMode: selectTool })
            : null;
        meta.querySelector('.btn-clear-canvas').addEventListener('click', () => {
            ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.restore();
            hasInk = false; strokeDistance = 0; praised = false;
            if (praiseBadge) praiseBadge.style.display = 'none';
            applyToolStyle();
            if (hwCtrl && typeof hwCtrl.reset === 'function') hwCtrl.reset();
        });
    }

    window.StudySheetTrace = { renderTraceBlock };
})();
