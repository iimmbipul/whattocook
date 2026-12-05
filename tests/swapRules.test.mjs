import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    animalProductsIn,
    checkRecipe,
    cleanNames,
    cleanSuggestions,
    deriveBaseDiet,
    dishDiet,
    dishKey,
    findAnimalProducts,
    fitsRules,
    ruleBreaks,
    ruledOut,
} from '../src/lib/swaps/rules.ts';
import {
    SUGGESTIONS_TO_ASK,
    SWAP_TABS,
    proteinTarget,
    recipeRulesPrompt,
    swapSystemPrompt,
    swapUserPrompt,
} from '../src/lib/swaps/prompts.ts';

const vegan = { diet: 'vegan' };
const vegetarian = { diet: 'vegetarian' };
const eggetarian = { diet: 'eggetarian' };
const nonVeg = { diet: 'non-veg' };

test('a vegan home never gets dairy, egg, meat or fish, in the name, the ingredients or only the label', () => {
    for (const word of ['Paneer', 'Ghee', 'Curd', 'Dahi', 'Butter', 'Egg', 'Anda', 'Chicken', 'Fish', 'Honey', 'Khoya']) {
        assert.equal(fitsRules(vegan, { name: `${word} masala` }), false, `${word} in the name`);
        assert.equal(fitsRules(vegan, { name: 'Masala rice', ingredients: ['rice', word.toLowerCase()] }), false, `${word} in the ingredients`);
    }
    for (const tag of ['meat', 'fish', 'egg', 'dairy', 'honey']) {
        assert.equal(fitsRules(vegan, { name: 'Masala rice', contains: [tag] }), false, `labelled ${tag}`);
    }
    assert.deepEqual(ruleBreaks(vegan, { name: 'Paneer tikka', contains: [] }), ['dairy']);
});

test('plant versions and look-alike names are not mistaken for animal products', () => {
    for (const name of [
        'Tofu bhurji', 'Soya keema pav', 'Coconut milk vegetable stew', 'Peanut butter banana toast',
        'Vegan curd rice', 'Cashew cream pasta', 'Brinjal (egg-plant) bharta',
        'Bathua (lamb’s quarters) paratha', 'Custard apple smoothie', 'Butter beans sundal',
    ]) {
        assert.deepEqual(ruleBreaks(vegan, { name }), [], name);
    }
    // A dish whose own name means dairy stays out: the word list can't tell how it was made.
    assert.deepEqual(ruleBreaks(vegan, { name: 'Almond milk kheer' }), ['dairy']);
    assert.deepEqual(ruleBreaks(vegan, { name: 'Cashew cream malai kofta' }), ['dairy']);
    assert.deepEqual(findAnimalProducts(['Kadhi patta', 'mustard seeds']), []);
    assert.deepEqual(findAnimalProducts(['Poha (no ghee)']), []);
    // A phrase can't run from one ingredient into the next.
    assert.deepEqual(findAnimalProducts(['grated coconut', 'milk']), ['dairy']);
});

test('vegetarian allows dairy but no egg, meat or fish; eggetarian allows egg', () => {
    assert.equal(fitsRules(vegetarian, { name: 'Paneer bhurji', ingredients: ['paneer', 'ghee'] }), true);
    for (const name of ['Egg bhurji', 'Anda curry', 'Mayonnaise sandwich', 'Chicken biryani', 'Macher jhol', 'Prawn malai curry']) {
        assert.equal(fitsRules(vegetarian, { name }), false, name);
    }
    assert.equal(fitsRules(vegetarian, { name: 'Eggless banana bread' }), true);
    assert.equal(fitsRules(vegetarian, { name: 'Veg mayonnaise sandwich' }), true);
    assert.equal(fitsRules(eggetarian, { name: 'Egg bhurji' }), true);
    assert.equal(fitsRules(eggetarian, { name: 'Mutton rogan josh' }), false);
    assert.equal(fitsRules(nonVeg, { name: 'Chicken curry', contains: ['meat', 'dairy'] }), true);
    assert.deepEqual(ruledOut({ diet: 'unknown' }), ['meat', 'fish', 'egg'], 'an unknown diet is treated as vegetarian');
});

