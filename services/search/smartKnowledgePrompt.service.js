/**
 * 🧠 JG 통합 검색 - 스마트 지식 카드 프롬프트·정규화 모듈 (smartKnowledgePrompt.service.js)
 * - 카테고리 감지, 스키마 v2 프롬프트 생성, 출처 추출, JSON 파싱/정제
 */

const SCHEMA_VERSION = 2;

const PRIVATE_QUERY_RE = /(내\s*(메모|일정|혈압|약|복약|자산|계좌|앨범)|우리\s*(집|가족|위키|병원)|가족\s*일정)/i;

const CATEGORY_META = {
    person: {
        badge: '👤 인물 정보',
        icon: '👤',
        factHint: '직업/신분, 출생·재위, 소속/왕조, 대표 업적·작품 중 확인된 4~5개'
    },
    media: {
        badge: '🎬 작품 · 프로그램 정보',
        icon: '🎬',
        factHint: '구분(드라마/예능/영화/도서), 방송사/플랫폼, 방영/개봉, 장르, 주요 출연진/저자 등 4~5개'
    },
    recipe: {
        badge: '🍳 레시피 카드',
        icon: '🍳',
        factHint: '조리시간, 난이도, 기준 분량, 핵심 팁 3~4개 (ingredients에 주요 재료 4~8개, bullets에 조리 순서 4~6단계)'
    },
    compare: {
        badge: '⚖️ 한눈에 비교',
        icon: '⚖️',
        factHint: '핵심 차이 요약 3~4개 + compareTable에 [항목, 대상A, 대상B] 3~5행 대조표 작성'
    },
    medicine: {
        badge: '💊 의약품 · 건강 상식',
        icon: '💊',
        factHint: '분류, 주요 성분/원인, 효능·증상, 복용/대처 주의사항 4~5개'
    },
    concept: {
        badge: '📚 지식 카드',
        icon: '📚',
        factHint: '분류, 핵심 정의, 주요 특징, 활용/역할 등 확인된 3~5개'
    }
};

function detectKnowledgeCategory(query, external) {
    const q = String(query || '').trim();
    if (!q || q.length < 2 || q.length > 60 || PRIVATE_QUERY_RE.test(q)) return null;

    if (/(vs|VS|비교|차이|차이점|뭐가\s*나아)/.test(q)) return 'compare';
    if (/(레시피|만드는\s*법|만들기|요리법|끓이는\s*법|볶는\s*법|황금레시피)/.test(q)) return 'recipe';
    if (/(효능|부작용|성분|복용법|증상|원인|치료법|타이레놀|이부프로펜|아세트아미노펜|감기약|해열제|진통제|항생제)/.test(q)) return 'medicine';
    if (/(드라마|예능|영화|애니|웹툰|방송|프로그램|출연진|몇부작|방영|줄거리|결말|도서|책\s*추천|소설)/.test(q)) return 'media';
    if (/(프로필|나이|출생|배우|가수|감독|작가|선수|정치인|인물|키|학력|소속사|대왕|왕|황제|장군|위인|선생|대통령)/.test(q)) return 'person';

    const wikiText = `${external?.wikipedia?.title || ''} ${external?.wikipedia?.extract || ''}`;
    if (wikiText.length > 40) {
        if (/(출생|태어났|배우|가수|감독|선수|정치인|작가|기업인|코미디언|방송인|재위|국왕|대왕|황제|장군|독립운동가|학자|철학자|과학자|왕조)/.test(wikiText)) return 'person';
        if (/(텔레비전|드라마|예능|영화|방영|개봉|감독|출연|연재|소설|만화)/.test(wikiText)) return 'media';
        if (/(의약품|진통제|해열제|질환|질병|증상|바이러스)/.test(wikiText)) return 'medicine';
        return 'concept';
    }
    if ((external?.naver?.encyc || []).length > 0) return 'concept';

    return null;
}

