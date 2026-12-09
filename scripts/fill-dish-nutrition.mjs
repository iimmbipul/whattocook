/**
 * Fill in values the food analysis uses, as reviewed AI estimates. Three modes:
 *
 *   (default)   protein, carbs, fat and fiber for master-menu dishes that lack
 *               them (decision 3). A planned dish with no values of its own
 *               counts with those of the master-menu dish of the same name.
 *   --micros    sugar, sodium, iron, calcium, potassium, magnesium, vitamins
 *               B12, D and C, folate and zinc for master-menu dishes, saved as
 *               each dish's `micronutrients` map (decision 5). The analysis
 *               always labels them as estimates.
 *   --snacks    the reviewed snack list (`snack_catalog`) that "Add a snack or
 *               extra" offers: everyday Indian snacks and extras, with one
 *               serving's values.
 *
 * 1. Dry run (the default). Lists what's missing, estimates it with the app's
 *    AI chain (Gemini, then Groq), checks every estimate and writes a report
 *    to review. Nothing is written to Firestore.
 *
 *      node --env-file=.env.local scripts/fill-dish-nutrition.mjs [--micros | --snacks]
 *
 * 2. Apply the reviewed report. Only values that are still missing are added,
 *    an existing value is never overwritten, a dish renamed since the report
 *    is left alone, and an existing snack is never replaced.
 *
 *      node --env-file=.env.local scripts/fill-dish-nutrition.mjs --write <report>
 *
 * It runs against the Firestore emulator (FIRESTORE_EMULATOR_HOST) unless
 * --production is given; production also needs FIREBASE_SERVICE_ACCOUNT_KEY.
 * Run it on production only with the owner's go-ahead. A day the analysis has
 * already saved keeps the protein, carbs, fat and fiber it was saved with;
 * micronutrients are read from the master menu each time, so they apply to
 * every day.
 *
 * Options:
 *   --micros            micronutrients for master-menu dishes
 *   --snacks            the snack list
 *   --report <file>     where the dry run writes its report (default per mode, see REPORT)
 *   --list              list what's missing only, without AI estimates
 *   --include-flagged   with --write, also apply estimates the checks flagged
 *   --production        use the real project from FIREBASE_SERVICE_ACCOUNT_KEY
 *   --project <id>      emulator project ID (default demo-whattocook)
 *   --batch <n>         dishes per AI request (default 15)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cert, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const { values: args } = parseArgs({
    options: {
        write: { type: 'string' },
        micros: { type: 'boolean', default: false },
        snacks: { type: 'boolean', default: false },
        report: { type: 'string' },
        list: { type: 'boolean', default: false },
        'include-flagged': { type: 'boolean', default: false },
        production: { type: 'boolean', default: false },
        project: { type: 'string', default: 'demo-whattocook' },
        batch: { type: 'string', default: '15' },
    },
});

if (args.micros && args.snacks) fail('Choose one of --micros and --snacks.');
const MODE = args.micros ? 'micros' : args.snacks ? 'snacks' : 'macros';
const REPORT = { macros: 'dish-nutrition-report.json', micros: 'dish-nutrition-report-micros.json', snacks: 'dish-nutrition-report-snacks.json' };

const COLLECTION = 'menu_templates';
const SNACK_COLLECTION = 'snack_catalog';
const SLOTS = ['breakfast', 'lunch', 'dinner'];
const KEYS = ['protein_g', 'carbs_g', 'fat_g', 'fiber_g'];
/** The analysis's MICROS (src/lib/analysis/nutrition.ts). */
const MICRO_KEYS = [
    'sugar_g', 'sodium_mg', 'iron_mg', 'calcium_mg', 'potassium_mg', 'magnesium_mg', 'vitamin_b12_mcg',
    'vitamin_d_mcg', 'vitamin_c_mg', 'folate_mcg', 'zinc_mg',
];
/** Same as PLACEHOLDER_MEAL_NAME in src/lib/mealSlots.ts. */
const NOT_SET = 'Not Set';
/** Most a single serving can sensibly hold. */
const LIMITS = {
    kcal: 1500, protein_g: 120, carbs_g: 300, fat_g: 150, fiber_g: 60,
    sugar_g: 120, sodium_mg: 4000, iron_mg: 40, calcium_mg: 1500, potassium_mg: 3000, magnesium_mg: 600,
    vitamin_b12_mcg: 20, vitamin_d_mcg: 50, vitamin_c_mg: 300, folate_mcg: 800, zinc_mg: 30,
};
/** Macros must give this share of the dish's own calories (4 kcal/g protein and carbs, 9 kcal/g fat). */
const ENERGY_RANGE = [0.6, 1.5];
/** Words that mean an animal food, for the vitamin B12 check (plant foods have next to none). */
const ANIMAL = /\b(milk|curd|dahi|paneer|cheese|ghee|butter|cream|khoa|khoya|mawa|lassi|buttermilk|chaas|raita|kheer|egg|eggs|anda|omelette|chicken|mutton|lamb|goat|fish|prawn|prawns|shrimp|crab|meat|keema|kebab|kabab)\b/i;

