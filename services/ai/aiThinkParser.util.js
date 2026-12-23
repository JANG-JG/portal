/**
 * 🧠 JG 포털 AI 비서 - 생각 과정(<think>) 스트림 분리 & 한국어 서식 정제 유틸 (aiThinkParser.util.js)
 * - <think>, <thought>, [think], <reasoning> 태그 실시간 분리 및 EXAONE 4.0 템플릿 선주입 대응
 * - 본문 시작부에 누출된 메타 독백(CoT) 감지·흡수 가드
 * - 영단어 및 마크다운 괄호 중복 서식 정제
 */

const ALL_OPEN_TAGS = ['<think>', '<thought>', '[think]', '[thought]', '<reasoning>', '[reasoning]'];
const ALL_CLOSE_TAGS = ['</think>', '</thought>', '[/think]', '[/thought]', '</reasoning>', '[/reasoning]'];
const OPEN_TAG_REGEX = /<think>|<thought>|\[think\]|\[thought\]|<reasoning>|\[reasoning\]/i;
const CLOSE_TAG_REGEX = /<\/think>|<\/thought>|\[\/think\]|\[\/thought\]|<\/reasoning>|\[\/reasoning\]/i;

/**
 * 🏷️ 영단어 및 마크다운 서식 정제 엔진
 * - [규칙 2] 100% 일상 친화적 한국어 인터페이스 준수
 * - 일상 단어(midday, duration 등) 순수 한국어 치환
 * - 주요 금융/시사 고유명사 및 약어 '한글단어(영단어)' 표기 보장
 * - 마크다운 괄호 중복 깨짐([추가]]) 자동 복원
 */
function ensureKoreanEnglishPair(text) {
    if (!text || typeof text !== 'string') return text;
    let result = text;

    // 1. 마크다운 중복 괄호 서식 깨짐 복원 (예: [추가]] -> [추가], [[ -> [, ]] -> ])
    result = result
        .replace(/\[([^\]\n]+)\]\]/g, '[$1]')
        .replace(/\[\[([^\]\n]+)\]/g, '[$1]');

    // 2. 일상 친화적 한국어 변환 (불필요한 영어 노출 및 콩글리시 원천 차단)
    const dailyTerms = [
        { regex: /\bchilly\s*한\b|\bchilly한(?![가-힣])/gi, repl: '쌀쌀한' },
        { regex: /\bchilly(?![가-힣a-zA-Z])/gi, repl: '쌀쌀함' },
        { regex: /\bexcellent\s*한\b|\bexcellent한(?![가-힣])/gi, repl: '훌륭한' },
        { regex: /\bexcellent(?![가-힣a-zA-Z])/gi, repl: '훌륭함' },
        { regex: /\buseful\s*할\b|\buseful할(?![가-힣])/gi, repl: '유용할' },
        { regex: /\buseful\s*한\b|\buseful한(?![가-힣])/gi, repl: '유용한' },
        { regex: /\buseful(?![가-힣a-zA-Z])/gi, repl: '유용함' },
        { regex: /\bselection\s*으로\b|\bselection으로(?![가-힣])/gi, repl: '선발로' },
        { regex: /\bselection(?![가-힣a-zA-Z])/gi, repl: '선발' },
        { regex: /\bcoverage\s*되었습니다\b|\bcoverage되었습니다(?![가-힣])/gi, repl: '보도되었습니다' },
        { regex: /\bcoverage\s*됐습니다\b|\bcoverage됐습니다(?![가-힣])/gi, repl: '보도됐습니다' },
        { regex: /\bcoverage(?![가-힣a-zA-Z])/gi, repl: '보도' },
        { regex: /\b(?:p|posi)?tive\s*입장(?![가-힣])/gi, repl: '긍정적인 입장' },
        { regex: /\bnegative\s*입장(?![가-힣])/gi, repl: '부정적인 입장' },
        { regex: /\bmidday\b/gi, repl: '한낮' },
        { regex: /\bduration\b/gi, repl: '지속 시간' },
        { regex: /\bFederal\s+Reserve\b/gi, repl: '미 연방준비제도(Fed)' },
        { regex: /\bBase\s+Rate\b/gi, repl: '기준금리' },
        { regex: /\bExchange\s+Rate\b/gi, repl: '환율' },
        { regex: /\bStock\s+Market\b/gi, repl: '증시' },
        { regex: /\bbreaking\s*news\b/gi, repl: '속보' },
        { regex: /\bheadline\b/gi, repl: '주요 소식' },
        { regex: /\bheadlines\b/gi, repl: '주요 헤드라인' }
    ];
    for (const term of dailyTerms) {
        result = result.replace(term.regex, term.repl);
    }

    // 3. 주요 공식 약어 '한글단어(영단어)' 보장
    const officialPairs = [
        { regex: /(?<![가-힣\(\/])\bFX\b(?![가-힣\)])/g, repl: '외환(FX)' },
        { regex: /(?<![가-힣\(\/])\bKOSPI\b(?![가-힣\)])/g, repl: '코스피(KOSPI)' },
        { regex: /(?<![가-힣\(\/])\bKOSDAQ\b(?![가-힣\)])/g, repl: '코스닥(KOSDAQ)' },
        { regex: /(?<![가-힣\(\/])\bFED\b(?![가-힣\)])/gi, repl: '미 연준(Fed)' },
        { regex: /(?<![가-힣\(\/])\bGDP\b(?![가-힣\)])/g, repl: '국내총생산(GDP)' },
        { regex: /(?<![가-힣\(\/])\bCPI\b(?![가-힣\)])/g, repl: '소비자물가지수(CPI)' },
        { regex: /(?<![가-힣\(\/])\bFOMC\b(?![가-힣\)])/g, repl: '연방공개시장위원회(FOMC)' },
        { regex: /(?<![가-힣\(\/])\bBOK\b(?![가-힣\)])/g, repl: '한국은행(BOK)' }
    ];
    for (const p of officialPairs) {
        result = result.replace(p.regex, p.repl);
    }

    return result;
}

