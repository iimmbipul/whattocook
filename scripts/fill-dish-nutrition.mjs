/**
 * Fill in protein, carbs, fat and fiber for master-menu dishes that lack them
 * (food analysis, decision 3). A planned dish with no values of its own counts
 * with those of the master-menu dish of the same name.
 *
 * 1. Dry run (the default). Lists the master-menu (menu_templates) dishes with
 *    missing values, estimates them with the app's AI chain (Gemini, then
 *    Groq), checks every estimate and writes a report to review. Nothing is
 *    written to Firestore.
 *
 *      node --env-file=.env.local scripts/fill-dish-nutrition.mjs
 *
 * 2. Apply the reviewed report. Only values that are still missing are added,
 *    an existing value is never overwritten, and a dish renamed since the
 *    report is left alone. The dishes don't change otherwise.
 *
 *      node --env-file=.env.local scripts/fill-dish-nutrition.mjs --write dish-nutrition-report.json
 *
 * It runs against the Firestore emulator (FIRESTORE_EMULATOR_HOST) unless
 * --production is given; production also needs FIREBASE_SERVICE_ACCOUNT_KEY.
 * Run it on production only with the owner's go-ahead, before plan snapshots
 * start saving days: a saved day keeps the values it was saved with.
 *
 * Options:
 *   --report <file>     where the dry run writes its report (default dish-nutrition-report.json)
 *   --list              list the dishes only, without AI estimates
 *   --include-flagged   with --write, also apply estimates the checks flagged
 *   --production        use the real project from FIREBASE_SERVICE_ACCOUNT_KEY
 *   --project <id>      emulator project ID (default demo-whattocook)
 *   --batch <n>         dishes per AI request (default 15)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const { values: args } = parseArgs({
    options: {
        write: { type: 'string' },
        report: { type: 'string', default: 'dish-nutrition-report.json' },
        list: { type: 'boolean', default: false },
        'include-flagged': { type: 'boolean', default: false },
        production: { type: 'boolean', default: false },
        project: { type: 'string', default: 'demo-whattocook' },
        batch: { type: 'string', default: '15' },
    },
});

const COLLECTION = 'menu_templates';
const SLOTS = ['breakfast', 'lunch', 'dinner'];
const KEYS = ['protein_g', 'carbs_g', 'fat_g', 'fiber_g'];
/** Same as PLACEHOLDER_MEAL_NAME in src/lib/mealSlots.ts. */
const NOT_SET = 'Not Set';
/** Most a single serving can sensibly hold, in grams. */
const LIMITS = { protein_g: 120, carbs_g: 300, fat_g: 150, fiber_g: 60 };
/** Macros must give this share of the dish's own calories (4 kcal/g protein and carbs, 9 kcal/g fat). */
const ENERGY_RANGE = [0.6, 1.5];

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
 * The values a dish lacks. A nutrients object with nothing above 0 is a
 * placeholder, so all four count as missing.
 */
function missingKeys(item) {
    const n = item.nutrients;
    if (!isObject(n) || !KEYS.some(k => isAmount(n[k]) && n[k] > 0)) return [...KEYS];
    return KEYS.filter(k => !isAmount(n[k]));
}

/** Master-menu dishes with missing values, one entry per dish name, and complete dishes by name. */
async function readMenu(fs) {
    const snap = await fs.collection(COLLECTION).get();
    const missing = new Map();
    const complete = new Map();
    for (const doc of snap.docs.sort((a, b) => a.id.localeCompare(b.id))) {
        const day = doc.data();
        for (const slot of SLOTS) {
            const item = day[slot];
            if (!isObject(item) || typeof item.item_name !== 'string') continue;
            const name = item.item_name.trim();
            if (!name || name === NOT_SET) continue;
            const key = dishKey(name);
            const lacks = missingKeys(item);
            if (lacks.length === 0) {
                if (!complete.has(key)) complete.set(key, Object.fromEntries(KEYS.map(k => [k, item.nutrients[k]])));
                continue;
            }
            const entry = missing.get(key) ?? { name, key, kcal: null, missing: [], places: [] };
            if (entry.kcal === null && isAmount(item.calories) && item.calories > 0) entry.kcal = Math.round(item.calories);
            entry.missing = KEYS.filter(k => entry.missing.includes(k) || lacks.includes(k));
            entry.places.push({ doc: doc.id, slot });
            missing.set(key, entry);
        }
    }
    return { dishes: [...missing.values()], complete, days: snap.size };
}

