/**
 * ==============================================================================
 * Phase 3 조작형 교구 · 두뇌 퍼즐 · AI 동화 · 자연과학 · 피아노 은행
 * (fallbackPhase3Bank.data.js)
 * ------------------------------------------------------------------------------
 * [규칙 2] 100% 유아 친화적 한국어 | [규칙 3] 500줄 이하 모듈화
 * ==============================================================================
 */

const { pickThemeEmojis } = require('./fallbackBank.data');
const { clampLevel } = require('./studyDb.service');
const {
    PHASE3_SCORED_TYPES,
    shuffle,
    randInt,
    decomposeKoreanToTiles,
    buildClockBlock,
    buildCoinsBlock,
    buildHangulTilesBlock,
    mixManipulativeIntoSheet
} = require('./fallbackPhase3Manipulative.data');

const {
    normalizeAiDiscoverySheet,
    buildDiscoveryFallbackWorksheet
} = require('./studyDiscoveryWorksheet.service');

const PHASE3_SUBJECTS = new Set(['logic', 'reading', 'science', 'history', 'music']);

function buildPatternBlock(level, emojis, idx) {
    const lv = clampLevel(level);
    const [a, b, c] = [emojis[0] || '🍎', emojis[1] || '🍌', emojis[2] || '🍇'];
    const seqs = lv <= 2
        ? [[a, b, a, b, a, null, b], [a, a, b, a, a, null, b]]
        : [[a, b, c, a, b, null, c], [a, b, b, a, b, null, b]];
    const picked = seqs[idx % seqs.length];
    const answer = picked[picked.length - 1];
    const sequence = picked.slice(0, -1);
    const choices = shuffle([a, b, c, emojis[3] || '🍓'].filter((v, i, arr) => arr.indexOf(v) === i)).slice(0, 4);
    if (!choices.includes(answer)) choices[0] = answer;
    return {
        id: `block-${idx + 1}`,
        type: 'pattern',
        prompt: '규칙을 찾아 빈칸 [ ? ]에 들어갈 알맞은 그림을 골라 보세요!',
        ttsText: '그림의 규칙을 찾아 빈칸에 들어갈 그림을 골라 보세요.',
        sequence,
        answer,
        choices: shuffle(choices),
        hint: '앞에서부터 어떤 순서로 반복되는지 소리 내어 읽어 보아요!'
    };
}

function buildSudokuBlock(level, emojis, idx) {
    const lv = clampLevel(level);
    const symbols = shuffle([emojis[0] || '🐶', emojis[1] || '🐱', emojis[2] || '🐰', emojis[3] || '🐻']);
    const base = [
        [0, 1, 2, 3],
        [2, 3, 0, 1],
        [1, 0, 3, 2],
        [3, 2, 1, 0]
    ];
    const perm = shuffle([0, 1, 2, 3]);
    const solution = base.map((row) => row.map((v) => symbols[perm[v]]));
    const blankCount = lv <= 2 ? 4 : lv === 3 ? 5 : 6;
    const coords = shuffle(Array.from({ length: 16 }, (_, k) => [Math.floor(k / 4), k % 4])).slice(0, blankCount);
    const blankSet = new Set(coords.map(([r, c]) => `${r},${c}`));
    const given = solution.map((row, r) => row.map((val, c) => (blankSet.has(`${r},${c}`) ? null : val)));

    return {
        id: `block-${idx + 1}`,
        type: 'picture_sudoku',
        prompt: '4x4 그림 스도쿠! 가로줄, 세로줄, 네모 상자(2x2)에 그림이 겹치지 않게 채워 보세요.',
        ttsText: '가로줄, 세로줄, 작은 상자에 같은 그림이 겹치지 않게 빈칸을 채워 보세요.',
        symbols,
        given,
        solution,
        hint: '이미 들어있는 3가지 그림을 빼면 남은 1가지가 정답이에요!'
    };
}

