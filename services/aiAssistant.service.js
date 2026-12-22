/**
 * 🤖 JG 포털 LG EXAONE 4.0 로컬 AI 비서 서비스 (aiAssistant.service.js)
 * - 로컬 워크스테이션 PC (.env OLLAMA_HOST) Ollama API 내부망 연동
 * - 모델: exaone4:opt (LG AI연구원 국산 초경량 LLM EXAONE 4.0 1.2B)
 * - 건강 데이터 기반 스마트 데일리 브리핑 및 가족 대화형 챗봇
 * - 무장애 설계: PC 오프라인/지연 시 0.1초 만에 기본 규칙 브리핑으로 자동 폴백
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const http = require('http');
const { searchWikiContent, createWikiPage, getWikiPageDetail, updateWikiPage } = require('./wikiSummary.service');
const { searchAlbumPhotos } = require('./albumSummary.service');
const { refineMemoToWiki, smartMergeOrDraftWiki, stripThinkTags } = require('./aiKnowledge.service');
const { describeFeelKo, koreanizeWeatherWords } = require('./weatherKo.util');
const { handleActionIntent } = require('./aiActionAgent.service');
const { buildAiChatPrompt } = require('./aiContextRouter.service');
const { detectPromptInjection, scrubPromptPii } = require('./ai/aiGuardrails.service');

const { OLLAMA_HOST, getChatModel, getBalancedModel, selectChatModel, ensureModelSlot, restoreResidentModel } = require('./aiModelRouter.service');
const { getTimeSlot } = require('./dailyBriefing.service');
// 평상시 대화·상태 점검·위키 처리는 getChatModel, 데일리 브리핑은 문맥 정확도를 위해 getBalancedModel(4B) 우선 사용

// 브리핑 캐시 (사용자/상태별 1시간 유효 + 동일 시간대 SWR 6시간 + 중복 추론 방지)
const briefingCacheMap = new Map();
const userLatestBriefingMap = new Map();
const inFlightBriefingMap = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1시간
const STALE_TTL_MS = 6 * 60 * 60 * 1000; // 동일 시간대 SWR 최대 6시간

/**
 * Ollama 서버에 HTTP POST 요청을 보내는 경량 헬퍼 (의존성 제로)
 */
async function sendOllamaRequest(endpoint, payload, timeoutMs = 45000) {
    if (payload && payload.model) {
        const slot = await ensureModelSlot(payload.model); // 모델 교체 시 상주 모델 언로드 (로딩 무한 대기 방지)
        if (slot && (slot.offline || slot.forcedFallback)) {
            return Promise.reject(new Error('OLLAMA_OFFLINE'));
        }
    }
    return new Promise((resolve, reject) => {
        try {
            const urlObj = new URL(endpoint, OLLAMA_HOST);
            const bodyStr = JSON.stringify(payload);

            const req = http.request(urlObj, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(bodyStr)
                },
                timeout: timeoutMs
            }, (res) => {
                let rawData = '';
                res.setEncoding('utf8');
                res.on('data', chunk => { rawData += chunk; });
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            const parsed = JSON.parse(rawData);
                            if (parsed && typeof parsed.response === 'string') parsed.response = stripThinkTags(parsed.response);
                            if (parsed && parsed.message && typeof parsed.message.content === 'string') {
                                parsed.message.content = stripThinkTags(parsed.message.content);
                            }
                            resolve(parsed);
                        } catch (e) {
                            reject(new Error('응답 JSON 파싱 실패'));
                        }
                    } else {
                        reject(new Error(`Ollama 오류 상태 코드: ${res.statusCode}`));
                    }
                });
            });

            req.on('timeout', () => {
                req.destroy();
                reject(new Error('Ollama 요청 시간 초과'));
            });

            req.on('error', err => reject(err));
            req.write(bodyStr);
            req.end();
        } catch (err) {
            reject(err);
        }
    });
}

/**
 * 🛡️ [보안 강화] 프롬프트 템플릿 탈취 및 제어 문자 인젝션 방어 유틸리티
 */