const SYSTEM = `You are a nutritionist estimating values for Indian home cooking.
For each dish, estimate protein, carbohydrate, fat and dietary fibre in grams for ONE adult serving, as it is typically served at home in India.
When a calorie figure is given, keep the estimate consistent with it (4 kcal per gram of protein or carbohydrate, 9 kcal per gram of fat).
Answer for every dish in the list, using each name exactly as given. Do not add dishes.`;

async function estimate(batch) {
    const [{ generateText, Output }, { z }, ai] = await Promise.all([
        import('ai'),
        import('zod'),
        import(new URL('../src/lib/aiModels.ts', import.meta.url).href),
    ]);
    const schema = z.object({
        dishes: z.array(z.object({ name: z.string(), protein_g: z.number(), carbs_g: z.number(), fat_g: z.number(), fiber_g: z.number() })),
    });
    const list = batch.map(d => `- ${d.name}${d.kcal ? ` (about ${d.kcal} kcal per serving)` : ''}`).join('\n');
    return ai.runWithFallback('dish nutrition', async ({ model, maxRetries }) => {
        const { output } = await generateText({
            model,
            maxRetries,
            output: Output.object({ schema, name: 'dish_nutrition' }),
            system: SYSTEM,
            prompt: `Dishes:\n${list}`,
            temperature: 0.1,
            providerOptions: ai.generationProviderOptions,
        });
        return output.dishes;
    });
}

/** Why an estimate can't be trusted, or null when it passes. */
function problemWith(dish, values) {
    for (const k of KEYS) {
        if (!isAmount(values[k])) return `${k} is not a number`;
        if (values[k] > LIMITS[k]) return `${k} ${values[k]} g is more than one serving holds`;
    }
    if (dish.kcal) {
        const energy = 4 * values.protein_g + 4 * values.carbs_g + 9 * values.fat_g;
        const ratio = energy / dish.kcal;
        if (ratio < ENERGY_RANGE[0] || ratio > ENERGY_RANGE[1]) {
            return `the macros add up to ${Math.round(energy)} kcal, the dish says ${dish.kcal} kcal`;
        }
    }
    return null;
}

async function dryRun(fs) {
    const { dishes, complete, days } = await readMenu(fs);
    console.log(`${days} master-menu days; ${dishes.length} dishes are missing protein, carbs, fat or fiber.`);

    const toEstimate = [];
    for (const dish of dishes) {
        const same = complete.get(dish.key);
        if (same) Object.assign(dish, { estimate: same, source: 'same dish elsewhere in the master menu', status: 'ok' });
        else toEstimate.push(dish);
    }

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
                const values = Object.fromEntries(KEYS.map(k => [k, isAmount(answer[k]) ? oneDecimal(answer[k]) : answer[k]]));
                const problem = problemWith(dish, values);
                Object.assign(dish, { estimate: values, source: 'AI estimate', status: problem ? 'flagged' : 'ok', ...(problem ? { note: problem } : {}) });
            }
        }
    }

    const reportPath = resolve(args.report);
    writeFileSync(reportPath, JSON.stringify({ created_at: new Date().toISOString(), target: target(), dishes }, null, 2) + '\n');

    const count = status => dishes.filter(d => d.status === status).length;
    console.log(`\nReport: ${reportPath}`);
    console.log(`  ok ${count('ok')} · flagged ${count('flagged')} · failed ${count('failed')}${args.list ? ` · listed ${count('listed')}` : ''}`);
    for (const dish of dishes.filter(d => d.status !== 'ok')) {
        console.log(`  ${dish.status.padEnd(7)} ${dish.name}${dish.note ? ` — ${dish.note}` : ''}`);
    }
    console.log('\nNothing was written. Review the report, then run again with --write <report>.');
}

async function write(fs) {
    const report = JSON.parse(readFileSync(resolve(args.write), 'utf8'));
    if (!Array.isArray(report?.dishes)) fail('Not a report from this script.');
    if (report.target !== target()) fail(`This report was made for ${report.target}, not ${target()}. Make a new one with a dry run.`);
    const entries = report.dishes.filter(d => d.status === 'ok' || (args['include-flagged'] && d.status === 'flagged'));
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
                const keys = missingKeys(item).filter(k => isAmount(entry.estimate[k]));
                if (keys.length === 0) return 0;
                if (isObject(item.nutrients)) {
                    tx.update(ref, Object.fromEntries(keys.map(k => [`${place.slot}.nutrients.${k}`, entry.estimate[k]])));
                } else {
                    tx.update(ref, { [`${place.slot}.nutrients`]: Object.fromEntries(keys.map(k => [k, entry.estimate[k]])) });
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

const fs = connect();
await (args.write ? write(fs) : dryRun(fs));