function buildTangramBlock(level, emojis, idx) {
    const lv = clampLevel(level);
    const fillEmoji = emojis[idx % emojis.length] || '🟩';
    const leftPairs = lv <= 2
        ? [[0, 1], [1, 0], [1, 1], [2, 1]]
        : [[0, 0], [0, 1], [1, 1], [2, 0], [3, 1]];
    const targetCells = leftPairs.map(([r, c]) => `${r},${3 - c}`);
    const prefilled = lv <= 2 ? [targetCells[0]] : [];
    return {
        id: `block-${idx + 1}`,
        type: 'tangram_grid',
        prompt: '가운데 거울 선을 기준으로 왼쪽 그림과 데칼코마니 똑같이 오른쪽 칸을 눌러 채워 보세요!',
        ttsText: '왼쪽 그림과 거울처럼 똑같은 위치의 오른쪽 칸을 눌러 보세요.',
        gridSize: 4,
        fillEmoji,
        leftCells: leftPairs.map(([r, c]) => `${r},${c}`),
        prefilledCells: prefilled,
        targetCells,
        hint: '거울 선에서 얼마나 떨어져 있는지 칸 수를 세어 보면 쉬워요!'
    };
}

const LOGIC_CLASSIFY_POOL = [
    { prompt: '다음 중 하늘을 날지 못하는 친구는 누구일까요?', emoji: '🦅', answer: '거북이', choices: ['참새', '나비', '독수리', '거북이'], hint: '날개가 없는 친구를 찾아보아요!' },
    { prompt: '다음 중 바다나 물속에서 살지 않는 친구는 누구일까요?', emoji: '🌊', answer: '다람쥐', choices: ['고래', '문어', '다람쥐', '열대어'], hint: '나무와 숲에서 도토리를 먹는 친구예요!' },
    { prompt: '다음 중 달콤한 과일이 아닌 것은 무엇일까요?', emoji: '🍓', answer: '소방차', choices: ['사과', '바나나', '포도', '소방차'], hint: '먹을 수 없는 탈것을 찾아보아요!' },
    { prompt: '다음 중 바퀴가 달린 탈것이 아닌 것은 무엇일까요?', emoji: '🚗', answer: '별님', choices: ['버스', '기차', '자전거', '별님'], hint: '밤하늘에서 반짝이는 것을 골라보아요!' }
];

function buildLogicWorksheet(level, theme) {
    const lv = clampLevel(level);
    const emojis = pickThemeEmojis(theme);
    const classify = shuffle(LOGIC_CLASSIFY_POOL)[0];
    const classifyBlk = {
        id: 'block-4', type: 'quiz', prompt: classify.prompt, ttsText: classify.prompt,
        visualLeft: classify.emoji, answer: classify.answer, choices: shuffle(classify.choices), hint: classify.hint
    };
    const blocks = [
        buildPatternBlock(lv, emojis, 0),
        buildSudokuBlock(lv, emojis, 1),
        buildTangramBlock(lv, emojis, 2),
        classifyBlk,
        buildPatternBlock(lv, shuffle(emojis), 4)
    ];
    if (lv >= 3) {
        blocks.push(buildTangramBlock(Math.min(5, lv + 1), shuffle(emojis), 5));
    }
    return {
        title: `${theme} 반짝 두뇌 퍼즐 (Lv.${lv})`,
        encouragement: '규칙 찾기와 그림 스도쿠까지 척척! 우리 집 꼬마 천재예요! 🧩🌟',
        blocks
    };
}

