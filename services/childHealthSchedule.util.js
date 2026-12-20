// ==============================================================================
// 📈 포털 독립 아이 성장 백분위(KDCA 2017) & 예방접종·영유아 검진 일정 유틸
// - blood-pressure-app과 동일 기준을 유지하면서 레포 간 상대경로 의존성 제거
// - 테이블/컬럼 미존재 시에도 안전하게 빈 배열 반환 (배포 순서 무장애 보장)
// ==============================================================================

const LMS_TABLES = {
    M: {
        height: [
            [0, 1, 49.9, 0.038], [1, 1, 54.7, 0.036], [2, 1, 58.4, 0.035], [3, 1, 61.4, 0.034],
            [4, 1, 63.9, 0.034], [5, 1, 65.9, 0.033], [6, 1, 67.6, 0.033], [9, 1, 72.0, 0.033],
            [12, 1, 76.0, 0.033], [15, 1, 79.4, 0.034], [18, 1, 82.4, 0.035], [21, 1, 85.1, 0.036],
            [24, 1, 87.6, 0.037], [30, 1, 92.0, 0.038], [36, 1, 96.0, 0.039], [42, 1, 99.7, 0.040],
            [48, 1, 103.3, 0.040], [54, 1, 106.7, 0.041], [60, 1, 110.0, 0.041], [66, 1, 113.2, 0.042],
            [72, 1, 116.4, 0.042], [84, 1, 122.4, 0.043], [96, 1, 128.0, 0.043], [108, 1, 133.4, 0.044],
            [120, 1, 138.8, 0.045], [132, 1, 144.4, 0.046], [144, 1, 151.1, 0.047], [156, 1, 158.6, 0.046],
            [168, 1, 165.4, 0.042], [180, 1, 169.9, 0.039], [192, 1, 172.3, 0.037], [204, 1, 173.4, 0.036],
            [216, 1, 173.8, 0.035]
        ],
        weight: [
            [0, 0.35, 3.3, 0.146], [1, 0.23, 4.5, 0.134], [2, 0.14, 5.6, 0.124], [3, 0.07, 6.4, 0.118],
            [4, 0.01, 7.0, 0.114], [5, -0.04, 7.5, 0.112], [6, -0.09, 7.9, 0.110], [9, -0.20, 8.9, 0.108],
            [12, -0.26, 9.6, 0.108], [15, -0.29, 10.3, 0.109], [18, -0.31, 10.9, 0.110], [21, -0.33, 11.6, 0.112],
            [24, -0.35, 12.2, 0.114], [30, -0.38, 13.4, 0.119], [36, -0.42, 14.5, 0.124], [42, -0.47, 15.6, 0.130],
            [48, -0.52, 16.7, 0.136], [54, -0.57, 17.8, 0.142], [60, -0.62, 19.0, 0.149], [66, -0.67, 20.3, 0.156],
            [72, -0.71, 21.6, 0.163], [84, -0.76, 24.5, 0.175], [96, -0.78, 27.8, 0.186], [108, -0.76, 31.6, 0.194],
            [120, -0.72, 35.9, 0.199], [132, -0.67, 40.6, 0.198], [144, -0.62, 46.1, 0.192], [156, -0.58, 52.0, 0.182],
            [168, -0.56, 57.6, 0.172], [180, -0.55, 62.1, 0.163], [192, -0.55, 65.1, 0.158], [204, -0.55, 66.8, 0.155],
            [216, -0.55, 67.6, 0.153]
        ]
    },
    F: {
        height: [
            [0, 1, 49.1, 0.038], [1, 1, 53.7, 0.036], [2, 1, 57.1, 0.036], [3, 1, 59.8, 0.035],
            [4, 1, 62.1, 0.035], [5, 1, 64.0, 0.035], [6, 1, 65.7, 0.035], [9, 1, 70.1, 0.035],
            [12, 1, 74.3, 0.035], [15, 1, 77.9, 0.036], [18, 1, 81.0, 0.036], [21, 1, 83.8, 0.037],
            [24, 1, 86.4, 0.038], [30, 1, 90.8, 0.039], [36, 1, 94.9, 0.039], [42, 1, 98.7, 0.040],
            [48, 1, 102.3, 0.041], [54, 1, 105.7, 0.041], [60, 1, 109.0, 0.041], [66, 1, 112.2, 0.042],
            [72, 1, 115.3, 0.042], [84, 1, 121.2, 0.043], [96, 1, 126.9, 0.044], [108, 1, 132.7, 0.045],
            [120, 1, 139.0, 0.046], [132, 1, 145.6, 0.045], [144, 1, 151.6, 0.042], [156, 1, 155.8, 0.038],
            [168, 1, 158.2, 0.036], [180, 1, 159.5, 0.035], [192, 1, 160.2, 0.035], [204, 1, 160.6, 0.034],
            [216, 1, 160.8, 0.034]
        ],
        weight: [
            [0, 0.38, 3.2, 0.141], [1, 0.17, 4.2, 0.133], [2, 0.06, 5.1, 0.128], [3, -0.02, 5.8, 0.124],
            [4, -0.08, 6.4, 0.122], [5, -0.13, 6.9, 0.120], [6, -0.18, 7.3, 0.119], [9, -0.28, 8.2, 0.117],
            [12, -0.34, 8.9, 0.116], [15, -0.38, 9.6, 0.116], [18, -0.40, 10.2, 0.117], [21, -0.42, 10.9, 0.119],
            [24, -0.44, 11.5, 0.121], [30, -0.48, 12.7, 0.125], [36, -0.52, 13.9, 0.130], [42, -0.57, 15.0, 0.135],
            [48, -0.61, 16.1, 0.141], [54, -0.65, 17.2, 0.146], [60, -0.68, 18.4, 0.152], [66, -0.71, 19.6, 0.158],
            [72, -0.73, 20.9, 0.163], [84, -0.75, 23.8, 0.173], [96, -0.74, 27.0, 0.181], [108, -0.71, 30.8, 0.186],
            [120, -0.67, 35.1, 0.188], [132, -0.63, 39.9, 0.184], [144, -0.60, 44.5, 0.176], [156, -0.58, 48.2, 0.166],
            [168, -0.57, 50.8, 0.158], [180, -0.56, 52.3, 0.152], [192, -0.56, 53.0, 0.148], [204, -0.56, 53.4, 0.146],
            [216, -0.56, 53.6, 0.145]
        ]
    }
};

