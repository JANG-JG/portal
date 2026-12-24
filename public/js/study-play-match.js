/**
 * ==============================================================================
 * 유아 학습지 짝꿍 선 잇기(Match) 블록 렌더러 (study-play-match.js)
 * - study-play-blocks.js에서 분리된 SVG 짝꿍 선 잇기 인터랙션 모듈
 * ==============================================================================
 */
(function () {
    'use strict';

    function renderMatchBlock(container, blk, speakFn, toastFn, sheetMeta, opts = {}) {
        const { initialState = null, onStateChange = null } = opts || {};
        const statusBar = document.createElement('div');
        statusBar.className = 'match-attempt-bar';
        const board = Object.assign(document.createElement('div'), { className: 'match-board' });
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'match-svg');
        const leftCol = Object.assign(document.createElement('div'), { className: 'match-col' });
        const rightCol = Object.assign(document.createElement('div'), { className: 'match-col' });
        const pairs = blk.pairs || [];
        const rights = blk.shuffledRights || pairs.map((p) => p.right);
        const subj = sheetMeta?.subject || '';

        let selectedLeft = null;
        let wrongTries = 0;
        let matchedCount = initialState === 'correct' ? pairs.length : 0;
        let locked = initialState === 'correct';
        let lastWrongAnswer = '';

        const updateBar = (text, tone = 'info') => { statusBar.textContent = text; statusBar.dataset.tone = tone; };
        updateBar(locked ? '⭐ 이미 모든 짝꿍을 맞춘 문제예요!' : '짝꿍을 이어 보세요 (남은 기회: 2번)', locked ? 'ok' : 'info');

        const linkRecords = [];
        const drawLineBetween = (elA, elB, color = '#10b981', dashed = false, record = true) => {
            if (record) linkRecords.push({ elA, elB, color, dashed });
            const bRect = board.getBoundingClientRect();
            const aRect = elA.getBoundingClientRect();
            const cRect = elB.getBoundingClientRect();
            if (!bRect.width || !aRect.width || !cRect.width) return;
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            const attrs = {
                x1: aRect.right - bRect.left, y1: aRect.top + aRect.height / 2 - bRect.top,
                x2: cRect.left - bRect.left, y2: cRect.top + cRect.height / 2 - bRect.top,
                stroke: color, 'stroke-width': dashed ? 3.5 : 5, 'stroke-linecap': 'round'
            };
            if (dashed) attrs['stroke-dasharray'] = '6 5';
            Object.entries(attrs).forEach(([k, v]) => line.setAttribute(k, String(v)));
            svg.appendChild(line);
        };
        const redrawMatchLines = () => {
            if (!linkRecords.length || !board.getBoundingClientRect().width) return;
            svg.innerHTML = '';
            linkRecords.forEach(({ elA, elB, color, dashed }) => drawLineBetween(elA, elB, color, dashed, false));
        };

        const leftBtns = [];
        const rightBtns = [];

        pairs.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            const isVisual = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(String(p.left || ''));
            const isLangMatch = subj === 'korean' || subj === 'english' || Boolean(p.ttsText);
            const wordSpeech = String(p.ttsText || (isLangMatch ? p.right : '') || '').trim();
            const wordLang = String(p.ttsLang || (subj === 'english' ? 'en-US' : 'ko-KR'));
            btn.className = (isVisual || p.imageUrl) ? 'match-node match-node--visual' : 'match-node';
            if (p.imageUrl) {
                const img = document.createElement('img');
                img.src = p.imageUrl;
                img.alt = p.right ? `${p.right} 그림` : '낱말 그림';
                img.loading = 'lazy';
                img.className = 'match-pictogram-img';
                img.onerror = () => {
                    img.remove();
                    btn.prepend(document.createTextNode(p.left || '🌟'));
                };
                btn.appendChild(img);
            } else {
                btn.textContent = p.left;
            }
            btn.dataset.answer = p.right;
            if (locked) btn.classList.add('matched');
            if (wordSpeech) {
                btn.dataset.preserveLabel = '1';
                btn.setAttribute('aria-label', `${wordSpeech} 그림 듣기`);
                if (isVisual || p.imageUrl) btn.appendChild(Object.assign(document.createElement('span'), { className: 'match-sound-badge', textContent: '🔊' })).setAttribute('aria-hidden', 'true');
            }
            btn.addEventListener('click', () => {
                if (wordSpeech && typeof speakFn === 'function') speakFn(wordSpeech, wordLang, btn);
                if (locked || btn.classList.contains('matched')) return;
                leftCol.querySelectorAll('.match-node').forEach((n) => n.classList.remove('selected'));
                selectedLeft = btn;
                btn.classList.add('selected');
            });
            leftBtns.push(btn);
            leftCol.appendChild(btn);
        });

        rights.forEach((rVal) => {
            const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'match-node', textContent: rVal });
            btn.dataset.value = rVal;
            if (locked) btn.classList.add('matched');
            btn.addEventListener('click', () => {
                if (locked || !selectedLeft || btn.classList.contains('matched')) return;
                if (selectedLeft.dataset.answer === rVal) {
                    selectedLeft.classList.remove('selected');
                    selectedLeft.classList.add('matched');
                    btn.classList.add('matched');
                    drawLineBetween(selectedLeft, btn, '#10b981');
                    selectedLeft = null;
                    matchedCount += 1;
                    if (window.StudyFx) window.StudyFx.correct();
                    if (matchedCount >= pairs.length) {
                        locked = true;
                        updateBar(wrongTries === 0 ? '⭐ 한 번에 모두 연결했어요!' : '🌟 두 번째 도전에 모두 연결했어요!', 'ok');
                        toastFn?.('짝꿍 선 잇기 완료! 🌟');
                        onStateChange?.({ status: 'correct', attempts: wrongTries + 1, wrongCount: wrongTries, matchedCount, lastWrongAnswer });
                    } else toastFn?.('짝꿍 찾기 성공! 🌟');
                    return;
                }
                wrongTries += 1;
                lastWrongAnswer = String(rVal);
                selectedLeft.classList.remove('selected');
                selectedLeft = null;
                btn.classList.add('wrong');
                setTimeout(() => btn.classList.remove('wrong'), 550);
                if (window.StudyFx) window.StudyFx.retry();
                if (wrongTries === 1) {
                    updateBar('⚠️ 아쉬워요! 한 번만 더 선택할 수 있어요 (남은 기회 1번) 🤔', 'warn');
                    toastFn?.('한 번 더 골라볼 수 있어요! (남은 기회 1번)');
                    onStateChange?.({ status: 'retrying', attempts: 1, wrongCount: 1, matchedCount, lastWrongAnswer });
                } else {
                    locked = true;
                    updateBar('❌ 두 번 틀려서 오답으로 기록했어요! 정답 선을 확인해요 📝', 'wrong');
                    leftBtns.forEach((lBtn) => {
                        if (!lBtn.classList.contains('matched')) {
                            const rBtn = rightBtns.find((rb) => rb.dataset.value === lBtn.dataset.answer && !rb.classList.contains('matched'));
                            if (rBtn) drawLineBetween(lBtn, rBtn, '#f59e0b', true);
                        }
                    });
                    toastFn?.('두 번 틀려서 복습 노트에 저장돼요 📝');
                    onStateChange?.({ status: 'wrong', attempts: wrongTries, wrongCount: wrongTries, matchedCount, lastWrongAnswer });
                }
            });
            rightBtns.push(btn);
            rightCol.appendChild(btn);
        });
        board.append(svg, leftCol, rightCol);
        container.append(statusBar, board);
        if (typeof ResizeObserver === 'function') new ResizeObserver(redrawMatchLines).observe(board);
        board.closest('.worksheet-block')?.addEventListener('study:step-activated', redrawMatchLines);
        if (locked) {
            leftBtns.forEach((lBtn) => {
                const rBtn = rightBtns.find((rb) => rb.dataset.value === lBtn.dataset.answer);
                if (rBtn) linkRecords.push({ elA: lBtn, elB: rBtn, color: '#10b981', dashed: false });
            });
            requestAnimationFrame(redrawMatchLines);
        }
    }

    window.StudyPlayMatch = { renderMatchBlock };
})();
