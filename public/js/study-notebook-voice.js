/**
 * ==============================================================================
 * 말하는 종합장 음성 인식 모듈 (study-notebook-voice.js)
 * ------------------------------------------------------------------------------
 * - 1순위: MediaRecorder + 실시간 무음 감지(VAD) + Gemini 2.5 Flash Audio STT
 *   (iOS Safari/PWA, Android Chrome, Samsung Internet, PC 브라우저 전 기기 호환)
 * - 2순위: Web Speech API 폴백 (interim 자동 확정 + 상세 오류 안내)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 * ==============================================================================
 */
(function () {
    'use strict';

    const MAX_REC_MS = 5500;
    const SILENCE_STOP_MS = 1350;
    const VOICE_RMS_THRESHOLD = 0.022;

    function pickSupportedMime() {
        if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
        const candidates = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/mp4',
            'audio/ogg;codecs=opus',
            'audio/ogg'
        ];
        for (const mime of candidates) {
            try {
                if (MediaRecorder.isTypeSupported(mime)) return mime;
            } catch (_) {}
        }
        return '';
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => reject(new Error('READ_FAIL'));
            reader.readAsDataURL(blob);
        });
    }

    function createVoiceController({ onStateChange, onStatusText, onTranscript, onToast, getLang }) {
        let mode = 'idle'; // 'idle' | 'recording' | 'processing' | 'speech'
        let streamRef = null;
        let recorder = null;
        let chunks = [];
        let audioCtx = null;
        let vadTimer = null;
        let maxTimer = null;
        let speechRec = null;
        let canceled = false;

        function setMode(next) {
            mode = next;
            onStateChange?.(next);
        }

        function cleanupMedia() {
            if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
            if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
            if (audioCtx) {
                audioCtx.close().catch(() => {});
                audioCtx = null;
            }
            if (streamRef) {
                streamRef.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
                streamRef = null;
            }
            recorder = null;
        }

        async function uploadAudioBlob(blob) {
            setMode('processing');
            onStatusText?.('🔎 선생님이 목소리를 듣고 단어를 적고 있어요...');
            try {
                const audioDataUrl = await blobToDataUrl(blob);
                const lang = getLang?.() === 'en' ? 'en' : 'ko';
                const res = await fetch('/api/study/notebook/transcribe', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ audioDataUrl, lang })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || data.success === false) {
                    onToast?.(data.message || '목소리를 알아듣지 못했어요. 다시 한 번 말해 볼까요?');
                    onStatusText?.('다시 마이크를 눌러 또렷하게 말하거나 아래에 직접 입력해 보세요!');
                    return;
                }
                if (data.heard && data.text) {
                    onTranscript?.(data.text);
                } else {
                    onToast?.(data.message || '목소리가 잘 안 들렸어요. 마이크 가까이에서 또렷하게 말해 볼까요?');
                    onStatusText?.('목소리가 작았어요! 마이크를 누르고 조금 더 크게 말해 보세요.');
                }
            } catch (_) {
                onToast?.('네트워크 상태를 확인하고 다시 말해 보거나 아래에 직접 입력해 주세요!');
                onStatusText?.('네트워크 연결을 확인해 주세요.');
            } finally {
                setMode('idle');
            }
        }

        function stopMediaRecording({ discard = false } = {}) {
            canceled = discard;
            if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
            if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
            if (recorder && recorder.state !== 'inactive') {
                try { recorder.stop(); } catch (_) {
                    cleanupMedia();
                    setMode('idle');
                }
            } else {
                cleanupMedia();
                if (mode === 'recording') setMode('idle');
            }
        }

        async function startMediaRecording() {
            canceled = false;
            chunks = [];
            try {
                streamRef = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                });
                window.StudyPwaMic?.sync?.();
            } catch (err) {
                window.StudyPwaMic?.sync?.();
                const name = err?.name || '';
                if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
                    onToast?.('마이크 권한이 차단되어 있어요. 브라우저 설정에서 마이크를 허용해 주세요!');
                    onStatusText?.('마이크 권한을 허용하거나 아래 입력창에 단어를 직접 적어 주세요.');
                } else if (name === 'NotFoundError') {
                    onToast?.('연결된 마이크를 찾을 수 없어요. 아래 입력창에 직접 적어 주세요!');
                    onStatusText?.('연결된 마이크가 없어요. 아래 입력창을 이용해 주세요.');
                } else {
                    onToast?.('마이크를 켤 수 없어요. 아래 입력창에 단어를 직접 적어 주세요!');
                }
                setMode('idle');
                return;
            }

            const mime = pickSupportedMime();
            try {
                recorder = mime ? new MediaRecorder(streamRef, { mimeType: mime }) : new MediaRecorder(streamRef);
            } catch (_) {
                recorder = new MediaRecorder(streamRef);
            }

            recorder.ondataavailable = (ev) => {
                if (ev.data && ev.data.size > 0) chunks.push(ev.data);
            };
            recorder.onstop = () => {
                const usedMime = recorder?.mimeType || mime || 'audio/webm';
                const blob = new Blob(chunks, { type: usedMime });
                chunks = [];
                cleanupMedia();
                if (canceled) {
                    setMode('idle');
                    return;
                }
                if (blob.size < 400) {
                    onToast?.('녹음이 너무 짧았어요. 버튼을 누르고 단어를 또렷하게 말해 보세요!');
                    setMode('idle');
                    return;
                }
                uploadAudioBlob(blob);
            };

            setMode('recording');
            const isEn = getLang?.() === 'en';
            onStatusText?.(isEn
                ? '🎙️ 듣고 있어요! 영어 단어를 말하고 잠깐 멈추면 자동으로 인식돼요.'
                : '🎙️ 듣고 있어요! 한글 단어를 말하고 잠깐 멈추면 자동으로 인식돼요.');

            // 실시간 소리 감지(VAD)로 말 끝나면 자동 종료
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) {
                    audioCtx = new AudioCtx();
                    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
                    const source = audioCtx.createMediaStreamSource(streamRef);
                    const analyser = audioCtx.createAnalyser();
                    analyser.fftSize = 512;
                    source.connect(analyser);
                    const buf = new Float32Array(analyser.fftSize);
                    let heardVoice = false;
                    let lastVoiceAt = Date.now();
                    const startedAt = Date.now();
                    vadTimer = setInterval(() => {
                        if (mode !== 'recording') return;
                        analyser.getFloatTimeDomainData(buf);
                        let sum = 0;
                        for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
                        const rms = Math.sqrt(sum / buf.length);
                        const now = Date.now();
                        if (rms >= VOICE_RMS_THRESHOLD) {
                            if (!heardVoice) {
                                heardVoice = true;
                                onStatusText?.('🔊 목소리가 잘 들려요! 다 말하면 잠깐 멈추거나 버튼을 누르세요.');
                            }
                            lastVoiceAt = now;
                        } else if (heardVoice && now - lastVoiceAt >= SILENCE_STOP_MS && now - startedAt >= 1200) {
                            stopMediaRecording({ discard: false });
                        }
                    }, 80);
                }
            } catch (_) {}

            recorder.start();
            maxTimer = setTimeout(() => stopMediaRecording({ discard: false }), MAX_REC_MS);
        }

        function startWebSpeechFallback() {
            const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!Rec) {
                onToast?.('이 기기에서는 마이크 입력을 지원하지 않아 아래 입력창에 직접 적어 주세요!');
                return;
            }
            const rec = new Rec();
            rec.lang = getLang?.() === 'en' ? 'en-US' : 'ko-KR';
            rec.interimResults = true;
            rec.maxAlternatives = 1;
            let bestText = '';
            let delivered = false;
            speechRec = rec;
            setMode('speech');
            onStatusText?.(getLang?.() === 'en' ? '🎙️ 영어 단어를 또렷하게 말해 보세요!' : '🎙️ 한글 단어를 또렷하게 말해 보세요!');

            rec.onresult = (event) => {
                let finalTxt = '';
                let interimTxt = '';
                for (let i = 0; i < event.results.length; i += 1) {
                    const t = event.results[i]?.[0]?.transcript || '';
                    if (event.results[i].isFinal) finalTxt += t;
                    else interimTxt += t;
                }
                const current = (finalTxt || interimTxt).trim();
                if (current) {
                    bestText = current;
                    onStatusText?.(`🔊 "${current}"...`);
                }
                if (finalTxt.trim() && !delivered) {
                    delivered = true;
                    onTranscript?.(finalTxt.trim());
                }
            };
            rec.onerror = (ev) => {
                const code = ev?.error || '';
                if (code === 'not-allowed' || code === 'service-not-allowed') {
                    onToast?.('마이크 권한을 허용하거나 아래 입력창에 직접 적어 주세요!');
                } else if (code === 'no-speech') {
                    onToast?.('목소리가 잘 안 들렸어요. 다시 한 번 말해 볼까요?');
                } else {
                    onToast?.('음성 인식이 잠시 불안정해요. 아래 입력창에 직접 적어 보세요!');
                }
            };
            rec.onend = () => {
                speechRec = null;
                setMode('idle');
                if (!delivered && bestText) {
                    delivered = true;
                    onTranscript?.(bestText);
                }
            };
            try { rec.start(); } catch (_) {
                speechRec = null;
                setMode('idle');
            }
        }

        function toggle() {
            if (mode === 'processing') return;
            if (mode === 'recording') {
                stopMediaRecording({ discard: false });
                return;
            }
            if (mode === 'speech' && speechRec) {
                try { speechRec.stop(); } catch (_) {}
                return;
            }
            const canRecord = window.isSecureContext
                && navigator.mediaDevices
                && typeof navigator.mediaDevices.getUserMedia === 'function'
                && typeof MediaRecorder !== 'undefined';
            if (canRecord) {
                startMediaRecording();
            } else {
                startWebSpeechFallback();
            }
        }

        function stop() {
            if (mode === 'recording') stopMediaRecording({ discard: true });
            if (speechRec) {
                try { speechRec.abort(); } catch (_) {}
                speechRec = null;
            }
            if (mode !== 'processing') setMode('idle');
        }

        return { toggle, stop };
    }

    window.StudyNotebookVoice = { createVoiceController };
})();
