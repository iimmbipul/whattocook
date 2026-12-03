import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asMonthlyDay, changesForDate, chefsOf, isMonthlyDayId, mergeDays, upcomingDates } from '../src/lib/mealDays.ts';

const dish = item_name => ({ item_name });

test('monthly days and dates are told apart by their ID', () => {
    for (const id of ['1', '09', '31']) assert.equal(isMonthlyDayId(id), true);
    for (const id of ['2026-12-09', '', '123', 'x']) assert.equal(isMonthlyDayId(id), false);
});

test('a monthly day drops what belongs to one date and keeps dishes and chefs', () => {
    const stored = {
        lunch: dish('Dal'), attendance: { u: { lunch: false } }, guests: { u: { lunch: 2 } }, calendarEvents: {},
        responsibility: { breakfastLunchId: 'a', dinnerId: 'b', dinnerOriginalId: 'c', breakfastLunchOriginalId: 'd' },
    };
    assert.deepEqual(asMonthlyDay(stored), { lunch: dish('Dal'), responsibility: { breakfastLunchId: 'a', dinnerId: 'b' } });
    assert.equal(stored.attendance.u.lunch, false, 'the stored day is not changed');
    assert.equal(stored.responsibility.dinnerOriginalId, 'c');
    assert.deepEqual(asMonthlyDay({ responsibility: null }), { responsibility: null });
});

test('chefs of a day', () => {
    assert.deepEqual(chefsOf({ responsibility: { breakfastLunchId: 'a', dinnerId: null, dinnerOriginalId: 'x' } }), { breakfastLunchId: 'a' });
    assert.equal(chefsOf({ responsibility: { dinnerId: '' } }), null);
    assert.equal(chefsOf({}), null);
    assert.equal(chefsOf(undefined), null);
});

test('household days replace template days, however the day is written', () => {
    const t = id => ({ id, from: 'template' }), h = id => ({ id, from: 'house' });
    const days = mergeDays([t('09'), t('10'), t('8')], [h('9'), h('2026-12-09'), h('08'), h('8')]);
    assert.deepEqual([...days.keys()].sort(), ['08', '09', '10', '2026-12-09']);
    assert.deepEqual(days.get('09'), h('9'));
    assert.deepEqual(days.get('08'), h('08'), 'the padded day wins, as when a date is looked up');
    assert.deepEqual(days.get('10'), t('10'));
});

test('upcoming dates of a day', () => {
    assert.deepEqual(upcomingDates('08', '2026-12-03', 2), ['2026-12-08', '2027-01-08', '2027-02-08']);
    assert.deepEqual(upcomingDates('02', '2026-12-03', 1), ['2027-01-02'], 'past dates are left out');
    assert.deepEqual(upcomingDates('3', '2026-12-03', 0), ['2026-12-03'], 'today counts');
    assert.deepEqual(upcomingDates('31', '2027-01-01', 3), ['2027-01-31', '2027-03-31'], 'short months have no 31st');
    assert.equal(upcomingDates('08', '2026-12-03').length, 13);
    for (const bad of ['0', '32', '2026-12-08', 'x']) assert.deepEqual(upcomingDates(bad, '2026-12-03'), []);
});

test('an every-month change reaches dates without a dish of their own', () => {
    const changes = { dinner: dish('Pasta') }, monthly = { lunch: dish('Rice'), dinner: dish('Dal') };
    assert.deepEqual(changesForDate(changes, monthly, { dinner: dish(' dal ') }), changes, 'still the old dish');
    assert.deepEqual(changesForDate(changes, monthly, { dinner: dish('Not Set') }), changes, 'nothing planned');
    assert.deepEqual(changesForDate(changes, monthly, {}), changes);
    assert.deepEqual(changesForDate(changes, monthly, { dinner: dish('Pizza') }), {}, 'a dish chosen for that date stays');
    assert.deepEqual(changesForDate(changes, null, { dinner: dish('Pizza') }), {});
    assert.deepEqual(changesForDate({ total_calories: 5, ...changes }, monthly, { dinner: dish('Dal') }), changes, 'only dishes are carried over');
});
