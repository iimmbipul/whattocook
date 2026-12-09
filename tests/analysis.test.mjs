import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analysisRange, previousRange, parseExclusions, dayStatus, analysisKeySource, datesOf } from '../src/lib/analysis/period.ts';
import { periodNutrition, comparePeriods, proteinConsistency, withMasterValues, masterValuesIndex, confidenceFor } from '../src/lib/analysis/nutrition.ts';
import { targetsFor } from '../src/lib/analysis/targets.ts';
import { foodGroups, qualityScore, allergensIn } from '../src/lib/analysis/foodGroups.ts';

const dish = (name, kcal, protein_g) => ({ name, kcal, ...(protein_g === undefined ? {} : { protein_g }) });
const meal = (slot, state, d = null, extra = {}) => ({ slot, state, dish: d, ...extra });
const day = (date, meals, status = 'eligible') => ({ date, status, meals });

function briefExample(tuesdayLunch) {
    return periodNutrition([
        day('2026-12-07', [
            meal('breakfast', 'from_plan', dish('Poha', 350)),
            meal('lunch', 'from_plan', dish('Rajma chawal', 600)),
            meal('dinner', 'skipped', dish('Roti sabzi', 550)),
        ]),
        day('2026-12-08', [
            meal('breakfast', 'from_plan', dish('Idli', 300)),
            tuesdayLunch,
            meal('dinner', 'from_plan', dish('Dal rice', 550)),
        ]),
        day('2026-12-09', [], 'excluded'),
    ]);
}

test("the brief's example: 950 kcal a day over 1 complete day", () => {
    const r = briefExample(meal('lunch', 'elsewhere', null, { corrected: true }));
    assert.deepEqual(r.averages.kcal, { value: 950, days: 1, enough: false });
    assert.deepEqual(r.mealAverages.dinner.kcal, { value: 550, meals: 1 });
    assert.equal(r.totals.kcal, 1800);
    assert.deepEqual(r.coverage.days, { selected: 3, excluded: 1, beforeJoin: 0, eligible: 2, complete: 1, incomplete: 1, allSkipped: 0 });
    assert.equal(r.coverage.meals.fromPlan, 4);
    assert.equal(r.coverage.meals.elsewhere, 1);
    assert.equal(r.coverage.meals.skipped, 1);
});

test('uncorrected lunch counts as planned: 1,150 kcal a day over 2 days', () => {
    const r = briefExample(meal('lunch', 'from_plan', dish('Chole rice', 500)));
    assert.deepEqual(r.averages.kcal, { value: 1150, days: 2, enough: false });
});

test('skipped meals add nothing and are never a 0 kcal meal; all-skipped days have no total', () => {
    const r = periodNutrition([
        day('2026-12-01', [meal('dinner', 'from_plan', dish('A', 550))]),
        day('2026-12-02', [meal('dinner', 'skipped', dish('A', 550))]),
    ]);
    assert.deepEqual(r.mealAverages.dinner.kcal, { value: 550, meals: 1 });
    assert.equal(r.averages.kcal.days, 1);
    assert.equal(r.coverage.days.allSkipped, 1);
    assert.equal(r.daily.kcal[1].value, null);
    assert.equal(r.daily.kcal[1].status, 'all_skipped');
});

test('ate half adds half; a missing nutrient leaves only that average', () => {
    const r = periodNutrition([
        day('2026-12-01', [meal('lunch', 'half', dish('A', 600, 20))]),
        day('2026-12-02', [meal('lunch', 'ate', dish('B', 400))]),
    ]);
    assert.equal(r.days[0].totals.kcal, 300);
    assert.equal(r.days[0].totals.protein_g, 10);
    assert.equal(r.averages.kcal.days, 2);
    assert.equal(r.averages.protein_g.days, 1);
});

test('unknown meals make the day incomplete; days before joining are counted on their own', () => {
    const r = periodNutrition([
        day('2026-12-01', [meal('breakfast', 'unknown'), meal('lunch', 'from_plan', dish('A', 500))]),
        day('2026-11-30', [], 'before_join'),
    ]);
    assert.equal(r.coverage.days.incomplete, 1);
    assert.equal(r.coverage.days.beforeJoin, 1);
    assert.equal(r.coverage.meals.unknown, 1);
    assert.equal(r.averages.kcal.days, 0);
    assert.equal(r.totals.kcal, 500);
});