const STORY_TEMPLATES = {
    reading: [
        {
            themeKey: '토끼와 거북이',
            badge: '🏮 전래·우화 그림책',
            title: '느리지만 꾸준한 토끼와 거북이',
            pages: [
                '숲속 달리기 시합 날, 빠른 토끼와 느릿느릿 거북이가 출발선에 섰어요.',
                '토끼는 깡충깡충 앞서 가다 "거북이는 아직 멀었네!" 하고 낮잠을 잤어요.',
                '거북이는 땀을 뻘뻘 흘리면서도 엉금엉금 쉬지 않고 끝까지 걸어갔어요.',
                '토끼가 눈을 떴을 땐 거북이가 결승선을 먼저 통과해 활짝 웃고 있었답니다.'
            ],
            voiceWord: '쉬지 않고 끝까지 걸어가면 해낼 수 있어요',
            quizzes: [
                { prompt: '토끼가 달리기 시합 도중에 한 행동은 무엇인가요?', emoji: '🐇', answer: '낮잠을 잤어요', choices: ['낮잠을 잤어요', '수영을 했어요', '책을 읽었어요', '춤을 췄어요'] },
                { prompt: '쉬지 않고 엉금엉금 걸어서 시합에서 이긴 친구는 누구인가요?', emoji: '🐢', answer: '거북이', choices: ['거북이', '다람쥐', '여우', '호랑이'] }
            ]
        },
        {
            themeKey: '해님 달님',
            badge: '🏮 우리나라 전래동화',
            title: '씩씩한 오누이 · 해님 달님',
            pages: [
                '옛날 깊은 산골에 서로 아끼며 사이좋게 지내는 오누이가 살고 있었어요.',
                '어느 날 밤 호랑이가 나타나자 지혜로운 오누이는 높은 나무 위로 올라갔어요.',
                '하늘에 두 손 모아 기도하자 튼튼한 동아줄이 쏘옥 내려와 오누이를 구해 주었어요.',
                '하늘로 올라간 오누이는 따뜻한 해님과 밝은 달님이 되어 세상을 비추었답니다.'
            ],
            voiceWord: '지혜와 용기를 모으면 무서움도 이겨내요',
            quizzes: [
                { prompt: '지혜로운 오누이를 구해주기 위해 하늘에서 내려온 것은 무엇인가요?', emoji: '🪢', answer: '튼튼한 동아줄', choices: ['튼튼한 동아줄', '종이비행기', '눈사람', '우산'] },
                { prompt: '하늘로 올라간 오누이는 무엇과 무엇이 되었나요?', emoji: '🌞', answer: '해님과 달님', choices: ['해님과 달님', '구름과 비', '바람과 눈', '꽃과 나비'] }
            ]
        },
        {
            themeKey: '개미와 베짱이',
            badge: '🌍 이솝우화 그림책',
            title: '부지런한 개미와 노래하는 베짱이',
            pages: [
                '따뜻한 여름날, 작은 개미들은 겨울 양식을 모으려고 구슬땀을 흘렸어요.',
                '베짱이는 나무 그늘에서 바이올린을 켜며 신나게 노래만 불렀어요.',
                '찬 바람 부는 겨울이 오자 배고픈 베짱이가 개미 집 문을 똑똑 두드렸어요.',
                '마음씨 착한 개미들은 따뜻한 음식을 나누어 주며 내년부터 함께 일하기로 약속했어요.'
            ],
            voiceWord: '미리 준비하고 친구와 따뜻하게 나누어요',
            quizzes: [
                { prompt: '여름 동안 개미들이 땀을 흘리며 열심히 모은 것은 무엇인가요?', emoji: '🐜', answer: '겨울 양식', choices: ['겨울 양식', '장난감', '모래성', '비눗방울'] },
                { prompt: '겨울에 찾아온 베짱이에게 개미들이 베푼 마음은 무엇인가요?', emoji: '🍲', answer: '음식을 나누어 주었어요', choices: ['음식을 나누어 주었어요', '문을 잠갔어요', '숨어버렸어요', '혼자 다 먹었어요'] }
            ]
        },
        {
            themeKey: '공룡',
            title: '{child}와 {partner}의 공룡 숲 소풍',
            pages: [
                '어느 맑은 아침, {child}와 단짝 {partner}는 커다란 공룡 숲으로 소풍을 떠났어요.',
                '길 위에는 알록달록 반짝이는 도토리가 하나, 둘, 셋 떨어져 있었어요.',
                '목이 긴 아기 브라키오가 높은 나무의 나뭇잎을 못 먹어 울상이에요.',
                '{partner}가 폴짝 뛰어 나뭇잎을 따 주자 아기 공룡이 "고마워!" 하고 웃었어요.'
            ],
            voiceWord: '고마워 함께 나누어 먹자',
            quizzes: [
                { prompt: '{child}와 {partner}가 소풍 길에서 발견한 것은 무엇인가요?', emoji: '🌰', answer: '도토리', choices: ['도토리', '눈사람', '우산', '자전거'] },
                { prompt: '{partner}가 아기 공룡을 위해 따 준 것은 무엇인가요?', emoji: '🌿', answer: '나뭇잎', choices: ['나뭇잎', '돌멩이', '모래', '눈송이'] }
            ]
        }
    ]
};

