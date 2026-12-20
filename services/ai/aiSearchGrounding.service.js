/**
 * 🌐 JG 포털 AI 비서 - 포털 통합검색 & 웹문서 참고 그라운딩 (aiSearchGrounding.service.js)
 * - [핵심 역할] 질문 의도 자동 감지 -> 포털 통합검색(RBAC) + 외부 웹문서(공개 질의 한정) 병렬 수집
 * - [보안 원칙] 개인·민감·관리자 질의는 외부 웹검색 절대 차단 / 외부 LLM(Gemini) 미사용
 * - [규칙 2] 100% 한국어 인터페이스 | [규칙 3] 500줄 이하 모듈화
 */

const { searchAllInternal } = require('../search/internalSearch.service');
const { searchExternal } = require('../search/externalSearch.service');
const { extractUrlsFromText, readUrlForAi } = require('../search/webBotLiveReader.service');
const { retrieveUnifiedKnowledge } = require('../knowledge/unifiedKnowledgeRetriever.service');

const SMALLTALK_RE = /^(안녕|하이|헬로|반가워|고마워|감사|수고|잘\s*자|굿모닝|굿나잇|응|네|아니|오케이|ok|ㅋㅋ+|ㅎㅎ+)[!?.~\s]*$/i;
const PURE_GEN_RE = /(파이썬|자바스크립트|typescript|html|css|sql|코드\s*(짜|작성|수정|리팩토링)|번역해|영어로\s*바꿔|문장\s*다듬|시\s*써|소설\s*써)/i;
const PRIVATE_QUERY_RE = /(혈압|수축기|이완기|맥박|복약|약\s*먹|투약|처방|병원\s*진료|해열제|체온|자산|계좌|잔액|수익률|배당|보유\s*종목|포트폴리오|내\s*메모|메모장|개인\s*일정|가족\s*일정|제사|비밀번호|패스워드|pin|주민번호|계좌번호|카드번호|앨범|사진첩|어린이집|키즈노트|학습\s*미션|저장\s*클립|북마크|주\s*서버|보조\s*서버|ai\s*서버|홈\s*서버|노트\s*9|hp\s*15|hp\s*17|ollama|올라마|pm2|서버\s*(가동|상태|현황|점검|설정|cpu|메모리|자원|디스크|업타임)|시스템\s*(관제|상태|설정))/i;
const LOCAL_INTENT_RE = /(지역|맛집|카페|식당|병원|약국|주차|명소|관광|근처|주변|동네|주소|전화번호|영업시간|가볼|어디\s*가)/i;
const LOOKUP_INTENT_RE = /(\?|알려|검색|찾아|조회|확인|뭐야|무엇|뭔가|어디|언제|누구|왜|어떻게|방법|가격|요금|시간|위치|맛집|추천|비교|차이|최근|오늘|요즘|뉴스|이슈|소식|후기|정보|뜻|정의|원인|해결|가이드|매뉴얼|위키|지역|카페|식당|병원|약국|주소|근처|주변)/i;

