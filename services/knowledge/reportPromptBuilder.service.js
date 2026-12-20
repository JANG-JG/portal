/**
 * 📝 JG 포털 아침·주간 브리핑 동적 프롬프트 & 후처리 빌더 (reportPromptBuilder.service.js)
 * - 가족 공용 섹션(날씨·뉴스·가족 일정/나들이·위키)과 개인 섹션(건강/복약·자산·개인 일정·스크랩/메모) 분리
 * - 실제 데이터가 존재하는 섹션만 동적 포함하여 "(데이터 없음)" 메타 문구 원천 차단
 * - 담백한 핵심 비서 톤 (뻔한 인사말·원론적 조언 배제, 기사 요약문 기반 팩트 중심)
 * - [규칙 2] 100% 한국어 | [규칙 3] 500줄 이하 모듈화
 */

function formatKrw(amount) {
    const val = Math.round(Number(amount || 0));
    if (!Number.isFinite(val) || val <= 0) return '';
    const eok = Math.floor(val / 100000000);
    const man = Math.round((val % 100000000) / 10000);
    if (eok > 0 && man > 0) return `약 ${eok}억 ${man.toLocaleString('ko-KR')}만원`;
    if (eok > 0) return `약 ${eok}억원`;
    if (man > 0) return `약 ${man.toLocaleString('ko-KR')}만원`;
    return `${val.toLocaleString('ko-KR')}원`;
}

function stripThinkTags(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^[\s\S]*?<\/think>/i, '')
        .replace(/<think>[\s\S]*$/i, '')
        .trim();
}

/**
 * AI 출력 후처리: 빈 메타 문구·뻔한 끝인사·내용 없는 빈 섹션 헤더 정리
 */