function assembleStorySheet(title, subject, theme, pages, voiceWord, quizzes, badgeOverride = '') {
    return {
        title,
        encouragement: '이야기를 끝까지 읽고 퀴즈까지 맞췄어요! 정말 멋져요 📚✨',
        blocks: [
            {
                id: 'block-1', type: 'storybook', theme, pages,
                badge: badgeOverride || '📖 AI 그림 동화',
                prompt: '한 쪽씩 넘기며 재미있는 이야기를 들어 보아요!', ttsText: pages[0].ttsText
            },
            {
                id: 'block-2', type: 'voice_repeat',
                prompt: '마이크를 눌러 큰 소리로 멋지게 따라 말해 보세요!',
                ttsText: voiceWord, targetSentence: voiceWord,
                emoji: '🎤',
                hint: '녹음한 내 목소리를 바로 다시 들어 볼 수도 있어요!'
            },
            ...quizzes
        ]
    };
}

function normalizeAiStoryBlocks(rawAiJson, subject, theme, childName, partnerName) {
    const clean = (t) => String(t || '').replace(/\{child\}/g, childName).replace(/\{partner\}/g, partnerName).trim();
    const pages = Array.isArray(rawAiJson?.pages) && rawAiJson.pages.length >= 3
        ? rawAiJson.pages.slice(0, 5).map((p, i) => ({ pageNo: i + 1, sceneEmoji: String(p.emoji || '📖').slice(0, 6), text: clean(p.text || p), ttsText: clean(p.text || p) }))
        : null;
    if (!pages) return null;

    const quizzes = Array.isArray(rawAiJson?.quizzes) && rawAiJson.quizzes.length >= 1
        ? rawAiJson.quizzes.slice(0, 3).map((q, i) => {
            const ans = clean(q.answer);
            const rawChoices = (Array.isArray(q.choices) ? q.choices : []).map(clean).filter(Boolean);
            const deduped = [];
            for (const c of rawChoices) {
                if (!deduped.includes(c)) deduped.push(c);
            }
            if (ans && !deduped.includes(ans)) deduped.unshift(ans);
            for (const fb of ['강아지', '구름', '별님', '무지개']) {
                if (deduped.length >= 3) break;
                if (!deduped.includes(fb)) deduped.push(fb);
            }
            const finalChoices = shuffle(deduped.slice(0, 4));
            if (ans && !finalChoices.includes(ans)) finalChoices[0] = ans;
            return {
                id: `block-${i + 3}`, type: 'quiz', prompt: clean(q.prompt), ttsText: clean(q.prompt),
                visualLeft: String(q.emoji || '🌟').slice(0, 6), answer: ans,
                choices: shuffle(finalChoices),
                hint: '방금 읽은 이야기를 떠올려 보아요!'
            };
        }).filter((q) => q.prompt && q.answer)
        : [];
    if (!quizzes.length) return null;
    return assembleStorySheet(clean(rawAiJson.title || `${theme} 이야기`), subject, theme, pages, clean(rawAiJson.voiceWord || '오늘도 정말 재미있는 책 읽기 시간이었어요!'), quizzes);
}