const SCHEDULE_ITEMS = [
    { code: 'chk_1', type: 'checkup', title: '영유아 건강검진 1차', ageLabel: '생후 14~35일', startDays: 14, endDays: 35 },
    { code: 'chk_2', type: 'checkup', title: '영유아 건강검진 2차', ageLabel: '생후 4~6개월', startMonths: 4, endMonths: 6 },
    { code: 'chk_3', type: 'checkup', title: '영유아 건강검진 3차', ageLabel: '생후 9~12개월', startMonths: 9, endMonths: 12 },
    { code: 'chk_4', type: 'checkup', title: '영유아 건강검진 4차', ageLabel: '생후 18~24개월', startMonths: 18, endMonths: 24 },
    { code: 'chk_5', type: 'checkup', title: '영유아 건강검진 5차', ageLabel: '생후 30~36개월', startMonths: 30, endMonths: 36 },
    { code: 'chk_6', type: 'checkup', title: '영유아 건강검진 6차', ageLabel: '생후 42~48개월', startMonths: 42, endMonths: 48 },
    { code: 'chk_7', type: 'checkup', title: '영유아 건강검진 7차', ageLabel: '생후 54~60개월', startMonths: 54, endMonths: 60 },
    { code: 'chk_8', type: 'checkup', title: '영유아 건강검진 8차', ageLabel: '생후 66~71개월', startMonths: 66, endMonths: 71 },
    { code: 'bcg_1', type: 'vaccine', title: 'BCG(결핵) 피내용', ageLabel: '생후 4주 이내', startDays: 0, endDays: 28 },
    { code: 'hepb_1', type: 'vaccine', title: 'B형간염 1차', ageLabel: '출생 직후', startDays: 0, endDays: 7 },
    { code: 'hepb_2', type: 'vaccine', title: 'B형간염 2차', ageLabel: '생후 1개월', startMonths: 1, endMonths: 2 },
    { code: 'dtap_1', type: 'vaccine', title: 'DTaP 1차', ageLabel: '생후 2개월', startMonths: 2, endMonths: 3 },
    { code: 'ipv_1', type: 'vaccine', title: '폴리오(IPV) 1차', ageLabel: '생후 2개월', startMonths: 2, endMonths: 3 },
    { code: 'hib_1', type: 'vaccine', title: 'Hib(뇌수막염) 1차', ageLabel: '생후 2개월', startMonths: 2, endMonths: 3 },
    { code: 'pcv_1', type: 'vaccine', title: '폐렴구균(PCV13·15·20) 1차', ageLabel: '생후 2개월', startMonths: 2, endMonths: 3 },
    { code: 'rota_1', type: 'vaccine', title: '로타바이러스 1차', ageLabel: '생후 2개월', startMonths: 2, endMonths: 3 },
    { code: 'dtap_2', type: 'vaccine', title: 'DTaP 2차', ageLabel: '생후 4개월', startMonths: 4, endMonths: 5 },
    { code: 'ipv_2', type: 'vaccine', title: '폴리오(IPV) 2차', ageLabel: '생후 4개월', startMonths: 4, endMonths: 5 },
    { code: 'hib_2', type: 'vaccine', title: 'Hib(뇌수막염) 2차', ageLabel: '생후 4개월', startMonths: 4, endMonths: 5 },
    { code: 'pcv_2', type: 'vaccine', title: '폐렴구균(PCV13·15·20) 2차', ageLabel: '생후 4개월', startMonths: 4, endMonths: 5 },
    { code: 'rota_2', type: 'vaccine', title: '로타바이러스 2차', ageLabel: '생후 4개월', startMonths: 4, endMonths: 5 },
    { code: 'hepb_3', type: 'vaccine', title: 'B형간염 3차', ageLabel: '생후 6개월', startMonths: 6, endMonths: 7 },
    { code: 'dtap_3', type: 'vaccine', title: 'DTaP 3차', ageLabel: '생후 6개월', startMonths: 6, endMonths: 7 },
    { code: 'ipv_3', type: 'vaccine', title: '폴리오(IPV) 3차', ageLabel: '생후 6개월', startMonths: 6, endMonths: 7 },
    { code: 'hib_3', type: 'vaccine', title: 'Hib(뇌수막염) 3차', ageLabel: '생후 6개월', startMonths: 6, endMonths: 7 },
    { code: 'pcv_3', type: 'vaccine', title: '폐렴구균(PCV13·15·20) 3차', ageLabel: '생후 6개월', startMonths: 6, endMonths: 7 },
    { code: 'mmr_1', type: 'vaccine', title: 'MMR 1차', ageLabel: '생후 12~15개월', startMonths: 12, endMonths: 15 },
    { code: 'var_1', type: 'vaccine', title: '수두 1차', ageLabel: '생후 12~15개월', startMonths: 12, endMonths: 15 },
    { code: 'hib_4', type: 'vaccine', title: 'Hib(뇌수막염) 4차', ageLabel: '생후 12~15개월', startMonths: 12, endMonths: 15 },
    { code: 'pcv_4', type: 'vaccine', title: '폐렴구균(PCV13·15·20) 4차', ageLabel: '생후 12~15개월', startMonths: 12, endMonths: 15 },
    { code: 'hepa_1', type: 'vaccine', title: 'A형간염 1차', ageLabel: '생후 12~23개월', startMonths: 12, endMonths: 23 },
    { code: 'je_1', type: 'vaccine', title: '일본뇌염 1·2차', ageLabel: '생후 12~23개월', startMonths: 12, endMonths: 23 },
    { code: 'dtap_4', type: 'vaccine', title: 'DTaP 4차', ageLabel: '생후 15~18개월', startMonths: 15, endMonths: 18 },
    { code: 'hepa_2', type: 'vaccine', title: 'A형간염 2차', ageLabel: '생후 18~29개월', startMonths: 18, endMonths: 29 },
    { code: 'je_3', type: 'vaccine', title: '일본뇌염 3차', ageLabel: '생후 24~35개월', startMonths: 24, endMonths: 35 },
    { code: 'dtap_5', type: 'vaccine', title: 'DTaP 5차', ageLabel: '만 4~6세', startMonths: 48, endMonths: 72 },
    { code: 'ipv_4', type: 'vaccine', title: '폴리오(IPV) 4차', ageLabel: '만 4~6세', startMonths: 48, endMonths: 72 },
    { code: 'mmr_2', type: 'vaccine', title: 'MMR 2차', ageLabel: '만 4~6세', startMonths: 48, endMonths: 72 },
    { code: 'je_4', type: 'vaccine', title: '일본뇌염 4차', ageLabel: '만 6세', startMonths: 72, endMonths: 83 },
    { code: 'tdap_6', type: 'vaccine', title: 'Tdap/Td 6차', ageLabel: '만 11~12세', startMonths: 132, endMonths: 155 },
    { code: 'je_5', type: 'vaccine', title: '일본뇌염 5차', ageLabel: '만 12세', startMonths: 144, endMonths: 155 },
    { code: 'hpv_1', type: 'vaccine', title: 'HPV(사람유두종바이러스) 1차', ageLabel: '만 12세 여아', startMonths: 144, endMonths: 155, genderOnly: 'F' }
];