test('averages need 3 days; confidence turns medium at 7 days and 70% coverage, never high', () => {
    assert.equal(confidenceFor('kcal', 2, 10, 10), null);
    assert.equal(confidenceFor('kcal', 3, 10, 10), 'low');
    assert.equal(confidenceFor('kcal', 7, 7, 10), 'medium');
    assert.equal(confidenceFor('kcal', 7, 6, 10), 'low');
    assert.equal(confidenceFor('iron_mg', 30, 10, 10), 'low');
});

test('comparison and protein consistency', () => {
    const week = (from, kcal, protein) =>
        datesOf({ from, to: from, days: 3 }).map(date => day(date, [meal('lunch', 'from_plan', dish('A', kcal, protein))]));
    const now = periodNutrition(week('2026-12-05', 600, 30));
    const before = periodNutrition(week('2026-12-02', 500, 10));
    const c = comparePeriods(now, before);
    assert.equal(c.averages.kcal.change, 100);
    assert.equal(c.nothingEarlier, false);
    assert.deepEqual(proteinConsistency(now, 30), { reached: 3, days: 3 });
    assert.equal(proteinConsistency(now, null), null);
});

test('master values fill only what a dish lacks', () => {
    const master = masterValuesIndex([{ lunch: { item_name: 'Rajma chawal', calories: 500, nutrients: { protein_g: 18, carbs_g: 80, fat_g: 10, fiber_g: 12 }, micronutrients: { iron_mg: 4 } } }]);
    const filled = withMasterValues({ name: 'rajma  CHAWAL', kcal: 450 }, master.index);
    assert.equal(filled.kcal, 450);
    assert.equal(filled.protein_g, 18);
    assert.equal(filled.iron_mg, 4);
    assert.match(master.version, /^[0-9a-f]{8}$/);
});

test('periods: last 7 days on 9 Dec is 2 to 8 Dec; over 90 days refused; previous period', () => {
    assert.deepEqual(analysisRange({ days: 7 }, '2026-12-09'), { from: '2026-12-02', to: '2026-12-08', days: 7 });
    assert.equal(analysisRange({ from: '2026-08-01', to: '2026-12-08' }, '2026-12-09'), null);
    assert.equal(analysisRange({ from: '2026-12-01', to: '2026-12-09' }, '2026-12-09'), null);
    assert.deepEqual(previousRange({ from: '2026-12-02', to: '2026-12-08', days: 7 }), { from: '2026-11-25', to: '2026-12-01', days: 7 });
});

test('a 30-day range with four Sundays left out has 26 eligible days', () => {
    const range = analysisRange({ days: 30 }, '2026-12-09');
    const ex = parseExclusions({ weekdays: [0] });
    assert.equal(datesOf(range).filter(d => dayStatus(d, ex) === 'eligible').length, 26);
});

test('cache key changes with version, period, left-out days and master values only', () => {
    const base = { range: { from: '2026-12-02', to: '2026-12-08', days: 7 }, exclusions: { weekdays: [], dates: [] }, version: 1, masterVersion: 'a' };
    const key = analysisKeySource(base);
    assert.equal(analysisKeySource({ ...base }), key);
    assert.notEqual(analysisKeySource({ ...base, version: 2 }), key);
    assert.notEqual(analysisKeySource({ ...base, exclusions: { weekdays: [0], dates: [] } }), key);
    assert.notEqual(analysisKeySource({ ...base, masterVersion: 'b' }), key);
    assert.notEqual(analysisKeySource({ ...base, analysisVersion: 99 }), key);
});

test('targets: worked examples, floor, missing inputs, typed wins, under 18', () => {
    const p = { birth_year: 1990, height_cm: 160, weight_kg: 60, activity: 'sitting', goal: 'maintain' };
    const f = targetsFor({ ...p, sex: 'female' }, {}, 2026).byKey;
    assert.equal(f.kcal.value, 1510);
    assert.equal(f.protein_g.value, 50);
    assert.equal(f.fat_g.value, 42);
    assert.equal(f.fiber_g.value, 23);
    assert.equal(f.carbs_g.value, 233);
    assert.equal(targetsFor({ ...p, sex: 'male' }, {}, 2026).byKey.kcal.value, 1710);
    const u = targetsFor(p, {}, 2026).byKey.kcal;
    assert.equal(u.value, 1610);
    assert.equal(u.approximate, true);
    assert.equal(targetsFor({ ...p, weight_kg: 70, goal: 'muscle' }, {}, 2026).byKey.protein_g.value, 112);
    assert.equal(targetsFor({ ...p, weight_kg: 70, goal: 'lose' }, {}, 2026).byKey.protein_g.value, 84);
    const floor = targetsFor({ birth_year: 1940, height_cm: 150, weight_kg: 40, activity: 'sitting', goal: 'lose', sex: 'female' }, {}, 2026);
    assert.equal(floor.byKey.kcal.value, 1200);
    const noWeight = targetsFor({ ...p, weight_kg: undefined }, {}, 2026).byKey.protein_g;
    assert.equal(noWeight.value, null);
    assert.deepEqual(noWeight.needs, ['weight_kg']);
    const typed = targetsFor(p, { kcal: 2000 }, 2026).byKey.kcal;
    assert.deepEqual([typed.value, typed.source], [2000, 'typed']);
    const child = targetsFor({ ...p, birth_year: 2015 }, {}, 2026);
    assert.equal(child.under18, true);
    assert.equal(child.byKey.kcal.value, null);
});

