import { test } from 'node:test';
import assert from 'node:assert/strict';
import { householdDayFromPlan, householdDaysFromPlan, planDayId } from '../src/lib/planDays.ts';

const meal = (name, extra = {}) => ({
    item_name: name,
    calories: 265,
    is_vegetarian: true,
    prep_time_minutes: 60,
    ingredients: ['200 g rajma', '5 g salt'],
    cooking_instructions: ['Soak.', 'Cook.'],
    nutrients: { protein_g: 12, carbs_g: 45.4, fiber_g: 12.3, fat_g: 6.7 },
    translations: { hi: { item_name: 'राजमा' }, or: { item_name: 'ରାଜମା' } },
    ...extra,
});
const flat = { day: 1, breakfast_name: 'Poha', lunch_name: 'Rajma', dinner_name: 'Dal', breakfast_cal: 300, lunch_cal: 400, dinner_cal: 350 };

test('a names-and-calories day (what the AI saves) still loads', () => {
    const d = householdDayFromPlan(flat, true);
    assert.equal(d.id, '01');
    assert.equal(d.total_calories, 1050);
    assert.deepEqual(d.lunch, {
        item_name: 'Rajma', calories: 400, recipe_url: '', image_url: '', prep_time_minutes: 0,
        is_vegetarian: true, ingredients: [], cooking_instructions: [],
    });
});

test('full meals keep their ingredients, steps, nutrients, time and translations', () => {
    const d = householdDayFromPlan({ ...flat, lunch: meal('Rajma') }, true);
    assert.deepEqual(d.lunch.ingredients, ['200 g rajma', '5 g salt']);
    assert.deepEqual(d.lunch.cooking_instructions, ['Soak.', 'Cook.']);
    assert.deepEqual(d.lunch.nutrients, { protein_g: 12, fiber_g: 12.3, carbs_g: 45.4, fat_g: 6.7 });
    assert.equal(d.lunch.prep_time_minutes, 60);
    assert.deepEqual(d.lunch.translations, { hi: { item_name: 'राजमा' }, or: { item_name: 'ରାଜମା' } });
    assert.equal(d.lunch.calories, 400, 'the flat calories win when both are set');
});

test('a day with only full meals and an _id loads', () => {
    const d = householdDayFromPlan({ _id: '07', breakfast: meal('Idli'), lunch: meal('Rajma'), dinner: meal('Dal') }, true);
    assert.equal(d.id, '07');
    assert.equal(d.total_calories, 795);
    assert.equal(d.breakfast.item_name, 'Idli');
});

test('details are not attached to a different dish', () => {
    const d = householdDayFromPlan({ ...flat, lunch: meal('Paneer') }, true);
    assert.equal(d.lunch.item_name, 'Rajma');
    assert.deepEqual(d.lunch.ingredients, []);
    assert.equal(d.lunch.nutrients, undefined);
});

test('is_vegetarian follows the meal, then the diet', () => {
    assert.equal(householdDayFromPlan({ ...flat, lunch: meal('Rajma', { is_vegetarian: false }) }, true).lunch.is_vegetarian, false);
    assert.equal(householdDayFromPlan({ ...flat, lunch: meal('Rajma', { is_vegetarian: true }) }, false).lunch.is_vegetarian, true);
    assert.equal(householdDayFromPlan(flat, false).lunch.is_vegetarian, false);
});

test('bad values are dropped and nothing is undefined', () => {
    const d = householdDayFromPlan({ ...flat, lunch_cal: null, lunch: meal('Rajma', {
        calories: 'lots', ingredients: ['rice', 5, '  ', null], cooking_instructions: 'Cook', nutrients: { protein_g: 1 },
        prep_time_minutes: -4, translations: { hi: { item_name: 'राजमा', ingredients: [] }, xx1: { item_name: 'x' }, or: 'x' },
    }) }, true);
    assert.equal(d.lunch.calories, 0);
    assert.deepEqual(d.lunch.ingredients, ['rice']);
    assert.deepEqual(d.lunch.cooking_instructions, []);
    assert.equal('nutrients' in d.lunch, false);
    assert.equal(d.lunch.prep_time_minutes, 0);
    assert.deepEqual(d.lunch.translations, { hi: { item_name: 'राजमा' } });
    assert.equal(JSON.stringify(d), JSON.stringify(JSON.parse(JSON.stringify(d))));
});

test('translated lists are kept only when they cover every line', () => {
    const t = { hi: { item_name: 'राजमा', ingredients: ['राजमा', 'नमक'], cooking_instructions: ['एक'] } };
    const d = householdDayFromPlan({ ...flat, lunch: meal('Rajma', { translations: t }) }, true);
    assert.deepEqual(d.lunch.translations.hi, { item_name: 'राजमा', ingredients: ['राजमा', 'नमक'] });
});

test('day ids: numbers, text and _id work; anything else is skipped', () => {
    assert.equal(planDayId({ day: 1 }), '01');
    assert.equal(planDayId({ day: '31' }), '31');
    assert.equal(planDayId({ _id: '09' }), '09');
    for (const bad of [null, {}, 'x', { day: 0 }, { day: 32 }, { day: 1.5 }, { _id: 'abc' }, { _id: '2026-03-01' }]) assert.equal(planDayId(bad), null);
    assert.deepEqual(householdDaysFromPlan([flat, {}, null, { _id: '02' }], true).map(d => d.id), ['01', '02']);
    assert.deepEqual(householdDaysFromPlan(undefined, true), []);
    assert.equal(householdDaysFromPlan([{ _id: '02' }], true)[0].lunch.item_name, 'Not Set');
});
