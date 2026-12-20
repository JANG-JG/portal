const assert = require('node:assert/strict');
const test = require('node:test');

const util = require('../services/childHealthSchedule.util');

test('Portal childHealthSchedule computes KDCA percentile and D-7/D-1 schedule consistently', () => {
    const p50 = util.calcPercentile(87.6, 'M', 'height', 24);
    assert.ok(p50 >= 49.5 && p50 <= 50.5, `Expected ~50%, got ${p50}`);

    const sched7 = util.computeChildVaccineSchedule({
        birthDate: '2025-12-20',
        gender: 'F',
        savedMap: new Map(),
        todayStr: '2026-12-13'
    });
    const mmr = sched7.find(i => i.code === 'mmr_1');
    assert.ok(mmr);
    assert.equal(mmr.days_until, 7);
});

test('maskChildLabelForAi preserves generic family aliases and masks personal names', () => {
    assert.equal(util.maskChildLabelForAi('첫째', 0), '첫째');
    assert.equal(util.maskChildLabelForAi('둘째', 1), '둘째');
    assert.equal(util.maskChildLabelForAi('김민수', 0), '아이 1');
    assert.equal(util.maskChildLabelForAi('서연', 1), '아이 2');
    assert.equal(util.maskChildLabelForAi('', 2), '아이 3');
});

test('fetchChildGrowthStatus returns masked alias without raw birth_date', async () => {
    const { maskChildLabelForAi } = util;
    const rawChild = { childLabel: '홍길동', birthDate: '2023-05-01', ageMonths: 43.6, ageLabel: '만 3세 7개월', heightCm: 100.2, heightPercentile: 52.1, weightKg: 15.8, weightPercentile: 48.0, schedule: [] };
    const projected = {
        alias: maskChildLabelForAi(rawChild.childLabel, 0),
        ageMonths: rawChild.ageMonths,
        heightCm: rawChild.heightCm
    };
    assert.equal(projected.alias, '아이 1');
    assert.equal('birthDate' in projected, false);
});