test('the household diet comes from the Vegan plan or from what the menu holds', () => {
    const menu = names => names.map(name => ({ name }));
    assert.equal(deriveBaseDiet('Vegan', menu(['Paneer butter masala'])), 'vegan');
    assert.equal(deriveBaseDiet('vegan ', []), 'vegan');
    assert.equal(deriveBaseDiet('Indian', menu(['Poha', 'Dal tadka', 'Paneer bhurji'])), 'vegetarian');
    assert.equal(deriveBaseDiet('Indian', menu(['Poha', 'Egg bhurji'])), 'eggetarian');
    assert.equal(deriveBaseDiet('Protein-Heavy', menu(['Egg bhurji', 'Chicken curry'])), 'non-veg');
    assert.equal(deriveBaseDiet('Balanced', [{ name: 'Chettinad curry', ingredients: ['chicken', 'pepper'] }]), 'non-veg');
    assert.equal(deriveBaseDiet(null, []), 'vegetarian', 'an empty menu is the safe side');
    assert.equal(deriveBaseDiet('Indian', [{ name: 'Upma', ingredients: ['kadhi patta', 'rava'] }]), 'vegetarian');
});

test('each suggestion gets a diet badge from what it contains', () => {
    assert.equal(dishDiet([]), 'vegan');
    assert.equal(dishDiet(['dairy']), 'veg');
    assert.equal(dishDiet(['honey']), 'veg');
    assert.equal(dishDiet(['egg', 'dairy']), 'egg');
    assert.equal(dishDiet(['fish']), 'non-veg');
    assert.deepEqual(animalProductsIn({ name: 'Egg curry', contains: ['dairy', 'onion'] }), ['egg', 'dairy']);
});

test('dish names compare without case, spaces or punctuation', () => {
    assert.equal(dishKey('Veg Upma'), dishKey(' veg  upma.'));
    assert.equal(dishKey('Aloo-Paratha'), 'aloo paratha');
    assert.equal(dishKey(42), '');
    assert.deepEqual(cleanNames(['Poha', ' poha ', '', 7, 'Upma'], 10), ['Poha', 'Upma']);
    assert.deepEqual(cleanNames('Poha'), []);
});

const answer = (name, extra = {}) => ({
    name, kcal: 380, protein_g: 18, carbs_g: 40, fat_g: 12, fiber_g: 6, prep_minutes: 25,
    cuisine: 'North Indian', description: 'A good swap.', contains: [], main_ingredients: [], ...extra,
});

test('AI answers that break the rules are dropped, even when the label is empty', () => {
    const raw = [
        answer('Paneer tikka'),
        answer('Tofu tikka', { contains: ['soy'], main_ingredients: ['tofu', 'curd'] }),
        answer('Tofu bhurji', { contains: ['soy', 'onion'], main_ingredients: ['tofu', 'onion', 'tomato'] }),
        answer('Masala oats', { contains: ['dairy'] }),
        answer('Chana chaat', { main_ingredients: ['chana', 'ghee'] }),
    ];
    const kept = cleanSuggestions(raw, vegan);
    assert.deepEqual(kept.map(s => s.item_name), ['Tofu bhurji']);
    assert.equal(kept[0].diet, 'vegan');
    assert.deepEqual(kept[0].contains, ['onion', 'soy']);
});

