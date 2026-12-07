/**
 * ==============================================================================
 * 어린이 학습실 「말하는 종합장」 컨트롤러 (study-notebook.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화 | [규칙 6] 모바일 대응
 * ==============================================================================
 */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const state = {
        childId: 'first',
        profiles: [],
        mode: 'write',
        lang: 'ko',
        paper: 'grid',
        targetWord: '',
        recognizing: false,
        listening: false,
        recognition: null,
        lastResult: null,
        words: [],
        enabled: true,
        remaining: 30,
        dailyLimit: 30
    };

    let board = null;
    let toastTimer = null;

    function showToast(msg, duration = 2600) {
        const el = $('studyToast');
        if (!el) return;
        el.textContent = String(msg || '');
        el.hidden = false;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            el.classList.remove('show');
            el.hidden = true;
        }, duration);
    }

    function speakText(text, langCode = null, btnEl = null) {
        const clean = String(text || '').trim();
        if (!clean) return;
        const resolvedLang = langCode || (state.lang === 'en' ? 'en-US' : 'ko-KR');
        if (window.StudyTts && typeof window.StudyTts.speak === 'function') {
            window.StudyTts.speak(clean, { lang: resolvedLang, button: btnEl || undefined });
            return;
        }
        if ('speechSynthesis' in window) {
            try {
                window.speechSynthesis.cancel();
                const u = new SpeechSynthesisUtterance(clean);
                u.lang = resolvedLang;
                u.rate = 0.92;
                window.speechSynthesis.speak(u);
            } catch (_) {}
        }
    }

    function getInitialChildId() {
        const q = new URLSearchParams(window.location.search).get('child')
            || new URLSearchParams(window.location.search).get('childId');
        if (q) return q;
        try { return localStorage.getItem('jg_study_active_child') || 'first'; } catch (_) { return 'first'; }
    }

    function updateBackLink() {
        const a = $('btnBackToStudy');
        if (a) a.href = `/study?child=${encodeURIComponent(state.childId)}`;
    }

    function syncGuide() {
        board?.renderGuide({ mode: state.mode, paper: state.paper, targetWord: state.targetWord });
    }

    function syncModeUi() {
        const isTrace = state.mode === 'trace';
        $('tabNbWrite')?.classList.toggle('is-active', !isTrace);
        $('tabNbWrite')?.setAttribute('aria-selected', String(!isTrace));
        $('tabNbTrace')?.classList.toggle('is-active', isTrace);
        $('tabNbTrace')?.setAttribute('aria-selected', String(isTrace));
        if ($('nbPaperBar')) $('nbPaperBar').hidden = isTrace;
        if ($('nbTraceBar')) $('nbTraceBar').hidden = !isTrace;
        if ($('btnNbRead') && !state.recognizing) {
            $('btnNbRead').textContent = isTrace ? '🔊 다 썼어! 확인해줘' : '🔊 읽어줘!';
        }
        syncGuide();
    }

    function syncLangUi() {
        const isEn = state.lang === 'en';
        $('btnLangKo')?.classList.toggle('is-active', !isEn);
        $('btnLangKo')?.setAttribute('aria-pressed', String(!isEn));
        $('btnLangEn')?.classList.toggle('is-active', isEn);
        $('btnLangEn')?.setAttribute('aria-pressed', String(isEn));
    }

    function syncQuotaBadge() {
        const el = $('nbQuotaBadge');
        if (!el) return;
        el.textContent = state.enabled
            ? `오늘 남은 읽기: ${state.remaining} / ${state.dailyLimit}회`
            : '글씨 읽기 잠시 꺼짐';
    }

    function setTraceTarget(word, { speak = true, clear = true } = {}) {
        const clean = String(word || '').replace(/[.?!,~]+$/g, '').trim().slice(0, 20);
        if (!clean) {
            showToast('따라쓸 단어를 먼저 말하거나 입력해 주세요!');
            return;
        }
        state.targetWord = clean;
        if ($('nbTraceInput')) $('nbTraceInput').value = clean;
        if ($('btnNbSpeakTarget')) $('btnNbSpeakTarget').hidden = false;
        if ($('nbTraceStatus')) $('nbTraceStatus').textContent = `✨ "${clean}" 글씨 가이드가 준비됐어요! 연한 글씨 위를 따라 써 보세요.`;
        if (clear) board?.clear();
        syncGuide();
        if (speak) speakText(clean);
    }

    function toggleSpeechInput() {
        const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Rec) {
            showToast('이 기기에서는 음성 인식을 지원하지 않아 아래 입력창에 직접 적어 주세요!');
            $('nbTraceInput')?.focus();
            return;
        }
        if (state.listening && state.recognition) {
            try { state.recognition.stop(); } catch (_) {}
            return;
        }
        const btn = $('btnNbMic');
        const st = $('nbTraceStatus');
        const rec = new Rec();
        rec.lang = state.lang === 'en' ? 'en-US' : 'ko-KR';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        state.recognition = rec;
        state.listening = true;
        btn?.classList.add('is-listening');
        if (btn) btn.textContent = '🔴 듣고 있어요... 단어를 말해 보세요!';
        if (st) st.textContent = state.lang === 'en' ? '영어 단어를 또렷하게 말해 보세요!' : '한글 단어를 또렷하게 말해 보세요!';

        rec.onresult = (event) => {
            const transcript = event?.results?.[0]?.[0]?.transcript || '';
            if (transcript.trim()) {
                if (window.StudyFx) window.StudyFx.success();
                setTraceTarget(transcript.trim(), { speak: true, clear: true });
            } else {
                showToast('목소리가 잘 안 들렸어요. 다시 한 번 말해 볼까요?');
            }
        };
        rec.onerror = () => showToast('마이크 권한을 확인하거나 아래 입력창에 직접 적어 보세요!');
        rec.onend = () => {
            state.listening = false;
            btn?.classList.remove('is-listening');
            if (btn) btn.textContent = '🎤 단어 말하기 (눌러서 말해요)';
        };
        try { rec.start(); } catch (_) {
            state.listening = false;
            btn?.classList.remove('is-listening');
            if (btn) btn.textContent = '🎤 단어 말하기 (눌러서 말해요)';
        }
    }

    function renderResultCard(res) {
        const card = $('nbResultCard');
        if (!card || !res) return;
        state.lastResult = res;
        card.hidden = false;

        $('nbResEmoji').textContent = res.emoji || '✨';
        $('nbResWord').textContent = res.readable ? res.text : '글씨를 잘 알아보지 못했어요';
        $('nbResExplain').textContent = res.readable ? (res.explanation || '') : '';
        $('nbResTip').textContent = `💡 선생님 한마디: ${res.writingTip || '차근차근 예쁘게 써 보아요!'}`;

        const sylWrap = $('nbResSyllables');
        sylWrap.innerHTML = '';
        if (res.readable && Array.isArray(res.syllables)) {
            res.syllables.forEach((ch) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'nb-syllable-chip';
                chip.textContent = ch;
                chip.setAttribute('aria-label', `${ch} 소리 듣기`);
                chip.addEventListener('click', () => {
                    if (window.StudyFx) window.StudyFx.tap();
                    speakText(ch, res.lang === 'en' ? 'en-US' : 'ko-KR', chip);
                });
                sylWrap.appendChild(chip);
            });
        }

        if ($('btnNbPracticeThis')) $('btnNbPracticeThis').hidden = !res.readable || !res.text;
        if ($('btnNbReplay')) $('btnNbReplay').hidden = !res.readable || !res.text;
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    async function handleRecognize() {
        if (state.recognizing) return;
        if (!state.enabled) return showToast('말하는 종합장 글씨 읽기 기능이 잠시 꺼져 있어요.');
        if (!board?.hasInk()) return showToast('먼저 종합장에 글씨를 써 보세요! ✏️');
        if (state.mode === 'trace' && !state.targetWord) return showToast('먼저 단어를 말하거나 입력해서 가이드를 띄워 주세요!');

        state.recognizing = true;
        const readBtn = $('btnNbRead');
        if (readBtn) {
            readBtn.disabled = true;
            readBtn.textContent = '🔎 선생님이 글씨를 읽고 있어요...';
        }
        try {
            const res = await fetch('/api/study/notebook/recognize', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    childId: state.childId,
                    imageDataUrl: board.exportStrokesPng(960),
                    lang: state.lang,
                    mode: state.mode,
                    targetWord: state.mode === 'trace' ? state.targetWord : ''
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false) {
                showToast(data.message || '글씨를 읽지 못했어요. 다시 시도해 주세요!');
                return;
            }
            if (data.quota) {
                state.remaining = data.quota.remaining;
                state.dailyLimit = data.quota.dailyLimit;
                syncQuotaBadge();
            }
            const result = data.result;
            renderResultCard(result);
            if (result.readable && result.text) {
                if (window.StudyFx) window.StudyFx.success();
                speakText(result.text, result.lang === 'en' ? 'en-US' : 'ko-KR');
                if (result.savedWord) {
                    state.words.unshift(result.savedWord);
                    renderWordbook();
                }
            } else {
                speakText(result.writingTip || '글씨를 조금 더 크게 써 볼까요?', 'ko-KR');
            }
        } catch (_) {
            showToast('네트워크 상태를 확인하고 다시 눌러 주세요!');
        } finally {
            state.recognizing = false;
            if (readBtn) {
                readBtn.disabled = false;
                readBtn.textContent = state.mode === 'trace' ? '🔊 다 썼어! 확인해줘' : '🔊 읽어줘!';
            }
        }
    }

    async function handleSaveArtwork() {
        if (!board?.hasInk()) return showToast('저장할 글씨나 그림을 먼저 써 주세요!');
        const btn = $('btnNbSaveArt');
        if (btn) btn.disabled = true;
        try {
            const titleText = state.lastResult?.text || state.targetWord || '말하는 종합장 글씨';
            const res = await fetch('/api/study/artworks', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    childId: state.childId,
                    title: `말하는 종합장 - ${titleText}`.slice(0, 40),
                    templateId: 'speaking_notebook',
                    sheetId: 0,
                    imageDataUrl: board.exportStrokesPng(1080),
                    shareToAlbum: false
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false) showToast(data.message || '작품 저장에 실패했어요.');
            else {
                if (window.StudyFx) window.StudyFx.success();
                showToast('🖼️ 내 글씨를 작품 갤러리에 예쁘게 보관했어요!');
            }
        } catch (_) {
            showToast('작품을 저장하지 못했어요.');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function renderWordbook() {
        const grid = $('nbWordbookGrid');
        if ($('nbWordbookCount')) $('nbWordbookCount').textContent = `${state.words.length}개`;
        if (!grid) return;
        if (!state.words.length) {
            grid.innerHTML = '<p style="color:#64748b; font-size:0.9rem; grid-column:1/-1; margin:4px 0;">단어를 쓰고 [읽어줘!]를 누르면 여기에 나만의 단어장이 차곡차곡 쌓여요!</p>';
            return;
        }
        grid.innerHTML = '';
        state.words.forEach((w) => {
            const card = document.createElement('div');
            card.className = 'nb-word-item';
            card.innerHTML = `
                <div class="nb-word-top">
                    <span class="nb-word-title">${esc(w.emoji || '✏️')} ${esc(w.text)}</span>
                    <button type="button" class="nb-word-del" aria-label="${esc(w.text)} 삭제">✕</button>
                </div>
                <div class="nb-word-meta">${w.lang === 'en' ? '🔤 영어' : '🇰🇷 한글'}${w.mode === 'trace' ? ' · 따라쓰기' : ''}</div>
                <div class="nb-word-actions">
                    <button type="button" class="nb-word-mini-btn" data-act="speak">🔊 듣기</button>
                    <button type="button" class="nb-word-mini-btn" data-act="trace">✍️ 따라쓰기</button>
                </div>
            `;
            card.querySelector('[data-act="speak"]').addEventListener('click', (e) => speakText(w.text, w.lang === 'en' ? 'en-US' : 'ko-KR', e.currentTarget));
            card.querySelector('[data-act="trace"]').addEventListener('click', () => {
                state.lang = w.lang === 'en' ? 'en' : 'ko';
                state.mode = 'trace';
                syncLangUi();
                syncModeUi();
                setTraceTarget(w.text, { speak: true, clear: true });
                window.scrollTo({ top: 0, behavior: 'smooth' });
            });
            card.querySelector('.nb-word-del').addEventListener('click', async () => {
                const res = await fetch(`/api/study/notebook/words/${encodeURIComponent(w.id)}?childId=${encodeURIComponent(state.childId)}`, { method: 'DELETE', credentials: 'same-origin' });
                if (res.ok) {
                    state.words = state.words.filter((item) => item.id !== w.id);
                    renderWordbook();
                }
            });
            grid.appendChild(card);
        });
    }

    function renderChildTabs() {
        const wrap = $('nbChildTabs');
        if (!wrap) return;
        wrap.innerHTML = '';
        state.profiles.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `nb-seg-btn${p.id === state.childId ? ' is-active' : ''}`;
            btn.setAttribute('aria-pressed', String(p.id === state.childId));
            btn.textContent = `${p.avatarEmoji || '🧒'} ${p.displayName}`;
            btn.addEventListener('click', () => {
                if (state.childId === p.id) return;
                state.childId = p.id;
                try { localStorage.setItem('jg_study_active_child', p.id); } catch (_) {}
                updateBackLink();
                loadStatus();
            });
            wrap.appendChild(btn);
        });
    }

    async function loadStatus() {
        try {
            const res = await fetch(`/api/study/notebook/status?childId=${encodeURIComponent(state.childId)}`, { credentials: 'same-origin' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false) return;
            state.childId = data.childId || state.childId;
            state.profiles = Array.isArray(data.profiles) ? data.profiles : [];
            state.enabled = data.enabled !== false;
            state.dailyLimit = Number(data.dailyLimit || 30);
            state.remaining = Number(data.remaining ?? state.dailyLimit);
            state.words = Array.isArray(data.words) ? data.words : [];
            renderChildTabs();
            syncQuotaBadge();
            renderWordbook();
            updateBackLink();
        } catch (_) {
            showToast('종합장 정보를 불러오지 못했어요.');
        }
    }

    function init() {
        const canvas = $('nbCanvas');
        if (!canvas || !window.StudyNotebookCanvas) return;
        board = window.StudyNotebookCanvas.createCanvasController({
            canvas,
            guideLayer: $('nbGuideLayer'),
            onUndoChange: (canUndo) => { if ($('btnNbUndo')) $('btnNbUndo').disabled = !canUndo; }
        });

        state.childId = getInitialChildId();
        updateBackLink();
        syncGuide();
        board.resize(false);
        window.addEventListener('resize', () => board.resize(true));

        document.querySelectorAll('[data-nb-mode]').forEach((btn) => btn.addEventListener('click', () => {
            state.mode = btn.dataset.nbMode === 'trace' ? 'trace' : 'write';
            syncModeUi();
        }));
        document.querySelectorAll('[data-nb-lang]').forEach((btn) => btn.addEventListener('click', () => {
            state.lang = btn.dataset.nbLang === 'en' ? 'en' : 'ko';
            syncLangUi();
        }));
        document.querySelectorAll('[data-nb-paper]').forEach((btn) => btn.addEventListener('click', () => {
            state.paper = btn.dataset.nbPaper || 'grid';
            document.querySelectorAll('[data-nb-paper]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
            syncGuide();
        }));
        document.querySelectorAll('[data-pen-color]').forEach((btn) => btn.addEventListener('click', () => {
            board.setPenColor(btn.dataset.penColor || '#1e293b');
            $('btnNbEraser')?.classList.remove('is-active');
            $('btnNbEraser')?.setAttribute('aria-pressed', 'false');
            document.querySelectorAll('[data-pen-color]').forEach((b) => b.classList.toggle('is-active', b === btn));
        }));
        document.querySelectorAll('[data-pen-size]').forEach((btn) => btn.addEventListener('click', () => {
            board.setPenSize(btn.dataset.penSize);
            document.querySelectorAll('[data-pen-size]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
                b.setAttribute('aria-pressed', String(b === btn));
            });
        }));

        $('btnNbEraser')?.addEventListener('click', () => {
            const on = board.toggleEraser();
            $('btnNbEraser')?.classList.toggle('is-active', on);
            $('btnNbEraser')?.setAttribute('aria-pressed', String(on));
        });
        $('btnNbUndo')?.addEventListener('click', () => { if (board.undo() && window.StudyFx) window.StudyFx.tap(); });
        $('btnNbClear')?.addEventListener('click', () => { board.clear(); if (window.StudyFx) window.StudyFx.tap(); });

        $('btnNbMic')?.addEventListener('click', toggleSpeechInput);
        $('nbTraceForm')?.addEventListener('submit', (e) => { e.preventDefault(); setTraceTarget($('nbTraceInput')?.value || '', { speak: true, clear: true }); });
        $('btnNbSpeakTarget')?.addEventListener('click', (e) => { if (state.targetWord) speakText(state.targetWord, null, e.currentTarget); });
        $('btnNbRead')?.addEventListener('click', handleRecognize);
        $('btnNbSaveArt')?.addEventListener('click', handleSaveArtwork);
        $('btnNbReplay')?.addEventListener('click', (e) => { if (state.lastResult?.text) speakText(state.lastResult.text, state.lastResult.lang === 'en' ? 'en-US' : 'ko-KR', e.currentTarget); });
        $('btnNbPracticeThis')?.addEventListener('click', () => {
            if (!state.lastResult?.text) return;
            state.lang = state.lastResult.lang === 'en' ? 'en' : 'ko';
            state.mode = 'trace';
            syncLangUi();
            syncModeUi();
            setTraceTarget(state.lastResult.text, { speak: true, clear: true });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        $('btnNbNextWord')?.addEventListener('click', () => {
            board.clear();
            if ($('nbResultCard')) $('nbResultCard').hidden = true;
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });

        loadStatus();
    }

    document.addEventListener('DOMContentLoaded', init);
})();