function cleanReportMarkdown(raw) {
    const base = stripThinkTags(raw);
    if (!base) return '';
    const metaLineRe = /^\s*[-*•]?\s*\(?.*(데이터가?\s*(없|제공되지)|데이터에\s*(없|포함되어\s*있지)|생략합니다|정보가?\s*없|기록[은이가]?\s*없|알림\s*없음|일정\s*없음|내용\s*없음).*\)?\s*$/;
    const fillerGreetingRe = /^\s*(좋은\s*하루\s*보내세요|행복한\s*하루\s*되세요|건강한\s*한\s*주\s*보내세요|오늘도\s*파이팅).*$/;

    const filtered = base
        .split(/\r?\n/)
        .filter((line) => !metaLineRe.test(line) && !fillerGreetingRe.test(line));

    // 본문이 없는 빈 ### 섹션 제거
    const out = [];
    for (let i = 0; i < filtered.length; i += 1) {
        const cur = filtered[i];
        if (/^###\s+/.test(cur)) {
            let hasBody = false;
            for (let j = i + 1; j < filtered.length; j += 1) {
                const next = filtered[j].trim();
                if (!next) continue;
                if (/^###\s+/.test(next)) break;
                hasBody = true;
                break;
            }
            if (!hasBody) continue;
        }
        out.push(cur);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function formatNewsContext(news, limit = 5) {
    if (!Array.isArray(news) || !news.length) return [];
    const lines = ['[핵심 뉴스 원문]'];
    news.slice(0, limit).forEach((n, idx) => {
        const cat = n.category_name ? `[${n.category_name}] ` : '';
        const title = String(n.title || n.headline || '').replace(/\s+/g, ' ').trim();
        const media = n.media_name ? ` (${n.media_name})` : '';
        const sum = n.summary ? String(n.summary).replace(/\s+/g, ' ').trim().slice(0, 180) : '';
        if (!title) return;
        lines.push(`${idx + 1}. ${cat}${title}${media}`);
        if (sum) lines.push(`   요약: ${sum}`);
    });
    return lines.length > 1 ? lines : [];
}

function buildSharedContext(shared) {
    const lines = [];
    const { dateInfo, weatherSummary, news, familyCalendar, pastFamilyCalendar, outings, wikiSummary } = shared;
    const isWeekly = shared.reportType === 'weekly';
    lines.push(`[기준일] ${dateInfo.todayKst} (${dateInfo.dayLabel}요일) / 주차: ${dateInfo.weekKey}`);

    if (!isWeekly && weatherSummary) {
        lines.push(`\n[오늘 날씨]\n- ${weatherSummary}`);
    }

    const newsLines = formatNewsContext(news, isWeekly ? 6 : 5);
    if (newsLines.length) {
        lines.push(`\n${newsLines.join('\n')}`);
    }

    if (isWeekly && outings && (outings.visits?.length || outings.trips?.length)) {
        lines.push('\n[가족 나들이·여행]');
        (outings.visits || []).forEach((v) => {
            lines.push(`- 방문(${v.date}): ${v.place}${v.region ? ` (${v.region})` : ''}${v.comment ? ` - ${v.comment}` : ''}`);
        });
        (outings.trips || []).forEach((t) => {
            lines.push(`- 예정 여행(${t.startDate}~${t.endDate}): ${t.title} [${t.tripType}${t.region ? `, ${t.region}` : ''}]`);
        });
    }

    if (isWeekly && pastFamilyCalendar?.events?.length) {
        lines.push('\n[지난 7일 가족 일정]');
        pastFamilyCalendar.events.slice(0, 5).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim());
        });
    }

    if (familyCalendar?.events?.length) {
        lines.push(`\n[${isWeekly ? '다음 주 가족 일정' : '다가오는 가족 일정'}]`);
        familyCalendar.events.slice(0, 6).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.event_time ? ev.event_time.slice(0, 5) : ''} ${ev.title || ''}`.trim());
        });
    }

    if (isWeekly && wikiSummary?.recentDocs?.length) {
        lines.push('\n[최근 가족 위키 문서]');
        wikiSummary.recentDocs.slice(0, 4).forEach((d) => {
            lines.push(`- ${d.title || ''} (${d.category || '일반'})`);
        });
    }

    return lines.join('\n');
}

function buildPersonalContext(agg) {
    const lines = [];
    const {
        dateInfo, bloodToday, bloodWeekly, assetSummary,
        personalCalendar, pastPersonalCalendar, clips, memos
    } = agg;
    const isWeekly = agg.reportType === 'weekly';
    lines.push(`[기준일] ${dateInfo.todayKst} (${dateInfo.dayLabel}요일)`);

    if (!isWeekly && bloodToday && bloodToday.available) {
        const gradeStr = bloodToday.gradeLabel ? ` (${bloodToday.gradeLabel})` : '';
        const medStr = bloodToday.isTodayMedicationTaken ? '복용 완료' : '아직 미복용';
        const measured = bloodToday.measuredAt ? `, 측정시각 ${String(bloodToday.measuredAt).slice(0, 16)}` : '';
        lines.push(`\n[건강·복약]\n- 최근 혈압: ${bloodToday.systolic}/${bloodToday.diastolic}${gradeStr}${measured}\n- 오늘 약 복용: ${medStr}`);
    }

    if (isWeekly && bloodWeekly) {
        const bLines = [];
        if (bloodWeekly.measureCount > 0 || bloodWeekly.medDays > 0) {
            const bpStr = bloodWeekly.measureCount > 0
                ? `혈압 측정 ${bloodWeekly.measureCount}회 (평균 ${bloodWeekly.avgSys}/${bloodWeekly.avgDia}, 맥박 ${bloodWeekly.avgPulse || '-'})`
                : '혈압 측정 없음';
            bLines.push(`- 최근 7일: ${bpStr}, 약 복용 ${bloodWeekly.medDays}/7일`);
        }
        (bloodWeekly.upcomingHospitals || []).forEach((h) => {
            bLines.push(`- 예정 병원(${h.date}): ${h.name}${h.department ? ` (${h.department})` : ''}${h.target ? ` [${h.target}]` : ''}`);
        });
        (bloodWeekly.childFevers || []).forEach((f) => {
            bLines.push(`- 아이 체온(${f.childLabel}): 최근 7일 ${f.count}건${f.maxTemp ? `, 최고 ${f.maxTemp}℃` : ''}`);
        });
        (bloodWeekly.recentChildGrowth || []).forEach((g) => {
            const parts = [];
            if (g.heightCm) parts.push(`키 ${g.heightCm}cm${g.heightPercentile !== null ? `(${g.heightPercentile}백분위)` : ''}`);
            if (g.weightKg) parts.push(`몸무게 ${g.weightKg}kg${g.weightPercentile !== null ? `(${g.weightPercentile}백분위)` : ''}`);
            if (parts.length) bLines.push(`- 아이 성장(${g.alias}, ${g.measuredDate}): ${parts.join(', ')}`);
        });
        (bloodWeekly.childUpcomingVaccines || []).forEach((v) => {
            const dTxt = v.daysUntil === 0 ? 'D-Day' : (v.daysUntil > 0 ? `D-${v.daysUntil}` : `시작 ${Math.abs(v.daysUntil)}일 경과`);
            bLines.push(`- 임박 접종·검진(${v.alias}): ${v.title} (${v.targetDate}, ${dTxt})`);
        });
        if (bLines.length) lines.push(`\n[주간 건강·복약·병원]\n${bLines.join('\n')}`);
    }

    if (isWeekly && assetSummary && assetSummary.available && Number(assetSummary.totalValuationKrw || 0) > 0) {
        const totalStr = formatKrw(assetSummary.totalValuationKrw);
        const holdings = Array.isArray(assetSummary.topHoldings) ? assetSummary.topHoldings : [];
        const topStr = holdings.slice(0, 3)
            .map((h) => `${h.name}(${formatKrw(h.valuationKrw)}${h.profitRate && h.profitRate !== '-' ? `, ${h.profitRate}` : ''})`)
            .join(', ');
        lines.push(`\n[자산 현황]\n- 총 평가액: ${totalStr} (상위 보유 ${holdings.length}건 기준)${topStr ? `\n- 주요 종목: ${topStr}` : ''}`);
    }

    if (isWeekly && pastPersonalCalendar?.events?.length) {
        lines.push('\n[지난 7일 내 일정]');
        pastPersonalCalendar.events.slice(0, 5).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim());
        });
    }

    if (personalCalendar?.events?.length) {
        lines.push(`\n[${isWeekly ? '다가오는 내 일정' : '오늘·내일 내 일정'}]`);
        personalCalendar.events.slice(0, 6).forEach((ev) => {
            lines.push(`- ${ev.event_date || ''} ${ev.event_time ? ev.event_time.slice(0, 5) : ''} ${ev.title || ''}`.trim());
        });
    }

    if (isWeekly && Array.isArray(memos) && memos.length) {
        lines.push('\n[이번 주 내 메모]');
        memos.slice(0, 5).forEach((m) => {
            const label = m.title ? `${m.title}: ` : '';
            lines.push(`- ${label}${m.content}`);
        });
    }

    if (Array.isArray(clips) && clips.length) {
        lines.push(`\n[${isWeekly ? '이번 주 내 스크랩' : '어제 내 스크랩'}]`);
        clips.slice(0, 5).forEach((c, idx) => {
            const sum = c.ai_summary || c.snippet || '';
            lines.push(`${idx + 1}. [${c.ai_category || '스크랩'}] ${c.title}${sum ? ` - ${String(sum).slice(0, 100)}` : ''}`);
        });
    }

    return lines.join('\n');
}

function getSharedSectionsSpec(shared) {
    const isWeekly = shared.reportType === 'weekly';
    const sections = [];
    if (isWeekly) {
        if (shared.news?.length) {
            sections.push('### 📰 이번 주 핵심 뉴스 흐름\n- 제공된 기사 제목과 요약문만 근거로 핵심 이슈 3줄 정리 (추측·왜곡 금지)');
        }
        if (shared.outings?.visits?.length || shared.outings?.trips?.length || shared.pastFamilyCalendar?.events?.length || shared.familyCalendar?.events?.length) {
            sections.push('### 👨‍👩‍👧‍👦 가족 일정 · 나들이\n- 다녀온 나들이·지난 일정과 예정된 가족 일정/여행을 날짜와 함께 간결 정리');
        }
        if (shared.wikiSummary?.recentDocs?.length) {
            sections.push('### 📚 최근 가족 위키\n- 새로 등록/수정된 문서 제목 기준 1~2줄');
        }
    } else {
        if (shared.weatherSummary) {
            sections.push('### 🌤️ 오늘의 날씨 & 한 줄\n- 날씨 핵심과 오늘 주목할 포인트 1~2줄');
        }
        if (shared.news?.length) {
            sections.push('### 📰 오늘의 주요 뉴스\n- 제공된 기사 제목과 요약문만 근거로 핵심 3건 각 1줄 정리 (추측·왜곡 금지)');
        }
        if (shared.familyCalendar?.events?.length) {
            sections.push('### 📅 다가오는 가족 일정\n- 날짜·시간·일정명 간결 정리');
        }
    }
    return sections;
}

function getPersonalSectionsSpec(agg) {
    const isWeekly = agg.reportType === 'weekly';
    const sections = [];
    if (isWeekly) {
        if (agg.bloodWeekly && (agg.bloodWeekly.measureCount > 0 || agg.bloodWeekly.medDays > 0 || agg.bloodWeekly.upcomingHospitals?.length || agg.bloodWeekly.childFevers?.length || agg.bloodWeekly.childUpcomingVaccines?.length || agg.bloodWeekly.recentChildGrowth?.length)) {
            const parts = [];
            if (agg.bloodWeekly.measureCount > 0) parts.push('혈압 평균');
            if (agg.bloodWeekly.medDays > 0) parts.push('약 복용 일수');
            if (agg.bloodWeekly.childFevers?.length) parts.push('아이 체온');
            if (agg.bloodWeekly.recentChildGrowth?.length) parts.push('아이 성장 기록');
            if (agg.bloodWeekly.childUpcomingVaccines?.length) parts.push('예방접종·영유아 검진');
            if (agg.bloodWeekly.upcomingHospitals?.length) parts.push('예정 병원 일정');
            sections.push(`### 💚 주간 건강 · 복약\n- ${parts.join('·')}만 사실대로 간결 정리 (없는 항목은 언급 금지)`);
        }
        if (agg.assetSummary?.available && Number(agg.assetSummary.totalValuationKrw || 0) > 0) {
            sections.push('### 💰 자산 현황\n- 총 평가액과 상위 주요 종목을 숫자와 함께 1~2줄로 정리');
        }
        if (agg.personalCalendar?.events?.length || agg.pastPersonalCalendar?.events?.length) {
            sections.push('### 📅 내 일정 정리\n- 지난 주요 일정 및 다가오는 개인 일정 핵심만 정리');
        }
        if (agg.memos?.length || agg.clips?.length) {
            sections.push('### 📌 이번 주 메모 · 스크랩\n- 기록된 메모·스크랩의 실제 제목과 핵심 내용을 구체적으로 2~3줄 정리');
        }
        if (agg.bloodWeekly?.upcomingHospitals?.length || agg.personalCalendar?.events?.length || agg.outings?.trips?.length || (agg.bloodWeekly && agg.bloodWeekly.medDays < 7)) {
            sections.push('### ✅ 다음 주 체크리스트\n- 위 일정·병원·여행·복약 데이터를 근거로 바로 챙길 항목 2~4개 (원론적 조언 금지)');
        }
    } else {
        if (agg.bloodToday?.available) {
            sections.push('### 💚 내 건강 · 약 챙겨먹기\n- 최근 혈압 수치와 오늘 약 복용 여부 1줄 정리');
        }
        if (agg.personalCalendar?.events?.length) {
            sections.push('### 🗓️ 내 일정\n- 오늘·내일 개인 일정 날짜/시간/제목 정리');
        }
        if (agg.clips?.length) {
            sections.push('### 📌 어제 내 스크랩\n- 스크랩 제목과 핵심 내용 1~2줄');
        }
    }
    return sections;
}