function stripHtmlTags(str) {
    return String(str || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function isSafeSourceUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    return trimmed.startsWith('https://') || trimmed.startsWith('http://') || (trimmed.startsWith('/') && !trimmed.startsWith('//'));
}

function extractSearchQuery(prompt) {
    const cleaned = String(prompt || '')
        .replace(/[?!.~]+/g, ' ')
        .replace(/(에\s*대해|에\s*관해|에\s*대한|관련해서|관련된)\s*/g, ' ')
        .replace(/(알려\s*줘|알려주세요|검색해\s*줘|검색해\s*주세요|찾아\s*줘|찾아주세요|정리해\s*줘|요약해\s*줘|설명해\s*줘|뭐야|무엇인가요|어때요|어때|있나요|있어)\s*$/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    return (cleaned || String(prompt || '').trim()).slice(0, 60);
}

function shouldRunSearchGrounding(prompt, neededTools = []) {
    const text = String(prompt || '').trim();
    if (text.length < 3 || SMALLTALK_RE.test(text)) {
        return { runInternal: false, runWeb: false, query: '' };
    }
    const isPrivate = PRIVATE_QUERY_RE.test(text);
    const hasLookupIntent = LOOKUP_INTENT_RE.test(text);
    const isPureGen = PURE_GEN_RE.test(text) && !hasLookupIntent;
    if (isPureGen) {
        return { runInternal: false, runWeb: false, query: '' };
    }

    const onlyInternalTools = neededTools.length > 0 && neededTools.every((t) =>
        ['get_blood_records', 'get_medication_hospital', 'get_child_fever', 'get_child_growth', 'get_asset_summary', 'get_system_status', 'get_kindergarten_status', 'get_kids_study', 'get_saved_clips', 'get_weather', 'get_personal_calendar', 'get_family_calendar', 'get_personal_memos'].includes(t)
    );
    const runInternal = hasLookupIntent || text.length >= 6;
    const runWeb = !isPrivate && !onlyInternalTools && hasLookupIntent;

    return {
        runInternal,
        runWeb,
        query: extractSearchQuery(text)
    };
}

function collectInternalItems(internalRes) {
    const r = internalRes?.results || {};
    const items = [];
    const pushList = (arr, label, defaultUrl) => {
        if (!Array.isArray(arr)) return;
        for (const it of arr.slice(0, 2)) {
            const title = stripHtmlTags(it.title || it.name || it.summary || it.content || '').slice(0, 60);
            const snippet = stripHtmlTags(it.snippet || it.summary || it.content || it.description || '').slice(0, 120);
            const url = isSafeSourceUrl(it.url) ? it.url : defaultUrl;
            if (title) items.push({ kind: 'portal', source: label, title, snippet, url });
        }
    };
    pushList(r.wiki, '가족 위키', '/wiki/');
    pushList(r.botDocs, '수집 문서', '/search');
    pushList(r.savedClips, '저장 클립', '/search');
    pushList(r.news, '포털 뉴스', '/news/');
    pushList(r.memos, '내 메모', '/');
    pushList(r.calendar, '일정', '/');
    return items.slice(0, 4);
}

function collectExternalItems(extRes, preferLocal = false) {
    if (!extRes) return [];
    const items = [];
    const pushWeb = (arr, label, maxCount = 2) => {
        if (!Array.isArray(arr)) return;
        for (const it of arr.slice(0, maxCount)) {
            const title = stripHtmlTags(it.title || '').slice(0, 65);
            const snippet = stripHtmlTags(it.description || it.snippet || '').slice(0, 130);
            const url = it.link || it.url || '';
            if (title && isSafeSourceUrl(url)) {
                items.push({ kind: 'web', source: label, title, snippet, url });
            }
        }
    };
    const pushLocal = (arr, maxCount = 3) => {
        if (!Array.isArray(arr)) return;
        for (const it of arr.slice(0, maxCount)) {
            const title = stripHtmlTags(it.title || '').slice(0, 65);
            if (!title) continue;
            const metaParts = [
                stripHtmlTags(it.source || ''),
                stripHtmlTags(it.address || it.description || ''),
                it.telephone ? `전화 ${stripHtmlTags(it.telephone)}` : ''
            ].filter(Boolean);
            const snippet = metaParts.join(' · ').slice(0, 140);
            const fallbackUrl = `/search?q=${encodeURIComponent(title)}`;
            const url = isSafeSourceUrl(it.link) ? it.link : fallbackUrl;
            items.push({ kind: 'web', source: '지역정보', title, snippet, url });
        }
    };

    if (preferLocal) {
        pushLocal(extRes.naver?.local, 3);
    }
    if (extRes.wikipedia?.extract) {
        items.push({
            kind: 'web',
            source: '위키백과',
            title: stripHtmlTags(extRes.wikipedia.title || '위키백과').slice(0, 65),
            snippet: stripHtmlTags(extRes.wikipedia.extract).slice(0, 140),
            url: isSafeSourceUrl(extRes.wikipedia.url) ? extRes.wikipedia.url : 'https://ko.wikipedia.org'
        });
    }
    if (!preferLocal) {
        pushLocal(extRes.naver?.local, 2);
    }
    pushWeb(extRes.naver?.encyc, '백과사전');
    pushWeb(extRes.naver?.web, '웹문서');
    pushWeb(extRes.naver?.news, '웹뉴스');
    pushWeb(extRes.naver?.blog, '블로그');
    pushWeb(extRes.google?.items, '구글검색');
    return items.slice(0, 5);
}

function withTimeout(promise, ms) {
    return Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve(null), ms))
    ]);
}