function extractCardSources(external) {
    const out = [];
    const pushUnique = (label) => {
        if (label && !out.includes(label) && out.length < 3) out.push(label);
    };
    if (external?.wikipedia?.extract) pushUnique('위키백과');
    if (Array.isArray(external?.naver?.encyc) && external.naver.encyc.length > 0) pushUnique('네이버 백과');
    if (Array.isArray(external?.naver?.news) && external.naver.news.length > 0) pushUnique('최신 뉴스');
    if (Array.isArray(external?.naver?.web) && external.naver.web.length > 0) pushUnique('네이버 웹');
    if (Array.isArray(external?.google?.items) && external.google.items.length > 0) pushUnique('구글 검색');
    return out;
}

function formatAsOfLabel(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    return `${y}.${m} 기준`;
}

function buildKnowledgePrompt(query, category, contextText) {
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const extraSchema = category === 'compare'
        ? ',"compareTable":{"headers":["항목","대상A","대상B"],"rows":[["비교항목","대상A 값","대상B 값"]]}'
        : (category === 'recipe' ? ',"ingredients":["주재료 1","양념 1"]' : '');

    const systemPrompt = [
        '당신은 JG 통합 검색의 스마트 지식 카드 정리 엔진입니다.',
        '반드시 제공된 공개 검색 자료만을 근거로 자연스러운 한국어 JSON 객체 1개만 출력하세요.',
        '자료에 없는 사실이나 수치는 지어내지 말고 생략하세요.',
        'facts는 최소 3개~최대 5개로 알차게 채우고, 항목명과 내용은 자연스러운 한국어로 작성하세요(JSON 필드 키는 아래 스키마 그대로 유지).',
        'summary는 핵심이 한눈에 들어오도록 1~2문장(최대 120자)으로 작성하세요.',
        'tags는 핵심 키워드 2~3개(각 10자 이내), followUps는 이 주제에서 바로 이어서 검색할 만한 구체적 꼬리 검색어 2~3개(예: "검색어 + 세부주제", 각 18자 이내)를 제안하세요.',
        `출력 JSON 스키마: {"title":"제목","subtitle":"짧은 분류/부제","tags":["키워드1","키워드2"],"summary":"1~2문장 핵심 요약","facts":[{"label":"한국어 항목명","value":"간결한 값"}],"bullets":["핵심 포인트 또는 조리 순서"]${extraSchema},"followUps":["꼬리 검색어1","꼬리 검색어2"]}`
    ].join(' ');

    const userPrompt = [
        `검색어: "${query}"`,
        `카드 유형: ${meta.badge}`,
        `작성 지침: ${meta.factHint}`,
        '',
        '[공개 검색 자료]',
        contextText,
        '',
        '위 자료를 바탕으로 JSON 객체만 반환하세요.'
    ].join('\n');

    return { systemPrompt, userPrompt };
}

function parseJsonSafe(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return null;
    const cleaned = txt.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        return JSON.parse(cleaned.slice(start, end + 1));
    } catch (_) {
        return null;
    }
}

function sanitizeCompareTable(rawTable) {
    if (!rawTable || typeof rawTable !== 'object') return null;
    const headers = Array.isArray(rawTable.headers)
        ? rawTable.headers.map((h) => String(h || '').trim().slice(0, 24)).filter(Boolean).slice(0, 4)
        : [];
    if (headers.length < 3) return null;
    const colCount = headers.length;
    const rows = Array.isArray(rawTable.rows)
        ? rawTable.rows
            .filter((r) => Array.isArray(r) && r.length >= 2)
            .slice(0, 6)
            .map((r) => {
                const cells = [];
                for (let i = 0; i < colCount; i += 1) {
                    cells.push(String(r[i] ?? '-').trim().slice(0, 64) || '-');
                }
                return cells;
            })
            .filter((r) => r[0] && r[0] !== '-')
        : [];
    if (rows.length === 0) return null;
    return { headers, rows };
}

