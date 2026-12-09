import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    checkInsights,
    dropReason,
    insightConfidence,
    insightSystemPrompt,
    insightUserPrompt,
    numbersSupported,
    shouldRetry,
} from '../src/lib/analysis/insights.ts';
import { ruleBreaks } from '../src/lib/swaps/rules.ts';
import { allergensIn } from '../src/lib/analysis/foodGroups.ts';

const values = {
    'avg.protein_g': 42,
    'pct.protein_g': 84,
    'avg.kcal': 1150,
    'target.kcal': 1510,
    'days.complete': 18,
    'avg.iron_mg': 11,
};
const confidence = { 'avg.protein_g': 'medium', 'pct.protein_g': 'medium', 'avg.kcal': 'low', 'avg.iron_mg': 'low' };
const anyFood = () => true;
const ctx = (extra = {}) => ({ values, confidence, times: ['08:30'], foodAllowed: anyFood, ...extra });
const insight = (extra = {}) => ({
    section: 'protein',
    title: 'Protein is close to your target',
    text: 'You averaged 42 g of protein a day, 84% of your target, from your plan.',
    evidence: ['avg.protein_g', 'pct.protein_g'],
    action: 'Add a bowl of dal to 2 more meals a week.',
    foods: ['dal'],
    ...extra,
});

test('numbers in an insight must be summary values as the screen rounds them', () => {
    assert.equal(numbersSupported('You averaged 42 g of protein, 84% of your target.', values), true);
    assert.equal(numbersSupported('You averaged 45 g of protein.', values), false);
    assert.equal(numbersSupported('Calories averaged 1,150 kcal against 1,510 kcal.', values), true);
    assert.equal(numbersSupported('Calories averaged 1,200 kcal.', values), false);
    // Small counts without a unit are fine; with a unit they must be values.
    assert.equal(numbersSupported('Add protein to 2 meals over the next 7 days.', values), true);
    assert.equal(numbersSupported('Eat 5 g more protein.', values), false);
    assert.equal(numbersSupported('Over the next 10 days, add dal.', values), false);
    // Devanagari and Odia digits are read as numbers too.
    assert.equal(numbersSupported('आपने रोज़ ४२ ग्राम प्रोटीन खाया।', values), true);
    assert.equal(numbersSupported('आपने रोज़ ४५ ग्राम प्रोटीन खाया।', values), false);
    assert.equal(numbersSupported('ଆପଣ ୪୨ ଗ୍ରାମ ପ୍ରୋଟିନ ଖାଇଲେ।', values), true);
    // A meal time must be one the summary shows.
    assert.equal(numbersSupported('Breakfast is usually around 08:30.', values, ['08:30']), true);
    assert.equal(numbersSupported('Breakfast is usually around 09:15.', values, ['08:30']), false);
});

test('an insight is dropped for clinical words, deficit talk, thin evidence, numbers or foods', () => {
    assert.equal(dropReason(insight(), ctx()), null);
    assert.equal(dropReason(insight({ text: 'This may point to an iron deficiency.' }), ctx()), 'clinical');
    assert.equal(dropReason(insight({ text: 'Iron is low; consider supplements.' }), ctx()), 'clinical');
    assert.equal(dropReason(insight({ text: 'You are in a calorie deficit most days.' }), ctx()), 'deficit');
    assert.equal(dropReason(insight({ evidence: [] }), ctx()), 'evidence');
    assert.equal(dropReason(insight({ evidence: ['avg.zinc_mg'] }), ctx()), 'evidence');
    assert.equal(dropReason(insight({ text: 'You averaged 50 g of protein.' }), ctx()), 'number');
    assert.equal(dropReason(insight({ title: '', text: '' }), ctx()), 'empty');
    const noChicken = food => !/chicken/i.test(food);
    assert.equal(dropReason(insight({ foods: ['Chicken curry'], action: '' }), ctx({ foodAllowed: noChicken })), 'food');
    // A food named only in the action is caught as well.
    assert.equal(dropReason(insight({ foods: [], action: 'Try chicken curry on 2 days.' }), ctx({ foodAllowed: noChicken })), 'food');
    // "Low" and "below your target" are fine.
    assert.equal(dropReason(insight({ text: 'Protein was below your target: 84% of it, at 42 g a day.' }), ctx()), null);
});