/**
 * The snack list: everyday Indian snacks and extras, each with the serving
 * its values are for. IDs are stable, so a later run only adds new entries.
 */
const SNACKS = [
    ['tea_milk_sugar', 'Tea with milk and sugar', '1 cup (150 ml)'],
    ['coffee_milk_sugar', 'Coffee with milk and sugar', '1 cup (150 ml)'],
    ['black_coffee', 'Black coffee', '1 cup (150 ml)'],
    ['green_tea', 'Green tea', '1 cup (150 ml)'],
    ['milk_glass', 'Milk', '1 glass (200 ml)'],
    ['buttermilk', 'Buttermilk (chaas)', '1 glass (200 ml)'],
    ['sweet_lassi', 'Sweet lassi', '1 glass (200 ml)'],
    ['curd_bowl', 'Curd (dahi)', '1 bowl (100 g)'],
    ['coconut_water', 'Coconut water', '1 glass (200 ml)'],
    ['orange_juice', 'Orange juice', '1 glass (200 ml)'],
    ['soft_drink', 'Soft drink', '1 can (300 ml)'],
    ['banana', 'Banana', '1 medium'],
    ['apple', 'Apple', '1 medium'],
    ['orange', 'Orange', '1 medium'],
    ['papaya', 'Papaya', '1 bowl (150 g)'],
    ['guava', 'Guava', '1 medium'],
    ['grapes', 'Grapes', '1 bowl (100 g)'],
    ['mango', 'Mango', '1 medium'],
    ['fruit_chaat', 'Fruit chaat', '1 bowl (150 g)'],
    ['sprouts_salad', 'Sprouts salad', '1 bowl (100 g)'],
    ['cucumber_carrot', 'Cucumber and carrot sticks', '1 bowl (100 g)'],
    ['roasted_chana', 'Roasted chana', '1 handful (30 g)'],
    ['roasted_peanuts', 'Roasted peanuts', '1 handful (30 g)'],
    ['almonds', 'Almonds', '10 almonds'],
    ['walnuts', 'Walnuts', '5 halves'],
    ['cashews', 'Cashews', '10 cashews'],
    ['mixed_nuts', 'Mixed nuts', '1 handful (30 g)'],
    ['dates', 'Dates', '3 dates'],
    ['makhana', 'Roasted makhana', '1 bowl (25 g)'],
    ['boiled_egg', 'Boiled egg', '1 egg'],
    ['omelette', 'Omelette', '2 eggs'],
    ['bread_butter', 'Bread and butter', '2 slices'],
    ['veg_sandwich', 'Vegetable sandwich', '1 sandwich'],
    ['marie_biscuits', 'Marie biscuits', '4 biscuits'],
    ['cream_biscuits', 'Cream biscuits', '4 biscuits'],
    ['rusk', 'Rusk', '2 pieces'],
    ['khakhra', 'Khakhra', '2 pieces'],
    ['namkeen', 'Namkeen mixture', '1 small bowl (30 g)'],
    ['potato_chips', 'Potato chips', '1 small pack (30 g)'],
    ['samosa', 'Samosa', '1 piece'],
    ['kachori', 'Kachori', '1 piece'],
    ['pakora', 'Pakora', '4 pieces'],
    ['vada_pav', 'Vada pav', '1 piece'],
    ['dhokla', 'Dhokla', '3 pieces'],
    ['idli_snack', 'Idli', '2 pieces'],
    ['upma_snack', 'Upma', '1 bowl (150 g)'],
    ['poha_snack', 'Poha', '1 bowl (150 g)'],
    ['instant_noodles', 'Instant noodles', '1 pack (70 g)'],
    ['bhel_puri', 'Bhel puri', '1 plate'],
    ['pani_puri', 'Pani puri', '6 pieces'],
    ['jhalmuri', 'Jhalmuri', '1 bowl'],
    ['gulab_jamun', 'Gulab jamun', '2 pieces'],
    ['rasgulla', 'Rasgulla', '2 pieces'],
    ['besan_laddoo', 'Besan laddoo', '1 piece'],
    ['jalebi', 'Jalebi', '2 pieces'],
    ['kheer', 'Kheer', '1 bowl (150 g)'],
    ['chocolate', 'Milk chocolate', '1 small bar (25 g)'],
    ['ice_cream', 'Ice cream', '1 scoop (60 g)'],
    ['cake_slice', 'Cake', '1 slice'],
];

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isAmount = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const dishKey = name => name.trim().toLowerCase().replace(/\s+/g, ' ');
const oneDecimal = n => Math.round(n * 10) / 10;