const GENERIC_CHILD_LABELS = new Set(['첫째', '둘째', '셋째', '넷째', '막내', '아이', '아들', '딸']);

function parseUtcDate(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || '').trim().slice(0, 10));
    if (!m) return null;
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function addDays(d, days) {
    const n = new Date(d.getTime());
    n.setUTCDate(n.getUTCDate() + days);
    return n;
}

function addMonths(d, months) {
    const n = new Date(d.getTime());
    const day = n.getUTCDate();
    n.setUTCDate(1);
    n.setUTCMonth(n.getUTCMonth() + months);
    const last = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)).getUTCDate();
    n.setUTCDate(Math.min(day, last));
    return n;
}

function diffDays(fromStr, toStr) {
    const a = parseUtcDate(fromStr);
    const b = parseUtcDate(toStr);
    if (!a || !b) return null;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function getTodayKstStr() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
}

function calcAgeMonths(birthDateStr, targetDateStr) {
    const birth = parseUtcDate(birthDateStr);
    const target = parseUtcDate(targetDateStr);
    if (!birth || !target) return null;
    const days = (target.getTime() - birth.getTime()) / 86400000;
    if (days < -7) return null;
    return Math.max(0, Math.round((days / 30.4375) * 100) / 100);
}

function formatAgeLabel(ageMonths) {
    if (ageMonths === null || ageMonths === undefined || !Number.isFinite(Number(ageMonths))) return '';
    const m = Math.max(0, Math.floor(Number(ageMonths)));
    if (m < 24) return `생후 ${m}개월`;
    const years = Math.floor(m / 12);
    const rem = m % 12;
    return rem > 0 ? `만 ${years}세 ${rem}개월` : `만 ${years}세`;
}