function buildReadingOrScienceWorksheet(subject, level, theme, { childName = '친구', partnerName = '피카츄', rawAiJson = null, sciCtx = null } = {}) {
    if (subject === 'science' || subject === 'history') {
        const aiDiscovery = rawAiJson ? normalizeAiDiscoverySheet(rawAiJson, subject, level, theme) : null;
        if (aiDiscovery) return aiDiscovery;
        return buildDiscoveryFallbackWorksheet({ subject, level, theme, sciCtx });
    }
    const aiNormalized = rawAiJson ? normalizeAiStoryBlocks(rawAiJson, subject, theme, childName, partnerName) : null;
    if (aiNormalized) return aiNormalized;

    const list = STORY_TEMPLATES.reading;
    const found = list.find((t) => String(theme || '').includes(t.themeKey)) || list[randInt(0, list.length - 1)];
    const rep = (s) => String(s || '').replace(/\{child\}/g, childName).replace(/\{partner\}/g, partnerName);
    const emojis = pickThemeEmojis(theme);

    const pages = found.pages.map((txt, i) => ({ pageNo: i + 1, sceneEmoji: emojis[i % emojis.length] || '✨', text: rep(txt), ttsText: rep(txt) }));
    const quizzes = found.quizzes.map((q, idx) => ({
        id: `block-${idx + 3}`, type: 'quiz', prompt: rep(q.prompt), ttsText: rep(q.prompt),
        visualLeft: q.emoji, answer: rep(q.answer), choices: shuffle(q.choices.map(rep)),
        hint: '앞에서 읽은 이야기를 떠올려 보면 바로 알 수 있어요!'
    }));
    return assembleStorySheet(`${rep(found.title)} (Lv.${clampLevel(level)})`, subject, theme, pages, rep(found.voiceWord), quizzes, found.badge || '');
}

const MUSIC_QUIZ_POOL = [
    { prompt: '무지개 피아노의 맨 왼쪽 첫 번째 빨간 건반은 무슨 소리일까요?', ttsText: '피아노에서 도 레 미 순서의 가장 첫 번째 음은 무엇일까요?', visualLeft: '🎹', answer: '도', choices: ['도', '미', '솔', '시'], hint: '"도·레·미·파·솔·라·시"의 첫 글자를 생각해 보세요!' },
    { prompt: '"나비야 나비야 이리 날아 오너라~" 노래에 어울리는 동물은?', ttsText: '나비야 노래에 나오는 예쁜 날개 친구는 누구일까요?', visualLeft: '🦋', answer: '나비', choices: ['나비', '코끼리', '거북이', '상어'], hint: '꽃밭에 팔랑팔랑 날아다니는 친구예요!' },
    { prompt: '"반짝반짝 작은 별 아름답게 비치네~" 노래의 주제는 무엇인가요?', ttsText: '반짝반짝 작은 별 노래는 하늘의 무엇을 노래하나요?', visualLeft: '⭐', answer: '작은 별', choices: ['작은 별', '자동차', '사자', '도토리'], hint: '밤하늘에서 반짝반짝 빛나는 거예요!' },
    { prompt: '음계 "도 레 미 파 솔"에서 가장 높은 소리가 나는 음은 무엇일까요?', ttsText: '도 레 미 파 솔 중에서 가장 높은 음은 무엇일까요?', visualLeft: '🎵', answer: '솔', choices: ['도', '레', '미', '솔'], hint: '오른쪽 건반으로 갈수록 소리가 높아져요!' }
];