test('suggestions are cleaned, de-duplicated, kept off excluded names and capped', () => {
    const raw = [
        null, 'Poha', answer(''), answer('  Veg   Upma '), answer('veg upma.'), answer('Today dish'),
        answer('Planned dish'), answer('Moong chilla', { kcal: -5, protein_g: 'lots', fat_g: Number.NaN, prep_minutes: 0 }),
        answer('Idli sambar'), answer('Dosa'), answer('Pesarattu'), answer('Thalipeeth'),
    ];
    const kept = cleanSuggestions(raw, vegetarian, { exclude: ['today dish', 'Planned Dish'], limit: 4 });
    assert.deepEqual(kept.map(s => s.item_name), ['Veg Upma', 'Moong chilla', 'Idli sambar', 'Dosa']);
    const chilla = kept[1];
    assert.equal(chilla.kcal, null);
    assert.equal(chilla.protein_g, null);
    assert.equal(chilla.fat_g, null);
    assert.equal(chilla.prep_minutes, null);
    assert.equal(kept[0].kcal, 380);
    assert.deepEqual(cleanSuggestions('not a list', vegan), []);
    // Cached suggestions use item_name; they go through the same check.
    assert.deepEqual(cleanSuggestions([{ item_name: 'Paneer roll' }, { item_name: 'Rajma rice' }], vegan).map(s => s.item_name), ['Rajma rice']);
    // Long names and descriptions are capped; unknown labels are ignored.
    const long = cleanSuggestions([answer('x'.repeat(90), { description: 'y'.repeat(300), contains: ['dairy', 'plastic'] })], vegetarian)[0];
    assert.equal(long.item_name.length, 60);
    assert.equal(long.description.length, 200);
    assert.deepEqual(long.contains, ['dairy']);
});

test('a vegan recipe swaps dairy for plant versions; what can’t be swapped is refused', () => {
    const fixed = checkRecipe(vegan, {
        name: 'Vegetable pulao',
        ingredients: ['1 cup basmati rice', '2 tbsp ghee or oil', '1 tbsp peanut butter', '100 g paneer', 'Coconut milk'],
        cooking_instructions: ['Heat ghee in a pan.', 'Ghee, then cumin.', 'Serve with curd.'],
    });
    assert.deepEqual(fixed.ingredients, ['1 cup basmati rice', '2 tbsp oil', '1 tbsp peanut butter', '100 g tofu', 'Coconut milk']);
    assert.deepEqual(fixed.cooking_instructions, ['Heat oil in a pan.', 'Oil, then cumin.', 'Serve with coconut yogurt.']);
    assert.deepEqual(fixed.breaks, []);
    assert.deepEqual(fixed.changes.sort(), ['curd → coconut yogurt', 'ghee → oil', 'paneer → tofu']);

    const egg = checkRecipe(vegan, { name: 'Banana cake', ingredients: ['2 eggs', 'butter'], cooking_instructions: [] });
    assert.deepEqual(egg.breaks, ['egg']);
    const iceCream = checkRecipe(vegan, { name: 'Falooda', ingredients: ['ice cream'], cooking_instructions: [] });
    assert.deepEqual(iceCream.breaks, ['dairy']);

    const veg = checkRecipe(vegetarian, { name: 'Jeera rice', ingredients: ['rice', 'ghee'], cooking_instructions: ['Heat ghee.'] });
    assert.deepEqual(veg.ingredients, ['rice', 'ghee'], 'nothing is swapped outside a vegan home');
    assert.deepEqual(veg.breaks, []);
    assert.deepEqual(checkRecipe(vegetarian, { name: 'Fried rice', ingredients: ['rice', '2 eggs'], cooking_instructions: [] }).breaks, ['egg']);
});

const dish = { name: 'Poha', kcal: 350, protein_g: 8, carbs_g: 60, fat_g: 9, ingredients: ['flattened rice', 'peanuts'], minutes: 20 };

test('every tab’s prompt carries the food rules, the slot and today’s numbers', () => {
    for (const tab of SWAP_TABS) {
        const prompt = swapSystemPrompt({ tab, slot: 'breakfast', diet: 'vegan', dish });
        assert.match(prompt, /breakfast/);
        assert.match(prompt, /Vegan: no meat, fish or egg, no dairy/);
        assert.match(prompt, /"Poha", about 350 kcal, 8 g protein, 60 g carbs, 9 g fat/);
        assert.match(prompt, /flattened rice, peanuts/);
        assert.match(prompt, new RegExp(`Suggest ${SUGGESTIONS_TO_ASK} different`));
        assert.match(swapUserPrompt(tab, 'breakfast', dish), /Poha/);
    }
    assert.doesNotMatch(swapSystemPrompt({ tab: 'protein', slot: 'lunch', diet: 'vegetarian', dish: { name: 'Dal' } }), /kcal/, 'no made-up numbers');
});