test('the diet and allergy check used for suggestions', () => {
    const allowedFor = (diet, allergies) => food => ruleBreaks({ diet }, { name: food }).length === 0 && !allergensIn([food]).some(a => allergies.includes(a));
    const veg = allowedFor('vegetarian', ['peanuts']);
    assert.equal(veg('Paneer tikka'), true);
    assert.equal(veg('Egg bhurji'), false);
    assert.equal(veg('Peanut chikki'), false);
    assert.equal(veg('Chana chaat'), true);
    const vegan = allowedFor('vegan', []);
    assert.equal(vegan('Curd rice'), false);
    assert.equal(vegan('Rajma chawal'), true);
});

test('confidence is the lowest of the cited keys', () => {
    assert.equal(insightConfidence(['avg.protein_g', 'pct.protein_g'], confidence), 'medium');
    assert.equal(insightConfidence(['avg.protein_g', 'avg.kcal'], confidence), 'low');
    assert.equal(insightConfidence(['days.complete'], confidence), 'medium');
});

test('insights that pass are arranged: three actions first, then each section, within limits', () => {
    const raw = [
        insight({ section: 'actions', title: 'One' }),
        insight({ section: 'actions', title: 'Two' }),
        insight({ section: 'actions', title: 'Three' }),
        insight({ section: 'actions', title: 'Four' }),
        insight({ section: 'overall', title: 'Overall', evidence: ['avg.kcal'] }),
        insight({ section: 'overall', title: 'Second overall' }),
        insight({ section: 'micronutrients', title: 'Iron', text: 'Iron averaged 11 mg a day, an estimate.', evidence: ['avg.iron_mg'] }),
        insight({ section: 'madeup', title: 'Unknown section' }),
        insight({ section: 'protein', title: 'Bad number', text: 'You averaged 99 g.' }),
    ];
    const checked = checkInsights(raw, ctx());
    assert.deepEqual(checked.actions.map(a => a.title), ['One', 'Two', 'Three']);
    assert.deepEqual(checked.sections.overall.map(a => a.title), ['Overall']);
    assert.equal(checked.sections.overall[0].confidence, 'low');
    assert.equal(checked.sections.micronutrients[0].confidence, 'low');
    assert.equal(checked.sections.protein, undefined);
    assert.equal(checked.kept, 5);
    assert.deepEqual(checked.dropped.map(d => d.reason), ['empty', 'number']);
    assert.equal(shouldRetry(checked, raw.length), false);
});

test('a retry is asked for only when fewer than half pass', () => {
    const bad = insight({ text: 'You averaged 99 g.' });
    assert.equal(shouldRetry(checkInsights([insight(), bad, bad, bad], ctx()), 4), true);
    assert.equal(shouldRetry(checkInsights([insight(), insight({ section: 'overall' }), bad, bad], ctx()), 4), false);
    assert.equal(shouldRetry(checkInsights([], ctx()), 0), false);
});

test('the prompt carries the summary but no personal details', () => {
    const facts = {
        language: 'hi',
        values,
        confidence,
        names: { 'top.protein_g.1': 'Dal tadka' },
        targetSources: { kcal: 'worked_out', protein_g: 'typed', fiber_g: 'missing' },
        goal: 'maintain',
        diet: 'vegetarian',
        allergies: ['peanuts'],
        householdDishes: ['Dal tadka', 'Poha'],
        mealTimes: { breakfast: '08:30' },
    };
    const prompt = insightUserPrompt(facts);
    assert.match(prompt, /"avg\.protein_g":42/);
    assert.match(prompt, /Allergies: peanuts/);
    assert.match(prompt, /Dal tadka/);
    for (const personal of ['birth_year', 'height_cm', 'weight_kg', 'email', 'phone']) assert.doesNotMatch(prompt, new RegExp(personal));
    assert.match(insightUserPrompt(facts, ['number']), /could not be shown \(number\)/);
    assert.match(insightSystemPrompt('hi'), /Hindi/);
    assert.match(insightSystemPrompt('or'), /Odia/);
    assert.match(insightSystemPrompt('xx'), /English/);
});
