// Unit tests for plan snapshots and meal corrections (food analysis P0). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CORRECTION_DAYS,
    answersFor,
    buildCorrection,
    canCorrect,
    chipState,
    correctionDates,
    dishNutrition,
    isIsoDate,
    masterIndex,
    mealState,
    parseCorrectionInput,
    planSnapshot,
    readCorrection,
    readSnapshot,
    sameCorrection,
    snapshotDatesToSave,
} from '../src/lib/consumption/logic.ts';

const today = '2026-12-09';
const dish = (item_name, calories, nutrients) => ({ item_name, calories, ingredients: [], ...(nutrients ? { nutrients } : {}) });
const poha = dish('Poha', 300, { protein_g: 8, carbs_g: 50, fat_g: 9, fiber_g: 3 });
const master = masterIndex([
    { breakfast: dish('Rajma Chawal', 520, { protein_g: 18, carbs_g: 80, fat_g: 10, fiber_g: 12 }) },
    { lunch: dish('rajma  chawal', 999, { protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 }) },
    { dinner: dish('Aloo gobi', 250) },
]);

test('corrections are checked, and bad values refused', () => {
    assert.deepEqual(parseCorrectionInput({ date: today, slot: 'lunch', answer: 'half' }, today), { date: today, slot: 'lunch', answer: 'half' });
    assert.deepEqual(parseCorrectionInput({ date: '2026-12-01', slot: 'dinner', answer: null }, today), { date: '2026-12-01', slot: 'dinner', answer: null }, 'null clears');
    for (const bad of [
        { date: today, slot: 'snack', answer: 'ate' },
        { date: today, slot: 'lunch', answer: 'ate_twice' },
        { date: today, slot: 'lunch' },
        { date: today, slot: 'lunch', answer: 'clear' },
        { date: '2026-12-10', slot: 'lunch', answer: 'ate' },
        { date: '2026-02-31', slot: 'lunch', answer: 'ate' },
        { date: '09-12-2026', slot: 'lunch', answer: 'ate' },
        null,
        'ate',
        [today, 'lunch', 'ate'],
    ]) {
        assert.equal(parseCorrectionInput(bad, today), null, JSON.stringify(bad));
    }
});

test('the 14-day window: future dates refused, today allowed', () => {
    assert.equal(CORRECTION_DAYS, 14);
    assert.equal(canCorrect(today, today), true, 'today');
    assert.equal(canCorrect('2026-11-25', today), true, '14 days back');
    assert.equal(canCorrect('2026-11-24', today), false, '15 days back');
    assert.equal(canCorrect('2026-12-10', today), false, 'tomorrow');
    assert.equal(canCorrect('2026-12-9', today), false, 'not a full date');

    const dates = correctionDates(today);
    assert.equal(dates.length, 15);
    assert.equal(dates[0], today, 'newest first');
    assert.equal(dates[14], '2026-11-25');
    assert.deepEqual(correctionDates(today, '2026-12-07'), ['2026-12-09', '2026-12-08', '2026-12-07'], 'nothing before joining');
    assert.deepEqual(correctionDates('2026-03-01').slice(0, 3), ['2026-03-01', '2026-02-28', '2026-02-27'], 'across a month end');
});

test('dates must be real calendar dates', () => {
    assert.equal(isIsoDate('2028-02-29'), true);
    assert.equal(isIsoDate('2026-02-29'), false);
    assert.equal(isIsoDate('2026-13-01'), false);
    assert.equal(isIsoDate(20261209), false);
});

test('dishNutrition uses the dish own values, then the master menu for the same name, then calories only', () => {
    assert.deepEqual(dishNutrition(poha, master), { name: 'Poha', kcal: 300, protein_g: 8, carbs_g: 50, fat_g: 9, fiber_g: 3, source: 'dish' });

    // No values of its own: the master-menu dish with the same name (case and spacing ignored; the first one wins).
    assert.deepEqual(dishNutrition(dish(' rajma CHAWAL ', 480), master), { name: 'rajma CHAWAL', kcal: 480, protein_g: 18, carbs_g: 80, fat_g: 10, fiber_g: 12, source: 'master' });
    // Its own calories stay; the master's fill in only when it has none.
    assert.equal(dishNutrition(dish('Rajma chawal', 0), master).kcal, 520);

    // A master dish without nutrients isn't a source.
    assert.deepEqual(dishNutrition(dish('Aloo gobi', 260), master), { name: 'Aloo gobi', kcal: 260, source: 'dish' });
    // No master menu at all (decision 3 off), or no match: calories only.
    assert.deepEqual(dishNutrition(dish('Rajma chawal', 480)), { name: 'Rajma chawal', kcal: 480, source: 'dish' });

    // Missing values are left out, never 0.
    const bare = dishNutrition(dish('Upma', 0, { protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0 }));
    assert.deepEqual(bare, { name: 'Upma', source: 'dish' });
    assert.equal(Object.values(bare).includes(undefined), false, 'no undefined fields for Firestore');
    assert.deepEqual(dishNutrition(dish('Khichdi', 350, { protein_g: 12, carbs_g: 'lots', fat_g: -1 })), { name: 'Khichdi', kcal: 350, protein_g: 12, source: 'dish' });

    // Nothing planned.
    assert.equal(dishNutrition(dish('Not Set', 0), master), null);
    assert.equal(dishNutrition(dish('   ', 200), master), null);
    assert.equal(dishNutrition(undefined, master), null);
});