function sanitizeInputText(text, maxLength = 1000) {
    if (!text || typeof text !== 'string') return '';
    // 모델 템플릿 제어 토큰 (<|system|>, <|user|>, <|assistant|>, <|end_of_turn|> 등) 제거
    const cleaned = text.replace(/<\|[a-zA-Z0-9_\-:]+\|>/g, '');
    return cleaned.slice(0, maxLength).trim();
}

/**
 * 1. 로컬 AI 엔진 헬스체크
 */
async function checkAiHealth() {
    return new Promise((resolve) => {
        try {
            const urlObj = new URL('/api/tags', OLLAMA_HOST);
            const req = http.get(urlObj, { timeout: 1500 }, (res) => {
                let data = '';
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(data);
                        const modelBase = getChatModel().split(':')[0];
                        const hasModel = Array.isArray(parsed.models) && parsed.models.some(m => m.name === getChatModel() || m.name === `${getChatModel()}:latest` || (getChatModel().indexOf(':') === -1 && m.name.split(':')[0] === modelBase));
                        resolve({
                            online: true,
                            modelReady: hasModel,
                            modelName: getChatModel()
                        });
                    } catch (e) {
                        resolve({ online: false, error: 'JSON 응답 오류' });
                    }
                });
            });
            req.on('timeout', () => { req.destroy(); resolve({ online: false, error: '타임아웃' }); });
            req.on('error', () => resolve({ online: false, error: '연결 실패' }));
        } catch (e) {
            resolve({ online: false, error: e.message });
        }
    });
}

/**
 * D-Day 항목에서 오늘 기준 남은 일수 계산 (당일: 0, 내일: 1, ...)
 */
function parseDDayDiff(ddayItem) {
    if (!ddayItem) return null;
    if (ddayItem.targetDate || ddayItem.target_date) {
        const dateStr = (ddayItem.targetDate || ddayItem.target_date).slice(0, 10);
        const target = new Date(dateStr + 'T00:00:00+09:00');
        const now = new Date();
        const todayStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
        const today = new Date(todayStr + 'T00:00:00+09:00');
        if (!isNaN(target.getTime()) && !isNaN(today.getTime())) {
            return Math.round((target - today) / (1000 * 60 * 60 * 24));
        }
    }
    const dStr = String(ddayItem.dday || '').trim();
    if (dStr === 'D-Day' || dStr === 'D-0') return 0;
    const m = /^D-(\d+)$/.exec(dStr);
    if (m) return parseInt(m[1], 10);
    return null;
}

/**
 * 브리핑 말투 후처리: 마크다운 제거 + '님아/님님' 호칭 정리 + 질문형(?) 문장 제거 + 최대 2문장 정제
 */