const PLACEHOLDER_ECHO_SET = new Set([
    '한국어 항목명', '간결한 값', '핵심 포인트 또는 조리 순서', '꼬리 검색어1', '꼬리 검색어2',
    '키워드1', '키워드2', '주재료 1', '양념 1', '대상A 값', '대상B 값', '1~2문장 핵심 요약',
    '비교항목', '제목', '짧은 분류/부제'
]);
const isEchoPlaceholder = (val) => PLACEHOLDER_ECHO_SET.has(String(val || '').trim());

function sanitizeCardPayload(parsed, query, category, mediaAssets, modelLabel, sources = []) {
    if (!parsed || typeof parsed !== 'object') return null;
    const meta = CATEGORY_META[category] || CATEGORY_META.concept;
    const rawTitle = String(parsed.title || '').trim();
    const title = (rawTitle && !isEchoPlaceholder(rawTitle) ? rawTitle : String(query || '')).trim().slice(0, 60);
    const rawSubtitle = String(parsed.subtitle || '').trim();
    const subtitle = isEchoPlaceholder(rawSubtitle) ? '' : rawSubtitle.slice(0, 80);
    const rawSummary = String(parsed.summary || '').trim();
    const summary = isEchoPlaceholder(rawSummary) ? '' : rawSummary.slice(0, 240);
    const tags = Array.isArray(parsed.tags)
        ? parsed.tags.map((t) => String(t || '').trim().slice(0, 16)).filter((t) => t && !isEchoPlaceholder(t)).slice(0, 3)
        : [];
    const facts = Array.isArray(parsed.facts)
        ? parsed.facts
            .filter((f) => f && f.label && f.value && !isEchoPlaceholder(f.label) && !isEchoPlaceholder(f.value))
            .slice(0, 6)
            .map((f) => ({
                label: String(f.label).trim().slice(0, 24),
                value: String(f.value).trim().slice(0, 96)
            }))
        : [];
    const bullets = Array.isArray(parsed.bullets)
        ? parsed.bullets
            .map((b) => String(b || '').trim().slice(0, 140))
            .filter((b) => b && !isEchoPlaceholder(b))
            .slice(0, 6)
        : [];
    const ingredients = category === 'recipe' && Array.isArray(parsed.ingredients)
        ? parsed.ingredients.map((i) => String(i || '').trim().slice(0, 28)).filter((i) => i && !isEchoPlaceholder(i)).slice(0, 10)
        : [];
    const compareTable = category === 'compare' ? sanitizeCompareTable(parsed.compareTable) : null;
    const qNorm = String(query || '').trim().toLowerCase();
    const followUps = Array.isArray(parsed.followUps)
        ? [...new Set(
            parsed.followUps
                .map((f) => String(f || '').trim().slice(0, 28))
                .filter((f) => f.length >= 2 && f.toLowerCase() !== qNorm && !isEchoPlaceholder(f))
        )].slice(0, 3)
        : [];

    if (!summary && facts.length === 0 && !compareTable) return null;

    const thumbnail = typeof mediaAssets === 'string' ? mediaAssets : (mediaAssets?.thumbnail || null);
    const images = Array.isArray(mediaAssets?.images) ? mediaAssets.images.slice(0, 4) : [];
    const links = Array.isArray(mediaAssets?.links) ? mediaAssets.links.slice(0, 3) : [];

    return {
        schemaVersion: SCHEMA_VERSION,
        category,
        badge: meta.badge,
        title,
        subtitle,
        tags,
        summary,
        facts,
        ingredients,
        compareTable,
        bullets,
        followUps,
        sources: Array.isArray(sources) ? sources.slice(0, 3) : [],
        asOf: formatAsOfLabel(),
        thumbnail,
        images,
        links,
        caution: category === 'medicine'
            ? '※ 이 정보는 검색 자료를 정리한 참고용이며, 정확한 진단·복용은 의사·약사와 상담하세요.'
            : null,
        model: modelLabel
    };
}

module.exports = {
    SCHEMA_VERSION,
    PRIVATE_QUERY_RE,
    CATEGORY_META,
    detectKnowledgeCategory,
    extractCardSources,
    buildKnowledgePrompt,
    parseJsonSafe,
    sanitizeCardPayload
};