test('a snapshot copies the planned dishes and leaves unplanned slots out', () => {
    const snapshot = planSnapshot('2026-12-08', { breakfast: poha, lunch: dish('Rajma chawal', 500), dinner: dish('Not Set', 0) }, master);
    assert.deepEqual(snapshot, {
        date: '2026-12-08',
        breakfast: { name: 'Poha', kcal: 300, protein_g: 8, carbs_g: 50, fat_g: 9, fiber_g: 3, source: 'dish' },
        lunch: { name: 'Rajma chawal', kcal: 500, protein_g: 18, carbs_g: 80, fat_g: 10, fiber_g: 12, source: 'master' },
    });
    assert.deepEqual(planSnapshot('2026-12-08', null), { date: '2026-12-08' }, 'a day with nothing planned');
    assert.deepEqual(readSnapshot('2026-12-08', { ...snapshot, dinner: { name: 'Not Set' }, saved_at: 'x' }), snapshot, 'read back as written');
});

test('a snapshot is saved once, never for today, and catching up stops at 14 days', () => {
    const all = snapshotDatesToSave(today, []);
    assert.equal(all.length, 14);
    assert.equal(all[0], '2026-11-25', 'oldest first');
    assert.equal(all[13], '2026-12-08', 'yesterday is the newest');
    assert.equal(all.includes(today), false, 'today is not over');

    assert.deepEqual(snapshotDatesToSave(today, all), [], 'saved days are never saved again');
    assert.deepEqual(snapshotDatesToSave(today, all.filter(d => d !== '2026-12-01')), ['2026-12-01']);
    assert.deepEqual(snapshotDatesToSave(today, [], { since: '2026-12-07' }), ['2026-12-07', '2026-12-08'], 'none before the household started');
    assert.deepEqual(snapshotDatesToSave(today, [], { since: today }), []);
    assert.deepEqual(snapshotDatesToSave(today, [], { days: 2 }), ['2026-12-07', '2026-12-08']);
});

test('"Ate it" and "Ate half" need a planned dish and keep a copy of it', () => {
    const planned = dishNutrition(poha);
    assert.deepEqual(answersFor(planned), ['ate', 'half', 'skipped', 'elsewhere']);
    assert.deepEqual(answersFor(null), ['skipped', 'elsewhere']);
    assert.deepEqual(buildCorrection('half', planned), { answer: 'half', dish: planned });
    assert.equal(buildCorrection('ate', null), null);
    assert.deepEqual(buildCorrection('skipped', planned), { answer: 'skipped' }, 'a skip keeps no dish');
    assert.deepEqual(buildCorrection('elsewhere', null), { answer: 'elsewhere' });
});

test('saving the same correction twice changes nothing', () => {
    const planned = dishNutrition(poha);
    assert.equal(sameCorrection(buildCorrection('ate', planned), buildCorrection('ate', dishNutrition(poha))), true);
    assert.equal(sameCorrection(buildCorrection('ate', planned), buildCorrection('half', planned)), false);
    assert.equal(sameCorrection(buildCorrection('ate', planned), buildCorrection('ate', dishNutrition(dish('Poha', 320)))), false, 'a different dish');
    assert.equal(sameCorrection({ answer: 'skipped' }, { answer: 'skipped' }), true);
    assert.equal(sameCorrection(null, null), true, 'clearing nothing');
    assert.equal(sameCorrection({ answer: 'skipped' }, null), false, 'clearing a correction');
});

test('stored corrections are read defensively', () => {
    const planned = dishNutrition(poha);
    assert.deepEqual(readCorrection({ answer: 'ate', dish: planned, answered_at: 1 }), { answer: 'ate', dish: planned });
    assert.deepEqual(readCorrection({ answer: 'ate', dish: { name: '' } }), { answer: 'ate' }, 'a broken copy falls back to the snapshot');
    assert.deepEqual(readCorrection({ answer: 'skipped', dish: planned }), { answer: 'skipped' });
    assert.equal(readCorrection({ answer: 'maybe' }), null);
    assert.equal(readCorrection('ate'), null);
});

test('which state a meal is in: a correction always wins', () => {
    const planned = dishNutrition(poha);
    const past = { date: '2026-12-08', today, planned, skipping: false };
    assert.equal(mealState(past), 'from_plan', 'nobody corrected it: eaten as planned');
    assert.equal(mealState({ ...past, skipping: true }), 'skipped', 'marked Skipping');
    assert.equal(mealState({ ...past, skipping: true, correction: { answer: 'ate', dish: planned } }), 'ate', 'skipped, then ate after all');
    assert.equal(mealState({ ...past, correction: { answer: 'skipped' } }), 'skipped');
    assert.equal(mealState({ ...past, correction: { answer: 'elsewhere' } }), 'elsewhere');
    assert.equal(mealState({ ...past, planned: null }), 'unknown', 'nothing planned and no correction');
    assert.equal(mealState({ ...past, date: today }), 'planned', 'today is not over');
    assert.equal(mealState({ ...past, date: today, correction: { answer: 'half', dish: planned } }), 'half');
});

test('the brief example: Monday counts breakfast and lunch from the plan and dinner as skipped', () => {
    const monday = '2026-12-07';
    const states = [
        mealState({ date: monday, today, planned: dishNutrition(dish('Poha', 350)), skipping: false }),
        mealState({ date: monday, today, planned: dishNutrition(dish('Dal chawal', 600)), skipping: false }),
        mealState({ date: monday, today, planned: dishNutrition(dish('Roti sabzi', 500)), skipping: true }),
    ];
    assert.deepEqual(states, ['from_plan', 'from_plan', 'skipped']);
});

test('chips show the correction, or From plan / Skipping until there is one', () => {
    const planned = { name: 'Poha' };
    assert.equal(chipState({ planned, skipping: false, correction: null }), 'from_plan');
    assert.equal(chipState({ planned, skipping: true, correction: null }), 'skipping');
    assert.equal(chipState({ planned: null, skipping: false, correction: null }), 'not_set');
    assert.equal(chipState({ planned, skipping: true, correction: 'ate' }), 'ate');
});