const COMMON_TONE_RULES = [
    '규칙:',
    '1. 주어진 실제 데이터와 기사 요약문만 근거로 작성하세요. 원문에 없는 사실·입장·결과를 추측하거나 지어내지 마세요.',
    '2. 담백하고 친절한 비서 톤(한국어)으로 핵심 팩트만 정리하세요. 모든 문장과 목록 끝은 반드시 부드러운 존댓말(해요체: ~해요, ~예요, ~했어요, ~있어요)로 통일하고, 반말이나 평서체(~다, ~했다, ~이다, ~임, ~함)는 절대 쓰지 마세요.',
    '3. "좋은 하루 보내세요", "꾸준히 확인해 주세요", "(데이터 없음)", "생략합니다" 같은 뻔한 인사말·원론적 조언·메타 문구를 절대 쓰지 마세요.',
    '4. 아래 지정된 마크다운 섹션 제목만 사용하세요.'
];

function buildSharedReportPrompt(shared) {
    const isWeekly = shared.reportType === 'weekly';
    const sections = getSharedSectionsSpec(shared);
    const charLimit = isWeekly ? '450자 이내' : '320자 이내';
    return [
        `당신은 가족 포털의 핵심 브리핑 비서입니다. 가족 모두가 함께 보는 ${isWeekly ? '주간' : '아침'} 공용 브리핑을 ${charLimit}로 작성하세요.`,
        ...COMMON_TONE_RULES,
        '',
        '출력 형식:',
        ...sections,
        '',
        buildSharedContext(shared)
    ].join('\n');
}