/**
 * 🕵️‍♂️ 본문 시작부에 튀어나오는 모델의 메타 독백(CoT 누출)을 감지하여 생각 과정으로 흡수
 * @param {string} text - 본문 후보 텍스트
 * @param {boolean} final - 스트림 완료 여부
 * @returns {{ absorbedThinking: string, cleanAnswer: string, isStillInMeta: boolean }}
 */
function extractLeadingMetaThinking(text, final = false) {
    if (!text || typeof text !== 'string') {
        return { absorbedThinking: '', cleanAnswer: '', isStillInMeta: false };
    }

    const trimmed = text.replace(/^\s+/, '');
    if (!trimmed) {
        return { absorbedThinking: '', cleanAnswer: '', isStillInMeta: false };
    }

    // 1) 본문 최상단에 남은 단독 영단어/CoT 종료 찌꺼기(예: "technical.\n", "Done!\n", "Okay.\n") 흡수
    const leakWordMatch = trimmed.match(/^([a-zA-Z]{2,20}\.|\bDone!|\bOkay\.?)(?:\s*\n+|$)/i);
    if (leakWordMatch) {
        const absorbed = leakWordMatch[1];
        const remainder = trimmed.slice(leakWordMatch[0].length).replace(/^\s+/, '');
        return { absorbedThinking: absorbed, cleanAnswer: remainder, isStillInMeta: false };
    }

    // 2) 영문 추론/독백 패턴 (연속된 영단어로 시작하는 문장, 예: "accurate and polite...", "Considering the...", "Based on...")
    const isEnglishMonologue = /^[a-zA-Z]{2,}(?:[\s,.'’"“”-]+[a-zA-Z0-9]{1,}){2,}/.test(trimmed);

    // 3) 분석 표 마크다운 패턴 (예: "| 사용자 요청 사항 | 최종 분석 |")
    const isMetaTable = /^\|?\s*(?:사용자\s*요청|최종\s*분석|요청\s*사항|분석\s*내용)[\s\S]*?\|/i.test(trimmed);

    // 4) 한국어 내부 메타 독백 시작 트리거 (답변 계획, 내부 검토 등 순수 혼잣말에 한정)
    // ⚠️ 주의: '질문하신', '요청하신', '이 정보를 바탕으로' 등 정중한 한국어 본문 시작 문구는 절대로 메타 독백으로 잡지 않음
    const metaStartRegex = /^(?:(?:Okay|Ok|오케이|자,)\s*[,.]?\s*)?(?:추론\s*(?:내용|과정|단계|목표)|전문\s*분석|사전\s*정리된\s*(?:메모|내용)|생각해\s*보면|답변\s*(?:계획|전략)|내부\s*(?:검토|분석)|사용자\s*질문\s*분석\s*:)/i;

    const isMeta = isEnglishMonologue || isMetaTable || metaStartRegex.test(trimmed);

    if (!isMeta) {
        return { absorbedThinking: '', cleanAnswer: text, isStillInMeta: false };
    }

    // 메타 독백 종료 및 실제 본문 시작 전환점 탐색
    const transitionRegex = /\n\s*(?:\n+|(?=[#\-*]|\d+\.\s|안녕하세요|네,\s|오늘의|실시간|현재|문의하신|요청하신|가족\s*포털|[가-힣]{2,10}(?:님|께)[,\s]))/i;
    const match = trimmed.search(transitionRegex);

    if (match !== -1) {
        const absorbed = trimmed.slice(0, match).trim();
        const remainder = trimmed.slice(match).replace(/^\s+/, '');
        return { absorbedThinking: absorbed, cleanAnswer: remainder, isStillInMeta: false };
    }

    if (final) {
        return { absorbedThinking: trimmed, cleanAnswer: '', isStillInMeta: false };
    }

    return { absorbedThinking: trimmed, cleanAnswer: '', isStillInMeta: true };
}

/**
 * EXAONE 4.0 및 추론 모델 사고 과정 태그 완전 제거
 */
function stripThinkTags(text) {
    if (!text || typeof text !== 'string') return text;
    return text
        .replace(/<(think|thought|reasoning)>[\s\S]*?<\/(think|thought|reasoning)>/gi, '')
        .replace(/\[(think|thought|reasoning)\][\s\S]*?\[\/(think|thought|reasoning)\]/gi, '')
        .replace(/^[\s\S]*?<\/(think|thought|reasoning)>/i, '')
        .replace(/^[\s\S]*?\[\/(think|thought|reasoning)\]/i, '')
        .replace(/<(think|thought|reasoning)>[\s\S]*$/i, '')
        .replace(/\[(think|thought|reasoning)\][\s\S]*$/i, '')
        .replace(/<\/?(think|thought|reasoning)>/gi, '')
        .replace(/\[\/?(think|thought|reasoning)\]/gi, '');
}

/**
 * 스트리밍 원문을 생각 과정(thinking)과 답변 본문(answer)으로 분리
 * - 1) <think>...</think>, <thought>...</thought>, [THINK]...[/THINK] 태그 분리
 * - 2) 여는 태그 없이 닫는 태그만 있는 템플릿 선주입 모델(EXAONE 4.0 등) 대응
 * - 3) 태그가 없는 경우: 추론 모드에서는 닫는 태그 전까지 생각 스트림으로 버퍼링, 일반 모드에서는 본문 즉시 스트리밍
 */
function splitThinkStreamInternal(raw, final = false, isReasoning = false, hasNativeThinking = false) {
    const text = raw || '';
    if (!text) return { thinking: '', answer: '', closed: false };

    // 0) 네이티브 thinking 필드로 이미 생각을 수신 중이거나 완료한 경우:
    // 혹시 text(content) 시작 부분에 남아있는 닫는 태그나 생각 잔여물이 있는지 검사
    if (hasNativeThinking) {
        const closeMatch = text.match(CLOSE_TAG_REGEX);
        if (closeMatch) {
            const closeIdx = closeMatch.index;
            const extraThinking = text.slice(0, closeIdx).trim();
            const rawAns = text.slice(closeIdx + closeMatch[0].length);
            const cleanAns = stripThinkTags(rawAns).replace(/^\s+/, '');
            return { thinking: extraThinking, answer: cleanAns, closed: true };
        }
        const clean = stripThinkTags(text).replace(/^\s+/, '');
        return { thinking: '', answer: clean, closed: true };
    }

    const openMatch = text.match(OPEN_TAG_REGEX);
    const closeMatch = text.match(CLOSE_TAG_REGEX);
    const hasOpen = !!openMatch;
    const hasClose = !!closeMatch;

    // 1) 여는 태그가 있는 경우
    if (hasOpen) {
        const openIdx = openMatch.index;
        const afterOpen = text.slice(openIdx + openMatch[0].length);
        const innerCloseMatch = afterOpen.match(CLOSE_TAG_REGEX);

        if (innerCloseMatch) {
            const closeIdx = innerCloseMatch.index;
            const thinking = afterOpen.slice(0, closeIdx).trim();
            const afterClose = afterOpen.slice(closeIdx + innerCloseMatch[0].length);
            const answer = (stripThinkTags(afterClose) || '').replace(/^\s+/, '');
            return { thinking, answer, closed: true };
        }

        if (final) {
            return { thinking: afterOpen.trim(), answer: '', closed: false };
        }

        let hold = 0;
        for (const cTag of ALL_CLOSE_TAGS) {
            for (let k = cTag.length - 1; k > 0; k--) {
                if (afterOpen.toLowerCase().endsWith(cTag.slice(0, k))) {
                    hold = Math.max(hold, k);
                }
            }
        }
        return {
            thinking: afterOpen.slice(0, afterOpen.length - hold).replace(/^\s+/, ''),
            answer: '',
            closed: false
        };
    }

    // 2) 여는 태그 없이 닫는 태그만 있는 경우 (EXAONE 4.0 템플릿 선주입 대응)
    if (hasClose) {
        const closeIdx = closeMatch.index;
        const thinking = text.slice(0, closeIdx).trim();
        const afterClose = text.slice(closeIdx + closeMatch[0].length);
        const answer = (stripThinkTags(afterClose) || '').replace(/^\s+/, '');
        return { thinking, answer, closed: true };
    }

    // 3) 태그가 아직 없는 상태
    // 3-A) 추론 모델 모드: 닫는 태그가 나오기 전까지는 생각 스트림으로 버퍼링
    if (isReasoning) {
        if (final) {
            return { thinking: (stripThinkTags(text) || '').trim(), answer: '', closed: false };
        }
        let holdTail = 0;
        for (const cTag of ALL_CLOSE_TAGS) {
            for (let k = cTag.length - 1; k > 0; k--) {
                if (text.toLowerCase().endsWith(cTag.slice(0, k))) {
                    holdTail = Math.max(holdTail, k);
                }
            }
        }
        return {
            thinking: text.slice(0, text.length - holdTail).replace(/^\s+/, ''),
            answer: '',
            closed: false
        };
    }

    // 3-B) 일반 대화 모델 모드 -> 여는 태그 접두사 확인 후 답변 본문(answer)으로 즉시 스트리밍
    if (final) {
        return { thinking: '', answer: (stripThinkTags(text) || '').trim(), closed: false };
    }

    let holdOpen = 0;
    for (const oTag of ALL_OPEN_TAGS) {
        for (let k = oTag.length - 1; k > 0; k--) {
            if (text.toLowerCase().endsWith(oTag.slice(0, k))) {
                holdOpen = Math.max(holdOpen, k);
            }
        }
    }
    const cleanAnswer = text.slice(0, text.length - holdOpen);
    return { thinking: '', answer: cleanAnswer.replace(/^\s+/, ''), closed: false };
}

/**
 * 🛡️ 생각 과정(thinking)과 본문(answer) 분리 + 본문 시작 메타 독백 흡수 가드
 */
function splitThinkStream(raw, final = false, isReasoning = false, hasNativeThinking = false) {
    const res = splitThinkStreamInternal(raw, final, isReasoning, hasNativeThinking);
    // 🛡️ 추론 모드(EXAONE 등) 또는 모델 자체 생각 태그가 있을 때만 메타 독백 흡수 가드 가동
    // 일반 대화 모드(Gemma 3 4B / 1B 등)에서는 모델 답변 본문이 절대 잘리거나 흡수되지 않고 100% 통과
    if (res.answer && (isReasoning || hasNativeThinking)) {
        const meta = extractLeadingMetaThinking(res.answer, final);
        if (meta.absorbedThinking) {
            res.thinking = (res.thinking ? res.thinking + '\n\n' : '') + meta.absorbedThinking;
            res.answer = meta.cleanAnswer;
            if (meta.isStillInMeta) {
                res.closed = false;
            }
        }
    }
    return res;
}

module.exports = {
    ALL_OPEN_TAGS,
    ALL_CLOSE_TAGS,
    OPEN_TAG_REGEX,
    CLOSE_TAG_REGEX,
    ensureKoreanEnglishPair,
    extractLeadingMetaThinking,
    stripThinkTags,
    splitThinkStream
};