function polishBriefingTone(text) {
    let t = String(text || '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/[`#]/g, '')
        .replace(/\r?\n+/g, ' ')
        .replace(/님\s*님/g, '님')
        .replace(/님아(?=[\s,.!~]|$)/g, '님')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const sentences = t.split(/(?<=[.!?？。])\s+/);
    const kept = sentences.map(s => s.trim()).filter(s => s && !/[?？]$/.test(s)).slice(0, 2);
    t = kept.join(' ').trim();
    return t.length >= 10 ? t : null;
}

/**
 * 2. 로컬 AI 기반 오늘 맞춤형 데일리 건강/일정 조언 문장 생성
 * - [원칙] /api/chat 표준 메시지 배열을 사용하여 Gemma/EXAONE 등 모든 모델 템플릿 호환
 * - [원칙] 날씨·미세먼지·시간대·복약 상태의 인과관계 모순을 차단하고 자연스러운 1~2문장 생성
 */
async function generateAiDailyBriefing({ blood, medication, weather, todayEvents = [], asset = null, wiki = null, album = null, briefingHighlights = [], userName = '가족' }, forceRefresh = false) {
    const now = Date.now();
    const kstHour = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' })).getHours();
    const timeSlot = getTimeSlot(kstHour);
    const safeHighlights = Array.isArray(briefingHighlights) ? briefingHighlights.slice(0, 4) : [];

    const userSlotKey = `${userName}::${timeSlot.key}`;
    const cacheKey = [
        userName,
        timeSlot.key,
        weather ? `${weather.city || ''}|${weather.condition || ''}|${weather.temp || ''}` : 'noweather',
        medication ? (medication.is_today_taken ? 'med1' : 'med0') : 'nomed',
        blood ? (blood.is_today_measured ? 'bp1' : 'bp0') : 'nobp',
        Array.isArray(todayEvents) ? todayEvents.length : 0,
        safeHighlights.map((h) => `${h.key}:${h.text}`).join('|')
    ].join('::');

    const exactCached = briefingCacheMap.get(cacheKey);
    if (!forceRefresh && exactCached && (now - exactCached.time < CACHE_TTL_MS)) {
        return exactCached.data;
    }
    const staleCached = !forceRefresh ? userLatestBriefingMap.get(userSlotKey) : null;
    const hasValidStale = Boolean(staleCached && (now - staleCached.time < STALE_TTL_MS));
    if (!forceRefresh && inFlightBriefingMap.has(cacheKey)) {
        if (hasValidStale) return staleCached.data;
        return inFlightBriefingMap.get(cacheKey);
    }

    // 1) 오늘 건강 상태 (복약 & 혈압)
    const bloodText = blood 
        ? `${blood.systolic}/${blood.diastolic} mmHg (${blood.grade ? blood.grade.name : '정상'}), ${blood.is_today_measured ? '오늘 측정 완료' : '오늘 아직 미측정'}` 
        : '';
    const medText = medication
        ? (medication.is_today_taken ? '오늘 혈압약 복용 완료' : '오늘 혈압약 아직 복용 전(챙겨 드셔야 함)')
        : '';

    // 2) 오늘 날씨 & 대기질 (모순 없는 사실 위주 요약)
    let weatherText = '';
    if (weather) {
        const feelKo = describeFeelKo(weather.feels_like || weather.temp);
        const todayFc = (Array.isArray(weather.forecast) && weather.forecast[0]) ? weather.forecast[0] : null;
        const minT = weather.min_temp || (todayFc ? todayFc.min : '');
        const maxT = weather.max_temp || (todayFc ? todayFc.max : '');
        const cond = weather.condition || '맑음';
        const isKma = (weather.data_source === 'kma' || weather.source_label === '기상청 공식');
        const prefix = isKma ? '[기상청 공식] ' : '';
        const tempRange = (minT && maxT) ? `, 최저 ${minT}/최고 ${maxT}` : '';
        const hasRainCond = /(비|눈|소나기|이슬비)/.test(cond);
        const guideHasRain = weather.guide && /(비\/눈|우산)/.test(weather.guide);
        const rainPop = todayFc && todayFc.rain && todayFc.rain !== '-' ? parseInt(todayFc.rain, 10) : 0;
        const rainStatus = (hasRainCond || (!Number.isNaN(rainPop) && rainPop >= 60) || (guideHasRain && hasRainCond))
            ? `, 비/눈 소식 있음${!Number.isNaN(rainPop) && rainPop > 0 ? `(강수확률 ${rainPop}%)` : ''}`
            : ', 비 소식 없음';
        const pm10Status = (weather.air_quality && weather.air_quality.pm10 && weather.air_quality.pm10 !== '-')
            ? (weather.air_quality.pm10_status || '보통') : '';
        const airText = pm10Status ? `, 미세먼지 ${pm10Status}` : '';
        weatherText = `${prefix}${weather.city || '계룡'} 현재 ${weather.temp || ''}, ${cond}${feelKo ? `, 체감 ${feelKo}` : ''}${tempRange}${rainStatus}${airText}`;
    }

    // 3) 오늘 당일 캘린더 일정 (오늘 일정이 있는 경우만)
    let eventText = '';
    if (Array.isArray(todayEvents) && todayEvents.length > 0) {
        eventText = todayEvents.map(e => `${e.event_time ? e.event_time.slice(0, 5) + ' ' : ''}${e.title}`).join(', ');
    }

    // 4) D-Day 엄격 필터링: 오직 오늘 당일(D-Day) 또는 3일 이내 초임박 일정만 허용 (먼 D-Day 완전 배제)
    let nearDdayText = '';
    if (wiki && Array.isArray(wiki.ddays)) {
        const urgentDdays = [];
        for (const item of wiki.ddays) {
            const diff = parseDDayDiff(item);
            if (diff === null) continue;
            if (diff === 0) urgentDdays.push(`오늘이 [${item.title}] D-Day 당일입니다`);
            else if (diff === 1) urgentDdays.push(`내일이 [${item.title}] (D-1)입니다`);
            else if (diff >= 2 && diff <= 3) urgentDdays.push(`[${item.title}] 일정이 D-${diff}일 남았습니다`);
        }
        if (urgentDdays.length > 0) nearDdayText = urgentDdays.slice(0, 2).join(', ');
    }

    // 상황 데이터 조합
    const situationLines = [
        `- 사용자: ${userName}님`,
        `- 현재 시각대: ${timeSlot.label} (${kstHour}시경)`
    ];
    if (weatherText) situationLines.push(`- 오늘 날씨: ${weatherText}`);
    if (medText) situationLines.push(`- 오늘 복약: ${medText}`);
    if (bloodText) situationLines.push(`- 오늘 혈압: ${bloodText}`);
    if (eventText) situationLines.push(`- 오늘 일정: ${eventText}`);
    if (nearDdayText) situationLines.push(`- 임박 디데이: ${nearDdayText}`);
    if (safeHighlights.length > 0) {
        situationLines.push(`- 생활 한 줄 요약: ${safeHighlights.map((h) => `[${h.label}] ${h.text}`).join(' / ')}`);
    }

    const situationText = situationLines.join('\n');

    const systemPrompt = `당신은 가족 구성원의 하루를 다정하고 논리적으로 챙겨주는 스마트 홈 비서입니다.
주어진 [오늘 상황]만을 근거로 가장 중요한 1~2가지를 자연스럽게 연결해 1~2문장의 조언을 작성하세요.

[작성 규칙]
1. 반드시 "${userName}님,"으로 시작하고, 모든 문장은 부드러운 존댓말 평서문('~세요', '~해요')으로 끝내세요. (질문형 '?' 금지)
2. 마크다운(**강조**, # 제목, - 목록)이나 줄바꿈 없이 자연스러운 문장으로만 이어 쓰세요.
3. 문장 간 인과관계와 논리가 절대 모순되지 않게 작성하세요.
   - 미세먼지가 '좋음' 또는 '보통'이고 비·눈 소식이 없으면, "미세먼지 때문에 실내에 계세요" 같은 모순된 말을 절대 쓰지 마세요.
   - '실내 휴식'과 '외출 추천'을 같은 브리핑 안에 동시에 쓰지 마세요. 현재 날씨와 시각대에 맞는 한 가지 방향만 일관되게 권하세요.
   - 비·눈 소식이 있거나 미세먼지가 '나쁨' 이상일 때만 우산, 마스크 또는 실내 활동을 권하세요.
4. 현재 시각대(${timeSlot.label}, ${kstHour}시경)에 어울리는 조언을 하세요.
   - 아침/낮에는 외출 준비·겉옷·일정·산책을, 저녁/밤에는 편안한 휴식·마무리·혈압/복약 확인을 자연스럽게 권하세요.

[작성 예시]
상황:
- 현재 시각대: 상쾌한 아침 (8시경)
- 오늘 날씨: [기상청 공식] 계룡 현재 8°C, 이슬비, 체감 쌀쌀함, 최저 4°C/최고 12°C, 비/눈 소식 있음(강수확률 80%), 미세먼지 좋음
- 오늘 복약: 오늘 혈압약 복용 완료
조언:
${userName}님, 오늘 비 소식이 있고 날씨가 쌀쌀하니 외출하실 때 우산과 따뜻한 외투를 꼭 챙기세요.

상황:
- 현재 시각대: 편안한 저녁 (18시경)
- 오늘 날씨: [기상청 공식] 계룡 현재 15°C, 흐림, 체감 선선함, 최저 10°C/최고 14°C, 비 소식 없음, 미세먼지 좋음
- 오늘 복약: 오늘 혈압약 복용 완료
- 오늘 혈압: 120/80 mmHg (정상), 오늘 아직 미측정
조언:
${userName}님, 오늘 하루도 수고 많으셨으니 저녁에는 편안히 쉬시면서 잊지 말고 혈압 측정도 한 번 기록해 두세요.`;

    const userPrompt = `[오늘 상황]\n${situationText}\n\n[조언]:`;
    const briefingModel = getBalancedModel() || getChatModel();

    const runInference = (async () => {
        try {
            const briefingBody = {
                model: briefingModel,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ],
                stream: false,
                keep_alive: '24h',
                options: {
                    temperature: 0.4,
                    top_p: 0.9,
                    num_ctx: 8192,
                    num_predict: 512
                }
            };
            if (/gemma4|qwen3/i.test(String(briefingModel || ''))) {
                briefingBody.think = false;
            }
            const result = await sendOllamaRequest('/api/chat', briefingBody, 90000);

            const rawContent = (result && result.message && result.message.content) || (result && result.response) || '';
            if (rawContent) {
                let cleanText = koreanizeWeatherWords(rawContent.trim());
                // 토큰 상한 도달로 문장 중간에서 끊긴 경우: 마지막 완결 문장까지만 사용 (없으면 기본 브리핑 폴백)
                if (result.done_reason === 'length') {
                    const lastEnd = Math.max(cleanText.lastIndexOf('.'), cleanText.lastIndexOf('!'), cleanText.lastIndexOf('?'), cleanText.lastIndexOf('요'));
                    if (lastEnd < 10) return null;
                    cleanText = cleanText.slice(0, lastEnd + 1).trim();
                }
                // 말투 정리: 마크다운 제거 + '님아' 호칭 교정 + 질문형 문장 제거
                cleanText = polishBriefingTone(cleanText);
                if (!cleanText) return null;
                const entry = {
                    success: true,
                    message: cleanText,
                    generatedAt: new Date().toISOString(),
                    model: briefingModel
                };
                const savedAt = Date.now();
                if (briefingCacheMap.size >= 20) {
                    briefingCacheMap.delete(briefingCacheMap.keys().next().value);
                }
                briefingCacheMap.set(cacheKey, { data: entry, time: savedAt });
                userLatestBriefingMap.set(userSlotKey, { data: entry, time: savedAt });
                return entry;
            }
        } catch (err) {
            console.warn('[AiAssistant] 로컬 AI 브리핑 생성 실패 (폴백 사용):', err.message);
        }

        return null;
    })();

    inFlightBriefingMap.set(cacheKey, runInference);
    runInference.finally(() => {
        if (inFlightBriefingMap.get(cacheKey) === runInference) {
            inFlightBriefingMap.delete(cacheKey);
        }
    });

    if (hasValidStale) {
        runInference.catch(() => {});
        return staleCached.data;
    }
    return runInference;
}