function buildPersonalReportPrompt(agg) {
    const isWeekly = agg.reportType === 'weekly';
    const sections = getPersonalSectionsSpec(agg);
    if (!sections.length) return '';
    const charLimit = isWeekly ? '450자 이내' : '180자 이내';
    return [
        `당신은 개인 브리핑 비서입니다. 사용자의 ${isWeekly ? '주간' : '아침'} 개인 섹션만 ${charLimit}로 작성하세요.`,
        ...COMMON_TONE_RULES,
        '',
        '출력 형식:',
        ...sections,
        '',
        buildPersonalContext(agg)
    ].join('\n');
}

function buildFullReportPrompt(agg) {
    const isWeekly = agg.reportType === 'weekly';
    const sections = [...getSharedSectionsSpec(agg), ...getPersonalSectionsSpec(agg)];
    const charLimit = isWeekly ? '700~900자 이내' : '300~450자 이내';
    const personalCtx = buildPersonalContext(agg);
    const sharedCtx = buildSharedContext(agg);
    return [
        `당신은 가족 포털의 핵심 브리핑 비서입니다. ${isWeekly ? '주간 종합 브리핑' : '아침 1분 브리핑'}을 ${charLimit}로 작성하세요.`,
        ...COMMON_TONE_RULES,
        '',
        '출력 형식:',
        ...sections,
        '',
        sharedCtx,
        personalCtx.includes('\n\n') ? `\n${personalCtx}` : ''
    ].filter(Boolean).join('\n');
}

