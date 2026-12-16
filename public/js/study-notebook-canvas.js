/**
 * ==============================================================================
 * 「말하는 종합장」 캔버스 드로잉 & 원고지·줄공책 가이드 모듈
 * (study-notebook-canvas.js)
 * ------------------------------------------------------------------------------
 * [규칙 3] 500줄 이하 모듈화 | [규칙 6] 터치/스타일러스 최적화
 * ==============================================================================
 */
(function () {
    'use strict';

    const esc = (v) => String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    function buildGuideSvg({ mode, paper, targetWord }) {
        const W = 800;
        const H = 500;
        if (mode === 'trace') {
            const chars = Array.from(String(targetWord || '').trim()).slice(0, 12);
            if (!chars.length) {
                return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">
                    <rect width="${W}" height="${H}" fill="#ffffff"/>
                    <text x="400" y="255" text-anchor="middle" font-size="30" font-weight="700" fill="#94a3b8">위에서 단어를 말하거나 입력해 보세요!</text>
                </svg>`;
            }
            const rows = chars.length > 6
                ? [chars.slice(0, Math.ceil(chars.length / 2)), chars.slice(Math.ceil(chars.length / 2))]
                : [chars];
            const maxCols = Math.max(...rows.map((r) => r.length), 1);
            const padX = 36;
            const padY = 32;
            const gap = 14;
            const cellSize = Math.min(
                Math.floor((W - padX * 2 - gap * (maxCols - 1)) / maxCols),
                Math.floor((H - padY * 2 - gap * (rows.length - 1)) / rows.length),
                rows.length === 1 ? 260 : 195
            );
            const totalH = rows.length * cellSize + (rows.length - 1) * gap;
            const startY = Math.round((H - totalH) / 2);
            const items = [];

            rows.forEach((rowChars, rIdx) => {
                const rowW = rowChars.length * cellSize + (rowChars.length - 1) * gap;
                const startX = Math.round((W - rowW) / 2);
                const y = startY + rIdx * (cellSize + gap);
                rowChars.forEach((ch, cIdx) => {
                    const x = startX + cIdx * (cellSize + gap);
                    const cx = x + cellSize / 2;
                    const cy = y + cellSize / 2;
                    const fontSize = Math.round(cellSize * (/[A-Za-z0-9]/.test(ch) ? 0.68 : 0.66));
                    items.push(
                        `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="14" fill="#ffffff" stroke="#94a3b8" stroke-width="2"/>`,
                        `<line x1="${cx}" y1="${y + 8}" x2="${cx}" y2="${y + cellSize - 8}" stroke="#e2e8f0" stroke-width="1.5" stroke-dasharray="6 6"/>`,
                        `<line x1="${x + 8}" y1="${cy}" x2="${x + cellSize - 8}" y2="${cy}" stroke="#e2e8f0" stroke-width="1.5" stroke-dasharray="6 6"/>`,
                        ch.trim()
                            ? `<text x="${cx}" y="${cy + Math.round(fontSize * 0.34)}" text-anchor="middle" font-size="${fontSize}" font-weight="800" fill="#cbd5e1" font-family="Pretendard, sans-serif">${esc(ch)}</text>`
                            : ''
                    );
                });
            });
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${items.join('')}</svg>`;
        }

        if (paper === 'blank') {
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/></svg>`;
        }
        if (paper === 'lined') {
            const lines = [];
            for (let y = 100; y < H - 30; y += 95) {
                lines.push(`<line x1="28" y1="${y}" x2="${W - 28}" y2="${y}" stroke="#93c5fd" stroke-width="2" stroke-dasharray="8 6"/>`);
                lines.push(`<line x1="28" y1="${y - 47}" x2="${W - 28}" y2="${y - 47}" stroke="#e2e8f0" stroke-width="1.2" stroke-dasharray="4 6"/>`);
            }
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${lines.join('')}</svg>`;
        }

        const cols = 4;
        const rows = 2;
        const gap = 14;
        const cell = 176;
        const startX = Math.round((W - (cols * cell + (cols - 1) * gap)) / 2);
        const startY = Math.round((H - (rows * cell + (rows - 1) * gap)) / 2);
        const boxes = [];
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const x = startX + c * (cell + gap);
                const y = startY + r * (cell + gap);
                const cx = x + cell / 2;
                const cy = y + cell / 2;
                boxes.push(
                    `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="12" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.8"/>`,
                    `<line x1="${cx}" y1="${y + 6}" x2="${cx}" y2="${y + cell - 6}" stroke="#e2e8f0" stroke-width="1.2" stroke-dasharray="5 5"/>`,
                    `<line x1="${x + 6}" y1="${cy}" x2="${x + cell - 6}" y2="${cy}" stroke="#e2e8f0" stroke-width="1.2" stroke-dasharray="5 5"/>`
                );
            }
        }
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${boxes.join('')}</svg>`;
    }

    function createCanvasController({ canvas, guideLayer, onUndoChange }) {
        const ctx = canvas.getContext('2d');
        const MAX_UNDO = 15;
        let penColor = '#1e293b';
        let penSize = 8;
        let isEraser = false;
        let drawing = false;
        let hasInk = false;
        let lastPt = null;
        const undoStack = [];

        function notifyUndo() {
            if (typeof onUndoChange === 'function') onUndoChange(undoStack.length > 0);
        }

        function renderGuide(opts) {
            if (guideLayer) guideLayer.innerHTML = buildGuideSvg(opts);
        }

        function resize(preserve = true) {
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const nextW = Math.round(rect.width * dpr);
            const nextH = Math.round(rect.height * dpr);
            if (canvas.width === nextW && canvas.height === nextH) return;

            let snapshot = null;
            if (preserve && hasInk && canvas.width > 0 && canvas.height > 0) {
                snapshot = document.createElement('canvas');
                snapshot.width = canvas.width;
                snapshot.height = canvas.height;
                snapshot.getContext('2d').drawImage(canvas, 0, 0);
            }
            canvas.width = nextW;
            canvas.height = nextH;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            if (snapshot) ctx.drawImage(snapshot, 0, 0, rect.width, rect.height);
        }

        function pushUndo() {
            if (!canvas.width || !canvas.height) return;
            const snap = document.createElement('canvas');
            snap.width = canvas.width;
            snap.height = canvas.height;
            snap.getContext('2d').drawImage(canvas, 0, 0);
            undoStack.push({ snap, prevInk: hasInk });
            if (undoStack.length > MAX_UNDO) undoStack.shift();
            notifyUndo();
        }

        function clear() {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.restore();
            undoStack.length = 0;
            hasInk = false;
            notifyUndo();
        }

        function undo() {
            const item = undoStack.pop();
            notifyUndo();
            if (!item) return false;
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(item.snap, 0, 0);
            ctx.restore();
            hasInk = Boolean(item.prevInk);
            return true;
        }

        function getPt(e) {
            const rect = canvas.getBoundingClientRect();
            return { x: e.clientX - rect.left, y: e.clientY - rect.top };
        }

        canvas.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            e.preventDefault();
            canvas.setPointerCapture(e.pointerId);
            pushUndo();
            drawing = true;
            const pt = getPt(e);
            lastPt = pt;
            ctx.save();
            ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
            const w = isEraser ? penSize * 2.4 : penSize;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, w / 2, 0, Math.PI * 2);
            ctx.fillStyle = isEraser ? 'rgba(0,0,0,1)' : penColor;
            ctx.fill();
            ctx.restore();
            if (!isEraser) hasInk = true;
        });

        canvas.addEventListener('pointermove', (e) => {
            if (!drawing || !lastPt) return;
            e.preventDefault();
            const pt = getPt(e);
            ctx.save();
            ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
            ctx.strokeStyle = isEraser ? 'rgba(0,0,0,1)' : penColor;
            ctx.lineWidth = isEraser ? penSize * 2.4 : penSize;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(lastPt.x, lastPt.y);
            ctx.lineTo(pt.x, pt.y);
            ctx.stroke();
            ctx.restore();
            lastPt = pt;
            if (!isEraser) hasInk = true;
        });

        const endDraw = () => { drawing = false; lastPt = null; };
        canvas.addEventListener('pointerup', endDraw);
        canvas.addEventListener('pointercancel', endDraw);

        function exportStrokesPng(maxWidth = 960) {
            const srcW = canvas.width || 800;
            const srcH = canvas.height || 500;
            const scale = srcW > maxWidth ? maxWidth / srcW : 1;
            const out = document.createElement('canvas');
            out.width = Math.max(1, Math.round(srcW * scale));
            out.height = Math.max(1, Math.round(srcH * scale));
            const octx = out.getContext('2d');
            octx.fillStyle = '#ffffff';
            octx.fillRect(0, 0, out.width, out.height);
            octx.drawImage(canvas, 0, 0, out.width, out.height);
            return out.toDataURL('image/png');
        }

        return {
            renderGuide,
            resize,
            clear,
            undo,
            exportStrokesPng,
            hasInk: () => hasInk,
            setPenColor: (c) => { penColor = c; isEraser = false; canvas.classList.remove('is-eraser'); },
            setPenSize: (s) => { penSize = Number(s) || 8; },
            toggleEraser: () => { isEraser = !isEraser; canvas.classList.toggle('is-eraser', isEraser); return isEraser; }
        };
    }

    window.StudyNotebookCanvas = { createCanvasController };
})();