test('goals never ask for what the household doesn’t eat', () => {
    for (const diet of ['vegan', 'vegetarian', 'eggetarian']) {
        for (const tab of SWAP_TABS) {
            const goal = swapSystemPrompt({ tab, slot: 'lunch', diet, dish }).split('\n').find(l => l.startsWith('Goal:'));
            const forbidden = findAnimalProducts([goal]).filter(p => ruledOut({ diet }).includes(p));
            assert.deepEqual(forbidden, [], `${diet} ${tab}: ${goal}`);
            assert.doesNotMatch(goal, /lean meat|fish|chicken|deep-fried, cheesy/i);
        }
    }
    assert.match(swapSystemPrompt({ tab: 'protein', slot: 'lunch', diet: 'vegan', dish }), /soy chunks, tofu/);
    assert.match(swapSystemPrompt({ tab: 'protein', slot: 'lunch', diet: 'non-veg', dish }), /chicken, fish, eggs/);
});

test('the protein tab asks for more protein than today and keeps calories close', () => {
    assert.equal(proteinTarget(8), 13);
    assert.equal(proteinTarget(30), 36);
    assert.equal(proteinTarget(null), 15);
    const prompt = swapSystemPrompt({ tab: 'protein', slot: 'lunch', diet: 'vegetarian', dish });
    assert.match(prompt, /at least 13 g protein/);
    assert.match(prompt, /within 15% of 350 kcal/);
});

test('only the “like our menu” tab sees the household menu', () => {
    const menu = { breakfast: ['Poha', 'Upma'], lunch: ['Rajma chawal'], dinner: [] };
    const fancy = swapSystemPrompt({ tab: 'fancy', slot: 'lunch', diet: 'vegetarian', dish, menu });
    assert.match(fancy, /Breakfast: Poha; Upma/);
    assert.match(fancy, /Dinner: \(none listed\)/);
    assert.doesNotMatch(swapSystemPrompt({ tab: 'balanced', slot: 'lunch', diet: 'vegetarian', dish, menu }), /Rajma chawal/);
});

test('the recipe prompt carries the food rules and the card’s numbers', () => {
    const prompt = recipeRulesPrompt('vegan', 'dinner', { kcal: 410.4, protein_g: 21 });
    assert.match(prompt, /dinner dish/);
    assert.match(prompt, /Vegan: no meat, fish or egg, no dairy/);
    assert.match(prompt, /about 410 kcal and 21 g protein/);
    assert.doesNotMatch(recipeRulesPrompt('vegetarian', 'lunch'), /Aim for/);
});

const locales = Object.fromEntries(['en', 'hi', 'or'].map(l =>
    [l, JSON.parse(readFileSync(new URL(`../src/locale/${l}.json`, import.meta.url), 'utf8'))]));
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
const placeholders = s => (String(s).match(/\{\{\w+\}\}/g) ?? []).sort().join();

test('every swap text exists in English, Hindi and Odia with the same placeholders', () => {
    const en = flat(locales.en.swap);
    for (const key of ['proteinG', 'nowLabel', 'dietNote.vegan', 'dietNote.vegetarian', 'dietNote.eggetarian', 'diet.vegan', 'diet.veg', 'diet.egg', 'diet.nonVeg', 'breaksRules']) {
        assert.ok(en.some(([k]) => k === key), `en swap.${key}`);
    }
    for (const locale of ['hi', 'or']) {
        const other = Object.fromEntries(flat(locales[locale].swap ?? {}));
        for (const [key, value] of en) {
            assert.ok(typeof other[key] === 'string' && other[key].trim(), `${locale} swap.${key}`);
            assert.equal(placeholders(other[key]), placeholders(value), `${locale} swap.${key} placeholders`);
        }
    }
});