function connect() {
    const emulator = process.env.FIRESTORE_EMULATOR_HOST;
    if (emulator && args.production) fail('FIRESTORE_EMULATOR_HOST and --production together: pick one.');
    if (!emulator && !args.production) {
        fail('Refusing to use a real Firebase project without --production. Set FIRESTORE_EMULATOR_HOST to use the emulator.');
    }
    if (emulator) {
        initializeApp({ projectId: args.project });
        console.log(`Firestore emulator at ${emulator}, project ${args.project}.`);
        return getFirestore();
    }
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
    if (!raw) fail('FIREBASE_SERVICE_ACCOUNT_KEY is not set.');
    let key;
    try {
        key = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
        fail('FIREBASE_SERVICE_ACCOUNT_KEY must be the service-account JSON key (raw or base64).');
    }
    if (typeof key.private_key === 'string') key.private_key = key.private_key.replace(/\\n/g, '\n');
    initializeApp({ credential: cert(key), projectId: key.project_id });
    productionProject = key.project_id;
    console.log(`PRODUCTION project ${key.project_id}.`);
    return getFirestore();
}

function fail(message) {
    console.error(message);
    process.exit(1);
}

/** Which database a report belongs to, so one made on the emulator can't be applied to production. */
let productionProject = null;
const target = () => (process.env.FIRESTORE_EMULATOR_HOST ? `${args.project} (emulator)` : `${productionProject} (production)`);

/**
 * The macros a dish lacks. A nutrients object with nothing above 0 is a
 * placeholder, so all four count as missing.
 */
function missingKeys(item) {
    const n = item.nutrients;
    if (!isObject(n) || !KEYS.some(k => isAmount(n[k]) && n[k] > 0)) return [...KEYS];
    return KEYS.filter(k => !isAmount(n[k]));
}

/** The micronutrients a dish lacks; an all-zero map is a placeholder. */
function missingMicros(item) {
    const m = item.micronutrients;
    if (!isObject(m) || !MICRO_KEYS.some(k => isAmount(m[k]) && m[k] > 0)) return [...MICRO_KEYS];
    return MICRO_KEYS.filter(k => !isAmount(m[k]));
}

const missingFor = item => (MODE === 'micros' ? missingMicros(item) : missingKeys(item));
const keysFor = () => (MODE === 'micros' ? MICRO_KEYS : KEYS);

/** Master-menu dishes with missing values, one entry per dish name, and complete dishes by name. */
async function readMenu(fs) {
    const snap = await fs.collection(COLLECTION).get();
    const missing = new Map();
    const complete = new Map();
    const field = MODE === 'micros' ? 'micronutrients' : 'nutrients';
    for (const doc of snap.docs.sort((a, b) => a.id.localeCompare(b.id))) {
        const day = doc.data();
        for (const slot of SLOTS) {
            const item = day[slot];
            if (!isObject(item) || typeof item.item_name !== 'string') continue;
            const name = item.item_name.trim();
            if (!name || name === NOT_SET) continue;
            const key = dishKey(name);
            const lacks = missingFor(item);
            if (lacks.length === 0) {
                if (!complete.has(key)) complete.set(key, Object.fromEntries(keysFor().map(k => [k, item[field][k]])));
                continue;
            }
            const entry = missing.get(key) ?? { name, key, kcal: null, missing: [], places: [] };
            if (entry.kcal === null && isAmount(item.calories) && item.calories > 0) entry.kcal = Math.round(item.calories);
            if (MODE === 'micros' && !entry.ingredients?.length && Array.isArray(item.ingredients)) {
                entry.ingredients = item.ingredients.filter(i => typeof i === 'string').slice(0, 15);
            }
            if (MODE === 'micros' && !(entry.macros && Object.keys(entry.macros).length) && missingKeys(item).length < KEYS.length) {
                entry.macros = Object.fromEntries(KEYS.filter(k => isAmount(item.nutrients[k])).map(k => [k, item.nutrients[k]]));
            }
            entry.missing = keysFor().filter(k => entry.missing.includes(k) || lacks.includes(k));
            entry.places.push({ doc: doc.id, slot });
            missing.set(key, entry);
        }
    }
    return { dishes: [...missing.values()], complete, days: snap.size };
}