function normCdf(z) {
    const sign = z < 0 ? -1 : 1;
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return 0.5 * (1 + sign * erf);
}

function calcPercentile(value, gender, metric, ageMonths) {
    const g = gender === 'F' ? 'F' : (gender === 'M' ? 'M' : null);
    if (!g || value === null || value === undefined || ageMonths === null) return null;
    const table = LMS_TABLES[g] && LMS_TABLES[g][metric];
    if (!table) return null;
    let lms = table[table.length - 1];
    if (ageMonths <= table[0][0]) lms = table[0];
    else {
        for (let i = 0; i < table.length - 1; i++) {
            if (ageMonths >= table[i][0] && ageMonths <= table[i + 1][0]) {
                const r = (ageMonths - table[i][0]) / (table[i + 1][0] - table[i][0]);
                lms = [
                    ageMonths,
                    table[i][1] + (table[i + 1][1] - table[i][1]) * r,
                    table[i][2] + (table[i + 1][2] - table[i][2]) * r,
                    table[i][3] + (table[i + 1][3] - table[i][3]) * r
                ];
                break;
            }
        }
    }
    const [, L, M, S] = lms;
    const v = Number(value);
    if (!Number.isFinite(v) || v <= 0) return null;
    const z = Math.abs(L) < 1e-6 ? Math.log(v / M) / S : (Math.pow(v / M, L) - 1) / (L * S);
    const pct = normCdf(z) * 100;
    return Math.min(99.9, Math.max(0.1, Math.round(pct * 10) / 10));
}

/**
 * [규칙 3.4] 외부 AI API 전송용 자녀 호칭 비식별화 (일반 호칭 외 실명 마스킹)
 */
function maskChildLabelForAi(label, index) {
    const clean = String(label || '').trim();
    if (!clean) return `아이 ${index + 1}`;
    if (GENERIC_CHILD_LABELS.has(clean)) return clean;
    return `아이 ${index + 1}`;
}