function buildSharedRuleFallback(shared) {
    const isWeekly = shared.reportType === 'weekly';
    const lines = [];
    if (!isWeekly && shared.weatherSummary) {
        lines.push(`### 🌤️ 오늘의 날씨\n- ${shared.weatherSummary}`);
    }
    if (shared.news?.length) {
        lines.push(`\n### 📰 ${isWeekly ? '이번 주 주요 뉴스' : '오늘의 주요 뉴스'}`);
        shared.news.slice(0, 3).forEach((n) => lines.push(`- ${n.title || n.headline}`));
    }
    if (isWeekly && (shared.outings?.visits?.length || shared.outings?.trips?.length)) {
        lines.push('\n### 👨‍👩‍👧‍👦 가족 나들이 · 여행');
        (shared.outings.visits || []).slice(0, 3).forEach((v) => lines.push(`- 방문(${v.date}): ${v.place}`));
        (shared.outings.trips || []).slice(0, 2).forEach((t) => lines.push(`- 예정 여행(${t.startDate}): ${t.title}`));
    }
    if (shared.familyCalendar?.events?.length) {
        lines.push('\n### 📅 다가오는 가족 일정');
        shared.familyCalendar.events.slice(0, 3).forEach((ev) => lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim()));
    }
    return lines.join('\n').trim() || '### 📰 주요 뉴스\n- 수집된 주요 기사가 아직 없습니다.';
}

function buildPersonalRuleFallback(agg) {
    const isWeekly = agg.reportType === 'weekly';
    const lines = [];
    if (!isWeekly && agg.bloodToday?.available) {
        lines.push(`### 💚 내 건강 · 약 챙겨먹기\n- 최근 혈압 ${agg.bloodToday.systolic}/${agg.bloodToday.diastolic}, 오늘 약 ${agg.bloodToday.isTodayMedicationTaken ? '복용 완료' : '아직 미복용'}`);
    }
    if (isWeekly && agg.bloodWeekly && (agg.bloodWeekly.measureCount > 0 || agg.bloodWeekly.medDays > 0)) {
        lines.push(`### 💚 주간 건강 · 복약\n- 혈압 측정 ${agg.bloodWeekly.measureCount}회${agg.bloodWeekly.avgSys ? ` (평균 ${agg.bloodWeekly.avgSys}/${agg.bloodWeekly.avgDia})` : ''}, 약 복용 ${agg.bloodWeekly.medDays}/7일`);
    }
    if (isWeekly && agg.assetSummary?.available && Number(agg.assetSummary.totalValuationKrw || 0) > 0) {
        lines.push(`\n### 💰 자산 현황\n- 총 평가액 ${formatKrw(agg.assetSummary.totalValuationKrw)}`);
    }
    if (agg.personalCalendar?.events?.length) {
        lines.push('\n### 🗓️ 내 일정');
        agg.personalCalendar.events.slice(0, 3).forEach((ev) => lines.push(`- ${ev.event_date || ''} ${ev.title || ''}`.trim()));
    }
    if (agg.memos?.length || agg.clips?.length) {
        lines.push('\n### 📌 내 메모 · 스크랩');
        (agg.memos || []).slice(0, 3).forEach((m) => lines.push(`- [메모] ${m.title || m.content}`));
        (agg.clips || []).slice(0, 3).forEach((c) => lines.push(`- [${c.ai_category || '스크랩'}] ${c.title}`));
    }
    return lines.join('\n').trim();
}

function buildRuleBasedFallback(agg) {
    return [buildSharedRuleFallback(agg), buildPersonalRuleFallback(agg)].filter(Boolean).join('\n\n');
}

module.exports = {
    formatKrw,
    stripThinkTags,
    cleanReportMarkdown,
    buildSharedReportPrompt,
    buildPersonalReportPrompt,
    buildFullReportPrompt,
    buildSharedRuleFallback,
    buildPersonalRuleFallback,
    buildRuleBasedFallback
};