const SYSTEM = {
    macros: `You are a nutritionist estimating values for Indian home cooking.
For each dish, estimate protein, carbohydrate, fat and dietary fibre in grams for ONE adult serving, as it is typically served at home in India.
When a calorie figure is given, keep the estimate consistent with it (4 kcal per gram of protein or carbohydrate, 9 kcal per gram of fat).
Answer for every dish in the list, using each name exactly as given. Do not add dishes.`,
    micros: `You are a nutritionist estimating values for Indian home cooking, using the Indian Food Composition Tables (IFCT 2017) where you can.
For each dish, estimate for ONE adult serving as typically served at home in India: total sugars (g), sodium (mg, including usual salt), iron (mg), calcium (mg), potassium (mg), magnesium (mg), vitamin B12 (mcg), vitamin D (mcg), vitamin C (mg, after cooking), folate (mcg) and zinc (mg).
Plant-only dishes have next to no vitamin B12 or vitamin D. Use the ingredients and calories given.
Answer for every dish in the list, using each name exactly as given. Do not add dishes.`,
    snacks: `You are a nutritionist estimating values for everyday Indian snacks and drinks, using the Indian Food Composition Tables (IFCT 2017) where you can.
For each item, estimate for the serving given: energy (kcal), protein, carbohydrate, fat and dietary fibre (g), total sugars (g), sodium (mg), iron (mg), calcium (mg), potassium (mg), magnesium (mg), vitamin B12 (mcg), vitamin D (mcg), vitamin C (mg), folate (mcg) and zinc (mg).
Keep energy consistent with the macros (4 kcal per gram of protein or carbohydrate, 9 kcal per gram of fat).
Answer for every item in the list, using each name exactly as given. Do not add items.`,
};

async function estimate(batch) {
    const [{ generateText, Output }, { z }, ai] = await Promise.all([
        import('ai'),
        import('zod'),
        import(new URL('../src/lib/aiModels.ts', import.meta.url).href),
    ]);
    const fields = MODE === 'macros' ? KEYS : MODE === 'micros' ? MICRO_KEYS : ['kcal', ...KEYS, ...MICRO_KEYS];
    const schema = z.object({
        dishes: z.array(z.object({ name: z.string(), ...Object.fromEntries(fields.map(k => [k, z.number()])) })),
    });
    const line = d => {
        if (MODE === 'snacks') return `- ${d.name} (serving: ${d.serving})`;
        const extra = [
            d.kcal ? `about ${d.kcal} kcal per serving` : null,
            MODE === 'micros' && d.ingredients?.length ? `ingredients: ${d.ingredients.join(', ')}` : null,
        ].filter(Boolean);
        return `- ${d.name}${extra.length ? ` (${extra.join('; ')})` : ''}`;
    };
    return ai.runWithFallback(`dish nutrition (${MODE})`, async ({ model, maxRetries }) => {
        const { output } = await generateText({
            model,
            maxRetries,
            output: Output.object({ schema, name: 'dish_nutrition' }),
            system: SYSTEM[MODE],
            prompt: `${MODE === 'snacks' ? 'Items' : 'Dishes'}:\n${batch.map(line).join('\n')}`,
            temperature: 0.1,
            providerOptions: ai.generationProviderOptions,
        });
        return output.dishes;
    });
}