function computeChildVaccineSchedule({ birthDate, gender = '', savedMap = new Map(), todayStr = null }) {
    const base = parseUtcDate(birthDate);
    if (!base) return [];
    const today = todayStr || getTodayKstStr();
    const g = String(gender || '').toUpperCase();
    const out = [];

    for (const def of SCHEDULE_ITEMS) {
        if (def.genderOnly && g !== def.genderOnly) continue;
        const startObj = def.startDays !== undefined ? addDays(base, def.startDays) : addMonths(base, def.startMonths);
        const endObj = def.endDays !== undefined ? addDays(base, def.endDays) : addMonths(base, def.endMonths);
        const startDate = startObj.toISOString().slice(0, 10);
        const endDate = endObj.toISOString().slice(0, 10);
        const saved = savedMap.get(def.code);
        const status = (saved && ['pending', 'done', 'skipped'].includes(saved.status)) ? saved.status : 'pending';
        out.push({
            code: def.code,
            type: def.type,
            title: def.title,
            age_label: def.ageLabel,
            due_start_date: startDate,
            due_end_date: endDate,
            target_date: startDate,
            days_until: diffDays(today, startDate),
            days_until_end: diffDays(today, endDate),
            status,
            completed_date: saved ? String(saved.completed_date || '') : '',
            clinic_name: saved ? String(saved.clinic_name || '') : ''
        });
    }
    return out.sort((a, b) => a.due_start_date.localeCompare(b.due_start_date));
}

function dbAllSafe(healthDb, sql, params = []) {
    return new Promise((resolve) => {
        if (!healthDb) return resolve([]);
        healthDb.all(sql, params, (err, rows) => resolve(err || !Array.isArray(rows) ? [] : rows));
    });
}

async function loadAllChildrenGrowthAndSchedule(healthDb, todayStr = null) {
    const today = todayStr || getTodayKstStr();
    let profiles = await dbAllSafe(
        healthDb,
        `SELECT child_label, weight_kg, birth_date, gender FROM health_child_profiles ORDER BY child_label ASC`
    );
    if (!profiles.length) {
        profiles = await dbAllSafe(
            healthDb,
            `SELECT child_label, weight_kg FROM health_child_profiles ORDER BY child_label ASC`
        );
    }
    if (!profiles.length) return [];

    const [growthRows, vaccineRows] = await Promise.all([
        dbAllSafe(healthDb, `SELECT child_label, measured_date, height_cm, weight_kg, head_cm FROM health_child_growth_logs ORDER BY measured_date DESC, id DESC LIMIT 200`),
        dbAllSafe(healthDb, `SELECT child_label, item_code, status, completed_date, clinic_name FROM health_child_vaccines`)
    ]);

    return profiles.map((p) => {
        const label = p.child_label;
        const birthDate = String(p.birth_date || '');
        const gender = String(p.gender || '').toUpperCase();
        const ageMonths = birthDate ? calcAgeMonths(birthDate, today) : null;

        const myGrowth = growthRows.filter(g => g.child_label === label);
        const latestH = myGrowth.find(g => g.height_cm !== null && g.height_cm !== undefined) || null;
        const latestW = myGrowth.find(g => g.weight_kg !== null && g.weight_kg !== undefined) || null;
        const prevH = myGrowth.filter(g => g.height_cm !== null && g.height_cm !== undefined)[1] || null;
        const prevW = myGrowth.filter(g => g.weight_kg !== null && g.weight_kg !== undefined)[1] || null;

        const savedMap = new Map(vaccineRows.filter(v => v.child_label === label).map(v => [v.item_code, v]));
        const schedule = computeChildVaccineSchedule({ birthDate, gender, savedMap, todayStr: today });

        return {
            childLabel: label,
            birthDate,
            gender,
            ageMonths,
            ageLabel: formatAgeLabel(ageMonths),
            weightKg: latestW ? Number(latestW.weight_kg) : Number(p.weight_kg),
            heightCm: latestH ? Number(latestH.height_cm) : null,
            heightPercentile: (latestH && birthDate) ? calcPercentile(latestH.height_cm, gender, 'height', calcAgeMonths(birthDate, latestH.measured_date)) : null,
            weightPercentile: (latestW && birthDate) ? calcPercentile(latestW.weight_kg, gender, 'weight', calcAgeMonths(birthDate, latestW.measured_date)) : null,
            heightDelta: (latestH && prevH) ? Math.round((Number(latestH.height_cm) - Number(prevH.height_cm)) * 10) / 10 : null,
            weightDelta: (latestW && prevW) ? Math.round((Number(latestW.weight_kg) - Number(prevW.weight_kg)) * 10) / 10 : null,
            latestMeasuredDate: (latestH && latestH.measured_date) || (latestW && latestW.measured_date) || null,
            schedule
        };
    });
}

module.exports = {
    SCHEDULE_ITEMS,
    getTodayKstStr,
    calcAgeMonths,
    formatAgeLabel,
    calcPercentile,
    maskChildLabelForAi,
    computeChildVaccineSchedule,
    loadAllChildrenGrowthAndSchedule
};