/**
 * 3. 우리 집 AI 챗봇 실시간 대화 (전체 서브 서비스 통합 분석가)
 */
async function askAiAssistant({ prompt, history = [], summaryContext = null, userName = '가족', user = null }) {
    const cleanPrompt = sanitizeInputText(prompt, 1000);
    if (!cleanPrompt) throw new Error('유효한 질문 내용을 입력해 주세요.');

    const injectionCheck = detectPromptInjection(cleanPrompt);
    if (injectionCheck.blocked) {
        return {
            success: true,
            answer: injectionCheck.message,
            action: 'policy_blocked',
            model: 'policy-guard',
            modelMode: 'policy'
        };
    }

    // ⚡ [액션 에이전트] 자연어 액션 의도 감지 (일정/혈압/메모/나들이/위키/약 체크)
    const actionResult = await handleActionIntent({ prompt: cleanPrompt, history, user, userName });
    if (actionResult && actionResult.handled) {
        return {
            success: actionResult.success !== false,
            answer: actionResult.message,
            action: actionResult.meta,
            actionType: actionResult.actionType,
            undoToken: actionResult.undoToken || null,
            requiresConfirmation: Boolean(actionResult.requiresConfirmation),
            pendingAction: actionResult.pendingAction || null,
            model: actionResult.blockedByPolicy ? 'policy-guard' : 'action-agent'
        };
    }

    // 📚 [위키] 대화/메모 ➔ 원터치 위키 문서화 (조회/요약 질의는 배제하고 명시적 신규 작성/저장만 처리)
    const hasPastParticiple = /(저장된|등록된|작성된|기록된|올려진|남겨진|적혀\s*있는|적힌)/.test(cleanPrompt);
    const hasQueryOrRead = /(찾아|검색|조회|알려\s*(줘|주세요|줄래|주라|달라)|보여\s*(줘|주세요|줄래|달라)|뭐\s*있|무엇이|어떤|요약|정리\s*(해|해줘|해\s*주세요|부탁|해달라|해\s*달라)|안\s*될까|왜\s*안|확인|추천)/i.test(cleanPrompt);
    const isPureWriteCommand = /(위키|wiki).*?(저장|등록|작성|기록|추가|올려|남겨|발행)\s*(해줘|해라|해주세요|부탁|바람|하기)$/i.test(cleanPrompt)
        && !hasPastParticiple && !/(찾아|검색|조회|요약|정리|안\s*될까|왜\s*안|추천|알려)/.test(cleanPrompt);
    const WIKI_INTENT_REGEX = /(위키|wiki)\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i;
    const isReferentialWrite = /(이거|이\s*내용|방금\s*내용|위\s*내용|앞의\s*내용).*위키\s*(에|로|에다가)?\s*(저장|등록|작성|기록|추가|올려|남겨|발행)/i.test(cleanPrompt);

    const isWikiIntent = !hasPastParticiple && (!hasQueryOrRead 
        ? (WIKI_INTENT_REGEX.test(cleanPrompt) || isReferentialWrite) 
        : isPureWriteCommand);

    if (isWikiIntent) {
        try {
            let targetContent = '';
            let targetTitle = '';

            // 1) 사용자가 직접 프롬프트에 내용을 적은 경우 (의도어 제거 후 15자 이상이면 직접 내용으로 채택)
            const strippedIntent = cleanPrompt.replace(WIKI_INTENT_REGEX, '').trim();
            if (strippedIntent.length >= 15) {
                targetContent = strippedIntent;
                targetTitle = strippedIntent.split(/[\n,.]/)[0].slice(0, 30).trim();
            } else if (Array.isArray(history) && history.length > 0) {
                // 2) 직전 대화(AI 답변 등)를 위키로 저장하려는 경우
                const lastAssistantMsg = [...history].reverse().find(h => h && h.role === 'assistant' && h.content);
                const lastUserMsg = [...history].reverse().find(h => h && h.role === 'user' && h.content && !WIKI_INTENT_REGEX.test(h.content));
                if (lastAssistantMsg) {
                    targetContent = lastAssistantMsg.content;
                    if (lastUserMsg) {
                        targetTitle = lastUserMsg.content.slice(0, 30);
                    }
                }
            }

            if (!targetContent || targetContent.length < 5) {
                return {
                    success: true,
                    answer: '어떤 내용을 가족 위키에 저장할까요? 위키로 보관하고 싶은 레시피, 생활 팁, 가전 사용법 등을 말씀해 주시면 알기 쉽게 마크다운 문서로 정리하여 바로 등록해 드릴게요! 😊',
                    model: getChatModel()
                };
            }

            // 📚 [위키 2단계] 기존 연관 문서 탐색 및 지능형 병합 (Living Document)
            let candidateDoc = null;
            const searchKeyword = targetTitle || targetContent.slice(0, 80);
            try {
                const candidates = await searchWikiContent(searchKeyword, 1);
                if (Array.isArray(candidates) && candidates.length > 0 && candidates[0].slug) {
                    candidateDoc = await getWikiPageDetail(candidates[0].slug);
                }
            } catch (searchErr) {
                console.warn('[AiAssistant] 기존 위키 문서 탐색 실패 (신규 작성으로 진행):', searchErr.message);
            }

            // AI 기반 지능형 병합 또는 신규 초안 작성
            const processed = await smartMergeOrDraftWiki({
                newContent: targetContent,
                newTitle: targetTitle,
                candidateDoc,
                userName
            });

            if (processed.action === 'merge' && candidateDoc) {
                // 기존 문서 내용 갱신 (Living Wiki)
                const updateRes = await updateWikiPage({
                    slug: candidateDoc.slug,
                    content_md: processed.content_md,
                    title: processed.title,
                    category: processed.category,
                    change_summary: processed.merge_summary || 'AI 지능형 보강',
                    author: userName || '가족'
                });

                const verText = updateRes.version ? ` (v${updateRes.version})` : '';
                return {
                    success: true,
                    answer: `가족 위키 문서 **[${processed.category}] ${processed.title}${verText}**에 새로운 내용을 누적 보강했습니다! 🔄\n\n- **보강 요약**: ${processed.merge_summary || '최신 정보 업데이트'}\n- **문서 제목**: ${processed.title}\n\n👉 [**위키 문서 바로가기**](${updateRes.view_url || `/wiki/${candidateDoc.slug}`})`,
                    action: 'wiki_merged',
                    wiki: {
                        slug: candidateDoc.slug,
                        title: processed.title,
                        category: processed.category,
                        view_url: updateRes.view_url || `/wiki/${candidateDoc.slug}`
                    },
                    model: getChatModel()
                };
            }

            // 신규 문서 등록 (새로운 주제)
            const saveRes = await createWikiPage({
                category: processed.category || '생활',
                title: processed.title,
                content_md: processed.content_md,
                slug: processed.slug
            });

            return {
                success: true,
                answer: `가족 위키에 **[${saveRes.category || processed.category}] ${saveRes.title || processed.title}** 문서를 성공적으로 등록했습니다! 📚\n\n- **카테고리**: ${saveRes.category || processed.category}\n- **문서 제목**: ${saveRes.title || processed.title}\n\n👉 [**위키 문서 바로가기**](${saveRes.view_url || `/wiki/${saveRes.slug}`})`,
                action: 'wiki_published',
                wiki: {
                    id: saveRes.id,
                    title: saveRes.title || processed.title,
                    category: saveRes.category || processed.category,
                    slug: saveRes.slug || processed.slug,
                    view_url: saveRes.view_url || `/wiki/${saveRes.slug}`
                },
                model: getChatModel()
            };
        } catch (wikiErr) {
            console.error('[AiAssistant] 위키 문서 자동 처리 실패:', wikiErr);
            return {
                success: true,
                answer: `위키 문서 처리 중 오류가 발생했습니다 (${wikiErr.message}). 잠시 후 다시 시도해 주세요.`,
                model: getChatModel()
            };
        }
    }

    // 질문 의도 기반 최적화 프롬프트 및 타깃 RAG 빌드 (전달 전 PII 마스킹)
    const { text: safeChatPrompt } = scrubPromptPii(cleanPrompt, 1000);
    const { messages } = await buildAiChatPrompt({
        prompt: safeChatPrompt,
        history,
        summaryContext,
        userName,
        user
    });

    // 🔀 질문 내용에 따라 대화 모델(평상시) / 추론 모델(분석·계산 등) 자동 선택
    const picked = selectChatModel(safeChatPrompt);
    const isReasoning = Boolean(picked.mode === 'reasoning' || (picked.mode === 'gemma4b' && /gemma4/i.test(String(picked.model || ''))));

    const chatBody = {
        model: picked.model,
        messages,
        stream: false,
        keep_alive: picked.keepAlive,
        options: Object.assign({
            temperature: 0.5,
            top_p: 0.9,
            num_predict: isReasoning ? 2048 : 1536
        }, picked.numCtx ? { num_ctx: picked.numCtx } : {})
    };
    if (/gemma4|qwen3/i.test(String(picked.model || ''))) {
        chatBody.think = isReasoning;
    }
    let result;
    try {
        result = await sendOllamaRequest('/api/chat', chatBody, picked.timeoutMs);
    } finally {
        if (/e4b/i.test(String(picked.model || ''))) {
            void restoreResidentModel(picked.model, { delayMs: 90000 }).catch(() => {});
        }
    }

    const replyText = (result.message && result.message.content) || result.response;
    const rawAnswer = replyText ? replyText.trim() : '답변을 생성하지 못했습니다.';

    return {
        success: true,
        answer: koreanizeWeatherWords(rawAnswer),
        model: picked.model,
        modelMode: picked.mode
    };
}

const knowledgeService = require('./aiKnowledge.service');

module.exports = {
    checkAiHealth,
    generateAiDailyBriefing,
    askAiAssistant,
    ...knowledgeService
};