/** Why an estimate can't be trusted, or null when it passes. */
function problemWith(dish, values) {
    for (const [k, v] of Object.entries(values)) {
        if (!isAmount(v)) return `${k} is not a number`;
        if (v > LIMITS[k]) return `${k} ${v} is more than one serving holds`;
    }
    const kcal = MODE === 'snacks' ? values.kcal : dish.kcal;
    if (MODE !== 'micros' && kcal) {
        const energy = 4 * values.protein_g + 4 * values.carbs_g + 9 * values.fat_g;
        const ratio = energy / kcal;
        if (ratio < ENERGY_RANGE[0] || ratio > ENERGY_RANGE[1]) {
            return `the macros add up to ${Math.round(energy)} kcal, against ${kcal} kcal`;
        }
    }
    if (MODE !== 'macros') {
        const carbs = MODE === 'snacks' ? values.carbs_g : dish.macros?.carbs_g;
        if (isAmount(carbs) && values.sugar_g > carbs + 1) return `sugar ${values.sugar_g} g is more than the ${carbs} g of carbs`;
        const text = [dish.name, ...(dish.ingredients ?? [])].join(' ');
        if (!ANIMAL.test(text) && values.vitamin_b12_mcg > 0.5) return `vitamin B12 ${values.vitamin_b12_mcg} mcg in a dish with no animal food`;
    }
    return null;
}

async function readSnackList(fs) {
    const existing = new Set((await fs.collection(SNACK_COLLECTION).select().get()).docs.map(d => d.id));
    const dishes = SNACKS.filter(([id]) => !existing.has(id)).map(([id, name, serving]) => ({ id, name, key: dishKey(name), serving }));
    return { dishes, complete: new Map(), days: existing.size };
}

async function dryRun(fs) {
    const { dishes, complete, days } = MODE === 'snacks' ? await readSnackList(fs) : await readMenu(fs);
    if (MODE === 'snacks') console.log(`${days} snacks in the list already; ${dishes.length} to add.`);
    else console.log(`${days} master-menu days; ${dishes.length} dishes are missing ${MODE === 'micros' ? 'micronutrients' : 'protein, carbs, fat or fiber'}.`);

    const toEstimate = [];
    for (const dish of dishes) {
        const same = complete.get(dish.key);
        if (same) Object.assign(dish, { estimate: same, source: 'same dish elsewhere in the master menu', status: 'ok' });
        else toEstimate.push(dish);
    }

    const fields = MODE === 'macros' ? KEYS : MODE === 'micros' ? MICRO_KEYS : ['kcal', ...KEYS, ...MICRO_KEYS];
    if (args.list) {
        for (const dish of toEstimate) Object.assign(dish, { status: 'listed' });
    } else if (toEstimate.length > 0) {
        const size = Math.max(1, Math.min(40, Number(args.batch) || 15));
        for (let i = 0; i < toEstimate.length; i += size) {
            const batch = toEstimate.slice(i, i + size);
            process.stdout.write(`Estimating ${i + 1}-${i + batch.length} of ${toEstimate.length}… `);
            let answers = [];
            try {
                answers = await estimate(batch);
                console.log('done');
            } catch (err) {
                console.log(`failed: ${err?.message ?? err}`);
            }
            const byKey = new Map(answers.map(a => [dishKey(a.name), a]));
            for (const dish of batch) {
                const answer = byKey.get(dish.key);
                if (!answer) {
                    Object.assign(dish, { status: 'failed', note: 'no estimate came back' });
                    continue;
                }
                const values = Object.fromEntries(fields.map(k => [k, isAmount(answer[k]) ? (k === 'kcal' ? Math.round(answer[k]) : oneDecimal(answer[k])) : answer[k]]));
                const problem = problemWith(dish, values);
                Object.assign(dish, { estimate: values, source: 'AI estimate', status: problem ? 'flagged' : 'ok', ...(problem ? { note: problem } : {}) });
            }
        }
    }

    const reportPath = resolve(args.report ?? REPORT[MODE]);
    writeFileSync(reportPath, JSON.stringify({ created_at: new Date().toISOString(), target: target(), mode: MODE, dishes }, null, 2) + '\n');

    const count = status => dishes.filter(d => d.status === status).length;
    console.log(`\nReport: ${reportPath}`);
    console.log(`  ok ${count('ok')} · flagged ${count('flagged')} · failed ${count('failed')}${args.list ? ` · listed ${count('listed')}` : ''}`);
    for (const dish of dishes.filter(d => d.status !== 'ok')) {
        console.log(`  ${dish.status.padEnd(7)} ${dish.name}${dish.note ? ` — ${dish.note}` : ''}`);
    }
    console.log('\nNothing was written. Review the report, then run again with --write <report>.');
}

