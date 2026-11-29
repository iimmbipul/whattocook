import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEAL_SLOTS, PLACEHOLDER_MEAL_NAME, dayTotalCalories, emptyMeal, isPlannedMeal, weekdayOf } from '../src/lib/mealSlots.ts';

test('a slot is planned only when it has a real dish name', () => {
    assert.equal(isPlannedMeal({ item_name: 'Poha', calories: 250 }), true);
    assert.equal(isPlannedMeal({ item_name: PLACEHOLDER_MEAL_NAME }), false);
    assert.equal(isPlannedMeal({ item_name: '  Not Set ' }), false);
    assert.equal(isPlannedMeal({ item_name: '   ' }), false);
    assert.equal(isPlannedMeal({ calories: 300 }), false);
    assert.equal(isPlannedMeal(null), false);
    assert.equal(isPlannedMeal('Poha'), false);
});

test('an empty slot has every field the meal card reads, and counts as unplanned', () => {
    const m = emptyMeal();
    assert.deepEqual(Object.keys(m).sort(), ['calories', 'image_url', 'ingredients', 'is_vegetarian', 'item_name', 'prep_time_minutes', 'recipe_url']);
    assert.deepEqual(m.ingredients, []);
    assert.equal(isPlannedMeal(m), false);
    assert.notEqual(emptyMeal().ingredients, emptyMeal().ingredients, 'each call returns fresh arrays');
    assert.deepEqual([...MEAL_SLOTS], ['breakfast', 'lunch', 'dinner']);
});

test('the day total adds up planned slots only', () => {
    assert.equal(dayTotalCalories({ breakfast: { item_name: 'Poha', calories: 250 }, lunch: emptyMeal(), dinner: { item_name: 'Dal', calories: 420.4 } }), 670);
    assert.equal(dayTotalCalories({ breakfast: { item_name: 'Not Set', calories: 999 } }), 0);
    assert.equal(dayTotalCalories({ breakfast: { item_name: 'Tea', calories: -5 }, lunch: { item_name: 'Rice', calories: Number.NaN } }), 0);
    assert.equal(dayTotalCalories(null), 0);
});

test('weekday of a date, and "Unknown" for monthly template days', () => {
    assert.equal(weekdayOf('2026-11-29'), 'Sunday');
    assert.equal(weekdayOf('2026-12-01'), 'Tuesday');
    assert.equal(weekdayOf('07'), 'Unknown');
    assert.equal(weekdayOf('2026-13-45'), 'Unknown');
});