async function gatherSearchGrounding({ prompt, user, neededTools = [] }) {
    const promptUrls = extractUrlsFromText(prompt, 2);
    const plan = shouldRunSearchGrounding(prompt, neededTools);
    if (!plan.runInternal && !plan.runWeb && promptUrls.length === 0) {
        return { contextText: '', sources: [] };
    }

    const preferLocal = LOCAL_INTENT_RE.test(String(prompt || ''));
    const [unifiedRes, internalRes, externalRes, urlDocs] = await Promise.all([
        plan.runInternal
            ? withTimeout(
                retrieveUnifiedKnowledge({ user, query: prompt, maxPerSource: 3, maxTotal: 6, maxChars: 1500 }).catch(() => null),
                2400
            )
            : Promise.resolve(null),
        plan.runInternal ? withTimeout(searchAllInternal(plan.query, user).catch(() => null), 2500) : Promise.resolve(null),
        plan.runWeb ? withTimeout(searchExternal(plan.query, 'all').catch(() => null), 3500) : Promise.resolve(null),
        promptUrls.length > 0
            ? Promise.all(
                promptUrls.map((u) =>
                    withTimeout(
                        readUrlForAi(u, prompt, {
                            mode: 'ai_url',
                            maxChars: promptUrls.length > 1 ? 1300 : 2400,
                            timeoutMs: 2800
                        }).catch(() => null),
                        3400
                    )
                )
            )
            : Promise.resolve([])
    ]);

    const urlBlocks = [];
    const urlSources = [];
    for (const doc of (urlDocs || [])) {
        if (!doc) continue;
        if (doc.blocked) {
            urlBlocks.push(`[URL 접근 차단] ${doc.url}: 사내/사설 주소 등 보안 정책으로 열람이 제한되었습니다.`);
            continue;
        }
        if (doc.ok && doc.content) {
            const label = doc.fallback ? '웹페이지 요약 폴백' : '웹페이지 본문';
            const notice = doc.fallback && doc.fallbackNotice ? ` (${doc.fallbackNotice})` : '';
            urlBlocks.push(`[${label}: ${doc.title || doc.url}]${notice}\n${doc.content}`);
            urlSources.push({
                kind: 'web',
                source: doc.fallback ? '요약 폴백' : '웹페이지',
                title: stripHtmlTags(doc.title || doc.url).slice(0, 65),
                url: isSafeSourceUrl(doc.finalUrl || doc.url) ? (doc.finalUrl || doc.url) : doc.url
            });
        } else if (doc.url) {
            urlBlocks.push(`[URL 열람 실패] ${doc.url}: ${doc.fallbackNotice || '페이지 본문을 가져올 수 없습니다.'}`);
        }
    }

    const unifiedItems = Array.isArray(unifiedRes?.items) ? unifiedRes.items : [];
    const portalItems = collectInternalItems(internalRes);
    const webItems = collectExternalItems(externalRes, preferLocal);

    const seenKeys = new Set(urlSources.map((s) => s.url));
    const merged = [];
    for (const item of [...unifiedItems, ...portalItems, ...webItems]) {
        const key = `${item.title || ''}|${item.url || ''}`;
        const urlKey = item.url && !item.url.startsWith('/') ? item.url : '';
        if (seenKeys.has(key) || (urlKey && seenKeys.has(urlKey))) continue;
        seenKeys.add(key);
        if (urlKey) seenKeys.add(urlKey);
        merged.push(item);
        if (merged.length + urlSources.length >= 6) break;
    }

    if (merged.length === 0 && urlBlocks.length === 0) {
        return { contextText: '', sources: [] };
    }

    const lines = merged.map((it, idx) => {
        const desc = it.snippet && it.snippet !== it.title ? `: ${it.snippet}` : '';
        const urlNote = it.url ? ` (출처 링크: ${it.url})` : '';
        return `${idx + 1}. [${it.source}] ${it.title}${desc}${urlNote}`;
    });
    const combinedText = [...urlBlocks, ...lines].join('\n\n');
    const maxBudget = urlBlocks.length > 0 ? 3000 : 1500;
    const contextText = combinedText.slice(0, maxBudget);
    const sources = [
        ...urlSources,
        ...merged.map(({ kind, source, title, url }) => ({ kind, source, title, url }))
    ];
    return { contextText, sources };
}

function buildOfflineChatFallback({ toolResults = [], grounding = null }) {
    const parts = [];
    if (Array.isArray(toolResults) && toolResults.length > 0) {
        parts.push(toolResults.join('\n\n').replace(/^\[[^\]]+\]\s*/gm, '• ').slice(0, 1200));
    }
    if (grounding?.sources?.length > 0) {
        const refLines = grounding.sources.map((s, i) => `${i + 1}. [${s.source}] ${s.title}`);
        parts.push(`📚 **참고한 포털·웹 문서**\n${refLines.join('\n')}`);
    }
    if (parts.length > 0) {
        return `로컬 AI 응답이 잠시 지연되거나 오프라인 상태여서, 수집된 실시간 포털·웹 문서를 먼저 정리해 드릴게요 😊\n\n${parts.join('\n\n')}`;
    }
    return '현재 로컬 AI 엔진이 잠시 오프라인이거나 응답이 지연되고 있습니다. 잠시 후 다시 질문하시거나, `/일정`, `/메모`, `/혈압` 같은 빠른 명령을 이용해 보세요!';
}

module.exports = {
    shouldRunSearchGrounding,
    gatherSearchGrounding,
    buildOfflineChatFallback
};