/** Adds a reviewed report's values to the master menu: only what's still missing, never over an existing value. */
async function writeMenu(fs, entries, mode) {
    const field = mode === 'micros' ? 'micronutrients' : 'nutrients';
    const keysOf = item => (mode === 'micros' ? missingMicros(item) : missingKeys(item));
    let added = 0;
    let places = 0;
    let skipped = 0;
    for (const entry of entries) {
        if (!isObject(entry.estimate) || typeof entry.key !== 'string' || !Array.isArray(entry.places)) continue;
        for (const place of entry.places) {
            if (!SLOTS.includes(place?.slot) || typeof place?.doc !== 'string') continue;
            const ref = fs.doc(`${COLLECTION}/${place.doc}`);
            const count = await fs.runTransaction(async tx => {
                const item = (await tx.get(ref)).data()?.[place.slot];
                // Renamed or replaced since the report: leave it.
                if (!isObject(item) || typeof item.item_name !== 'string' || dishKey(item.item_name) !== entry.key) return -1;
                const keys = keysOf(item).filter(k => isAmount(entry.estimate[k]));
                if (keys.length === 0) return 0;
                if (isObject(item[field])) {
                    tx.update(ref, Object.fromEntries(keys.map(k => [`${place.slot}.${field}.${k}`, entry.estimate[k]])));
                } else {
                    tx.update(ref, { [`${place.slot}.${field}`]: Object.fromEntries(keys.map(k => [k, entry.estimate[k]])) });
                }
                return keys.length;
            });
            if (count < 0) skipped++;
            if (count > 0) {
                added += count;
                places++;
            }
        }
    }
    console.log(`Added ${added} values to ${places} master-menu dishes.${skipped ? ` Skipped ${skipped} renamed since the report.` : ''}`);
}

/** Adds the reviewed snacks to the snack list; an existing entry is never replaced. */
async function writeSnacks(fs, entries) {
    let added = 0;
    let existed = 0;
    let unusable = 0;
    for (const entry of entries) {
        const e = entry.estimate;
        // The app leaves out a snack without calories, so don't add one.
        if (!isObject(e) || typeof entry.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(entry.id) || typeof entry.name !== 'string' || !isAmount(e.kcal) || e.kcal <= 0) {
            unusable++;
            continue;
        }
        const doc = {
            name: entry.name.trim().slice(0, 60),
            ...(typeof entry.serving === 'string' ? { serving: entry.serving.slice(0, 40) } : {}),
            kcal: Math.round(e.kcal),
            ...Object.fromEntries(KEYS.filter(k => isAmount(e[k])).map(k => [k, e[k]])),
            micronutrients: Object.fromEntries(MICRO_KEYS.filter(k => isAmount(e[k])).map(k => [k, e[k]])),
            source: 'AI estimate, reviewed',
            created_at: FieldValue.serverTimestamp(),
        };
        try {
            await fs.collection(SNACK_COLLECTION).doc(entry.id).create(doc);
            added++;
        } catch (err) {
            if (err?.code === 6 || /already exists/i.test(String(err?.message))) existed++;
            else throw err;
        }
    }
    console.log(`Added ${added} snacks to the list.${existed ? ` ${existed} were already there and were left alone.` : ''}${unusable ? ` Skipped ${unusable} without an id, a name or calories.` : ''}`);
}

async function write(fs) {
    const report = JSON.parse(readFileSync(resolve(args.write), 'utf8'));
    if (!Array.isArray(report?.dishes)) fail('Not a report from this script.');
    if (report.target !== target()) fail(`This report was made for ${report.target}, not ${target()}. Make a new one with a dry run.`);
    const mode = report.mode ?? 'macros';
    if (!['macros', 'micros', 'snacks'].includes(mode)) fail(`Unknown report mode ${mode}.`);
    const entries = report.dishes.filter(d => d.status === 'ok' || (args['include-flagged'] && d.status === 'flagged'));
    if (mode === 'snacks') await writeSnacks(fs, entries);
    else await writeMenu(fs, entries, mode);
}

const fs = connect();
await (args.write ? write(fs) : dryRun(fs));
