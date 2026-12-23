/**
 * ==============================================================================
 * Phase 3 조작형 교구 빌더 (시계·동전·한글 자모·파닉스 블록)
 * (fallbackPhase3Manipulative.data.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 유아 친화적 한국어 | [규칙 3] 500줄 이하 모듈화
 * ==============================================================================
 */

const { KOREAN_BANK, ENGLISH_BANK } = require('./fallbackBank.data');
const { clampLevel } = require('./studyDb.service');

const PHASE3_SCORED_TYPES = new Set(['clock', 'coins', 'hangul_tiles', 'phonics_blend', 'pattern', 'picture_sudoku', 'tangram_grid']);

const CHOSEONG = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const JUNGSEONG = ['ㅏ','ㅐ','ㅑ','ㅒ','ㅓ','ㅔ','ㅕ','ㅖ','ㅗ','ㅘ','ㅙ','ㅚ','ㅛ','ㅜ','ㅝ','ㅞ','ㅟ','ㅠ','ㅡ','ㅢ','ㅣ'];
const JONGSEONG = ['','ㄱ','ㄲ','ㄳ','ㄴ','ㄵ','ㄶ','ㄷ','ㄹ','ㄺ','ㄻ','ㄼ','ㄽ','ㄾ','ㄿ','ㅀ','ㅁ','ㅂ','ㅄ','ㅅ','ㅆ','ㅇ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const EXTRA_KO_JAMO = ['ㄱ','ㄴ','ㄷ','ㄹ','ㅁ','ㅂ','ㅅ','ㅇ','ㅈ','ㅏ','ㅓ','ㅗ','ㅜ','ㅣ'];

function shuffle(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function decomposeKoreanToTiles(word) {
    const tiles = [];
    for (const ch of String(word || '').replace(/\s+/g, '')) {
        const code = ch.charCodeAt(0);
        if (code >= 0xAC00 && code <= 0xD7A3) {
            const offset = code - 0xAC00;
            const c = Math.floor(offset / (21 * 28));
            const v = Math.floor((offset % (21 * 28)) / 28);
            const t = offset % 28;
            tiles.push(CHOSEONG[c], JUNGSEONG[v]);
            if (JONGSEONG[t]) tiles.push(JONGSEONG[t]);
        }
    }
    return tiles;
}

function buildClockBlock(level, theme) {
    const lv = clampLevel(level);
    const hour = randInt(1, 12);
    const minuteOptions = lv <= 2 ? [0] : lv === 3 ? [0, 30] : lv === 4 ? [0, 15, 30, 45] : [0, 5, 10, 15, 20, 30, 40, 45, 50];
    const minute = minuteOptions[randInt(0, minuteOptions.length - 1)];
    const minLabel = minute === 0 ? '정각' : `${minute}분`;
    const displayTime = `${hour}시 ${minLabel}`;
    return {
        id: 'block-manip-clock',
        type: 'clock',
        prompt: `${theme} 친구와 약속 시간! 시계 바늘을 돌려 ${displayTime}을 맞추어 보세요.`,
        ttsText: `시계 바늘을 돌려서 ${displayTime}을 맞추어 보세요.`,
        targetHour: hour,
        targetMinute: minute,
        displayTime,
        hint: '짧은 빨간 바늘은 시간, 긴 파란 바늘은 분을 가리켜요!'
    };
}

function buildCoinsBlock(level, theme) {
    const lv = clampLevel(level);
    const useBlocks = lv <= 2 && Math.random() < 0.5;
    if (useBlocks) {
        if (lv === 1) {
            const ones = randInt(2, 8);
            return {
                id: 'block-manip-coins',
                type: 'coins',
                mode: 'blocks',
                targetAmount: ones,
                unitLabel: '개',
                denominations: [
                    { value: 1, label: '일(1) 블록', emoji: '🟨' }
                ],
                prompt: `${theme} 상자 안에 일(1) 블록 ${ones}개를 쏙쏙 담아 보세요!`,
                ttsText: `일 블록을 담아서 ${ones}개를 만들어 보세요.`,
                hint: `일(1) 블록을 ${ones}번 누르면 딱 맞아요!`
            };
        }
        const tens = randInt(1, 3);
        const ones = randInt(1, 5);
        const targetAmount = tens * 10 + ones;
        return {
            id: 'block-manip-coins',
            type: 'coins',
            mode: 'blocks',
            targetAmount,
            unitLabel: '개',
            denominations: [
                { value: 10, label: '십(10) 막대', emoji: '🟦' },
                { value: 1, label: '일(1) 블록', emoji: '🟨' }
            ],
            prompt: `${theme} 상자 안에 수모형 ${targetAmount}개를 쏙쏙 담아 보세요!`,
            ttsText: `십 막대와 일 블록을 담아서 ${targetAmount}를 만들어 보세요.`,
            hint: `십(10) 막대 ${tens}개와 일(1) 블록 ${ones}개를 담으면 돼요!`
        };
    }
    if (lv <= 1) {
        const c10 = randInt(1, 4);
        const targetAmount = c10 * 10;
        return {
            id: 'block-manip-coins',
            type: 'coins',
            mode: 'coins',
            targetAmount,
            unitLabel: '원',
            denominations: [
                { value: 10, label: '10원', emoji: '🟠' }
            ],
            prompt: `${theme} 가게 간식 값 ${targetAmount}원을 저금통에 똑같이 모아 주세요!`,
            ttsText: `10원 동전을 담아서 ${targetAmount}원을 만들어 보세요.`,
            hint: `10원 동전을 ${c10}개 담으면 ${targetAmount}원이 돼요!`
        };
    }
    const c100 = randInt(1, lv >= 4 ? 3 : 2);
    const c50 = lv >= 2 && Math.random() < 0.65 ? 1 : 0;
    const c10 = randInt(1, 4);
    const targetAmount = c100 * 100 + c50 * 50 + c10 * 10;
    return {
        id: 'block-manip-coins',
        type: 'coins',
        mode: 'coins',
        targetAmount,
        unitLabel: '원',
        denominations: [
            { value: 100, label: '100원', emoji: '🪙' },
            { value: 50, label: '50원', emoji: '🟡' },
            { value: 10, label: '10원', emoji: '🟠' }
        ],
        prompt: `${theme} 가게 간식 값 ${targetAmount}원을 저금통에 똑같이 모아 주세요!`,
        ttsText: `동전을 담아서 ${targetAmount}원을 만들어 보세요.`,
        hint: '큰 동전(100원, 50원)부터 먼저 담아 보면 쉬워요!'
    };
}

function buildHangulTilesBlock(subject, level, theme, customCandidate = null) {
    const lv = clampLevel(level);
    if (subject === 'english') {
        const pool = (ENGLISH_BANK[lv] || ENGLISH_BANK[1]).filter((x) => /^[A-Za-z]{2,6}$/.test(x.word));
        const pick = (customCandidate && /^[A-Za-z]{2,6}$/.test(customCandidate.word))
            ? customCandidate
            : (pool[randInt(0, Math.max(0, pool.length - 1))] || { word: 'CAT', emoji: '🐱', meaning: '고양이' });
        const word = pick.word.toUpperCase();
        const answerTiles = Array.from(word);
        const extraPool = shuffle('ABCDEFGHLMNOPRSTW'.split('').filter((ch) => !answerTiles.includes(ch))).slice(0, 2);
        return {
            id: 'block-manip-tiles',
            type: 'hangul_tiles',
            targetWord: word,
            emoji: pick.emoji || '🔤',
            meaning: pick.meaning || pick.hint || '',
            answerTiles,
            poolTiles: shuffle([...answerTiles, ...extraPool]),
            prompt: `${pick.emoji || '✨'} "${pick.meaning || word}" 영어 알파벳 자석을 순서대로 끼워 낱말을 완성하세요!`,
            ttsText: word,
            ttsLang: 'en-US',
            hint: `${word.length}글자 영어 낱말이에요. 아래 자석을 차례대로 눌러 보세요!`
        };
    }

    const koPool = (KOREAN_BANK[lv] || KOREAN_BANK[1]).filter((x) => /^[가-힣]{1,3}$/.test(x.word));
    const pick = (customCandidate && /^[가-힣]{1,3}$/.test(customCandidate.word))
        ? customCandidate
        : (koPool[randInt(0, Math.max(0, koPool.length - 1))] || { word: '나무', emoji: '🌳', hint: '숲에 자라요' });
    const answerTiles = decomposeKoreanToTiles(pick.word);
    const distractors = shuffle(EXTRA_KO_JAMO.filter((j) => !answerTiles.includes(j))).slice(0, 2);
    return {
        id: 'block-manip-tiles',
        type: 'hangul_tiles',
        targetWord: pick.word,
        emoji: pick.emoji || '🧩',
        meaning: pick.hint || `${theme} 낱말`,
        answerTiles,
        poolTiles: shuffle([...answerTiles, ...distractors]),
        prompt: `${pick.emoji || '🌟'} 그림을 보고 "${pick.word}" 자음·모음 자석을 순서대로 맞추어 보세요!`,
        ttsText: pick.word,
        ttsLang: 'ko-KR',
        hint: `자음과 모음 조각 ${answerTiles.length}개를 차례로 누르면 완성돼요!`
    };
}

function buildPhonicsBlendBlock(level, theme, customCandidate = null) {
    const lv = clampLevel(level);
    const allEn = Array.isArray(ENGLISH_BANK[lv] || ENGLISH_BANK[1]) ? (ENGLISH_BANK[lv] || ENGLISH_BANK[1]) : [];
    const pool = allEn.filter((w) => {
        const len = String(w.word || '').trim().length;
        return lv <= 2 ? (len >= 3 && len <= 4) : (len >= 3 && len <= 6);
    });
    const pick = (customCandidate && /^[A-Za-z]{3,6}$/.test(customCandidate.word))
        ? customCandidate
        : ((pool.length ? pool : allEn)[randInt(0, Math.max(0, (pool.length ? pool : allEn).length - 1))] || { word: 'cat', meaning: '고양이', emoji: '🐱' });
    const targetWord = String(pick.word || 'cat').trim().toUpperCase();
    const answerLetters = Array.from(targetWord).filter((c) => /[A-Z]/.test(c));
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter((c) => !answerLetters.includes(c));
    const distractors = shuffle(alphabet).slice(0, lv <= 2 ? 2 : 3);
    return {
        id: 'block-manip-phonics',
        type: 'phonics_blend',
        targetWord,
        meaningKo: pick.meaning || pick.hint || '',
        emoji: pick.emoji || '🔤',
        answerLetters,
        poolLetters: shuffle([...answerLetters, ...distractors]),
        prompt: `${pick.emoji || '🔤'} 그림(${pick.meaning || pick.hint || targetWord})에 맞는 영어 알파벳을 순서대로 눌러 보세요!`,
        ttsText: pick.word,
        ttsLang: 'en-US',
        hint: `첫 글자 "${answerLetters[0] || 'A'}"부터 차례대로 ${answerLetters.length}글자를 맞춰 보아요!`
    };
}

function extractCandidateFromSheet(sheet, subject) {
    const quizBlk = (sheet?.blocks || []).find((b) => b && b.type === 'quiz' && b.answer);
    if (!quizBlk) return null;
    const w = String(quizBlk.answer || '').trim();
    if (subject === 'korean' && /^[가-힣]{1,3}$/.test(w)) {
        return { word: w, emoji: quizBlk.visualLeft || '🌟', hint: quizBlk.hint || '' };
    }
    if (subject === 'english' && /^[A-Za-z]{3,6}$/.test(w)) {
        return { word: w, emoji: quizBlk.visualLeft || '🔤', meaning: quizBlk.hint || '' };
    }
    return null;
}

function mixManipulativeIntoSheet(sheet, { subject, level, theme }) {
    if (!sheet || !Array.isArray(sheet.blocks) || !['math', 'korean', 'english'].includes(subject)) return sheet;
    const blocks = [...sheet.blocks];
    if (blocks.some((b) => PHASE3_SCORED_TYPES.has(b?.type))) return sheet;

    const candidate = extractCandidateFromSheet(sheet, subject);
    const manip = subject === 'math'
        ? (Math.random() < 0.5 ? buildClockBlock(level, theme) : buildCoinsBlock(level, theme))
        : (subject === 'english' ? buildPhonicsBlendBlock(level, theme, candidate) : buildHangulTilesBlock(subject, level, theme, candidate));

    const replaceIdx = blocks.length >= 6 ? 4 : -1;
    if (replaceIdx >= 0) {
        blocks[replaceIdx] = { ...manip, id: blocks[replaceIdx].id || manip.id };
    } else {
        blocks.push(manip);
    }
    return { ...sheet, blocks };
}

module.exports = {
    PHASE3_SCORED_TYPES,
    shuffle,
    randInt,
    decomposeKoreanToTiles,
    buildClockBlock,
    buildCoinsBlock,
    buildHangulTilesBlock,
    buildPhonicsBlendBlock,
    mixManipulativeIntoSheet
};