function buildMusicWorksheet(level, theme) {
    const lv = clampLevel(level);
    const pickedQuizzes = shuffle(MUSIC_QUIZ_POOL).slice(0, lv <= 2 ? 2 : 3).map((q, idx) => ({
        id: `block-${idx + 3}`, type: 'quiz', prompt: q.prompt, ttsText: q.ttsText,
        visualLeft: q.visualLeft, answer: q.answer, choices: shuffle(q.choices), hint: q.hint
    }));
    return {
        title: `${theme} 신나는 리듬 피아노 (Lv.${lv})`,
        encouragement: '멋진 꼬마 음악가! 아름다운 멜로디를 연주했어요! 🎹🎵',
        blocks: [
            {
                id: 'block-1', type: 'piano',
                prompt: '반짝이는 건반을 따라 누르며 멋진 동요를 직접 연주해 보세요!',
                ttsText: '반짝이는 무지개 피아노 건반을 눌러 동요를 연주해 보세요.',
                defaultSongId: 'twinkle',
                songs: [
                    { id: 'twinkle', title: '⭐ 작은 별', notes: ['도', '도', '솔', '솔', '라', '라', '솔', '파', '파', '미', '미', '레', '레', '도'] },
                    { id: 'butterfly', title: '🦋 나비야', notes: ['솔', '미', '미', '파', '레', '레', '도', '레', '미', '파', '솔', '솔', '솔'] },
                    { id: 'bell', title: '🏫 학교종', notes: ['솔', '솔', '라', '라', '솔', '솔', '미', '솔', '솔', '미', '미', '레'] },
                    { id: 'three_bears', title: '🐻 곰 세 마리', notes: ['도', '도', '도', '도', '도', '미', '솔', '솔', '미', '도', '솔', '솔', '미', '솔', '솔', '미', '도', '도', '도'] },
                    { id: 'baby_shark', title: '🦈 아기 상어', notes: ['도', '레', '미', '미', '미', '미', '미', '미', '미', '도', '레', '미', '미', '미', '미', '미', '미', '미', '미', '레'] },
                    { id: 'airplane', title: '✈️ 비행기', notes: ['미', '레', '도', '레', '미', '미', '미', '레', '레', '레', '미', '솔', '솔'] }
                ]
            },
            {
                id: 'block-2', type: 'voice_repeat',
                prompt: '음계 "도 레 미 파 솔 라 시 도!" 신나게 노래해 보세요 🎵',
                ttsText: '도 레 미 파 솔 라 시 도',
                targetSentence: '도 레 미 파 솔 라 시 도',
                emoji: '🎶',
                hint: '높아지는 소리를 따라 목소리도 씩씩하게 내 보아요!'
            },
            ...pickedQuizzes
        ]
    };
}

function buildPhase3Worksheet({ subject, level, theme, childName, partnerName, rawAiJson, sciCtx = null }) {
    if (subject === 'logic') return buildLogicWorksheet(level, theme);
    if (subject === 'music') return buildMusicWorksheet(level, theme);
    if (subject === 'reading' || subject === 'science' || subject === 'history') {
        return buildReadingOrScienceWorksheet(subject, level, theme, { childName, partnerName, rawAiJson, sciCtx });
    }
    return null;
}

function evaluatePhase3SubmittedBlock(blk, submitted) {
    const type = String(blk?.type || '');
    const wrongTries = Math.max(0, Number(submitted?.wrongCount || 0));
    if (submitted?.status !== 'correct' || wrongTries >= 2) return false;

    if (type === 'clock') {
        return Number(submitted?.hour) === Number(blk?.targetHour) && Number(submitted?.minute) === Number(blk?.targetMinute);
    }
    if (type === 'coins') {
        return Number(submitted?.amount) === Number(blk?.targetAmount);
    }
    if (type === 'hangul_tiles' || type === 'phonics_blend') {
        const expectedArr = type === 'phonics_blend' ? blk?.answerLetters : blk?.answerTiles;
        const expected = Array.isArray(expectedArr) ? expectedArr.join('') : String(blk?.targetWord || '');
        const actual = Array.isArray(submitted?.tiles) ? submitted.tiles.join('') : String(submitted?.finalAnswer || '');
        return Boolean(expected) && actual.toUpperCase() === expected.toUpperCase();
    }
    if (type === 'pattern') {
        return String(submitted?.finalAnswer || '') === String(blk?.answer || '');
    }
    if (type === 'picture_sudoku') {
        const sol = blk?.solution || [];
        const ans = Array.isArray(submitted?.grid) ? submitted.grid : [];
        return sol.length === 4 && ans.length === 4 && sol.every((row, r) => row.every((val, c) => ans[r]?.[c] === val));
    }
    if (type === 'tangram_grid') {
        const exp = [...(blk?.targetCells || [])].sort().join('|');
        const got = [...(Array.isArray(submitted?.cells) ? submitted.cells : [])].sort().join('|');
        return Boolean(exp) && exp === got;
    }
    return false;
}

module.exports = {
    PHASE3_SUBJECTS,
    PHASE3_SCORED_TYPES,
    decomposeKoreanToTiles,
    buildClockBlock,
    buildCoinsBlock,
    buildHangulTilesBlock,
    mixManipulativeIntoSheet,
    buildPhase3Worksheet,
    evaluatePhase3SubmittedBlock
};