test('food groups and the plate score', () => {
    assert.equal(qualityScore([{ name: 'Aloo paratha with curd' }]).score, 70);
    assert.deepEqual(foodGroups('Palak paneer').groups.filter(g => ['vegetable', 'protein'].includes(g)), ['vegetable', 'protein']);
    assert.ok(foodGroups('Rajma chawal').groups.includes('protein'));
    assert.ok(foodGroups('Chicken curry').groups.includes('protein'));
    assert.ok(foodGroups('Idli sambar').groups.includes('protein'));
    assert.equal(foodGroups('Poha').known, true);
    assert.equal(foodGroups("Chef's special").known, false);
    assert.ok(!foodGroups('Aloo sabzi').groups.includes('vegetable'));
    assert.ok(foodGroups('Aloo gobi').groups.includes('vegetable'));
});

test('allergens: plant milks keep their plant', () => {
    assert.deepEqual(allergensIn(['Peanut butter toast']), ['peanuts', 'gluten']);
    assert.deepEqual(allergensIn(['Almond milk']), ['tree_nuts']);
    assert.deepEqual(allergensIn(['Coconut milk curry']), []);
    assert.deepEqual(allergensIn(['Paneer tikka']), ['dairy']);
});

test('summary: rounded values, targets, denominators and the evidence map', async () => {
    const { buildSummary } = await import('../src/lib/analysis/summary.ts');
    const { MINIMUM } = await import('../src/lib/analysis/nutrition.ts');
    const range = { from: '2026-12-02', to: '2026-12-08', days: 7 };
    const inputs = datesOf(range).map(date => day(date, [
        meal('breakfast', 'from_plan', { name: 'Poha', kcal: 352, protein_g: 12.4 }),
        meal('lunch', 'from_plan', { name: 'Rajma chawal', kcal: 601, protein_g: 20.2 }),
        meal('dinner', 'skipped', { name: 'Dal rice', kcal: 550, protein_g: 15 }),
    ]));
    const current = periodNutrition(inputs);
    const previous = periodNutrition([]);
    const targets = targetsFor({ birth_year: 1990, height_cm: 160, weight_kg: 60, activity: 'sitting', goal: 'maintain', sex: 'female' }, {}, 2026);
    const build = t => buildSummary({
        range, previousRange: previousRange(range), exclusions: { weekdays: [], dates: [] }, current, previous,
        comparison: comparePeriods(current, previous), targets: t, proteinConsistency: proteinConsistency(current, t?.byKey.protein_g.value),
        quality: qualityScore([{ name: 'Poha' }, { name: 'Rajma chawal' }]), minimum: MINIMUM,
    });
    const s = build(targets);
    assert.equal(s.nutrients.kcal.average, 950);
    assert.equal(s.nutrients.kcal.days, 7);
    assert.equal(s.nutrients.protein_g.average, 33);
    assert.equal(s.nutrients.kcal.percent, 63);
    assert.equal(s.nutrients.kcal.difference, -560);
    assert.equal(s.values['avg.kcal'], 950);
    assert.equal(s.values['pct.kcal'], 63);
    assert.equal(s.confidence['avg.kcal'], 'medium');
    assert.equal(s.values['avg.iron_mg'], undefined);
    assert.equal(s.nutrients.iron_mg.tracked, false);
    assert.equal(s.coverage.basis.skipped, 7);
    assert.equal(s.patterns.breakfastSkip.percent, 0);
    assert.equal(s.comparison.nothingEarlier, true);
    assert.equal(s.nutrients.kcal.previous.comparable, false);
    assert.deepEqual(s.proteinConsistency, { reached: 0, days: 7, percent: 0 });
    assert.equal(s.insights.ready, true);
    const hidden = build(null);
    assert.equal(hidden.targets, 'hidden');
    assert.equal(hidden.nutrients.kcal.target, null);
    assert.equal(hidden.values['target.kcal'], undefined);
    assert.equal(hidden.values['pct.kcal'], undefined);
});
