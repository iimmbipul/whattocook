/**
 * The food analysis calculations (P1): from each day's meals to day totals,
 * averages with their denominators, coverage, confidence, trends and
 * patterns. Every rule is per person.
 *
 *   from_plan, ate  one serving of the dish's values
 *   half            half a serving
 *   skipped         nothing: left out, never a 0 kcal meal
 *   elsewhere       eaten, values unknown, so the day is incomplete
 *   unknown         nothing planned and no correction: the day is incomplete
 *
 * A day's total for a nutrient is known only when the day is complete, at
 * least one meal was eaten and every eaten meal has that nutrient. Averages
 * divide the sum of known day totals by the number of such days, and that
 * number always comes back with them. A missing value is never read as 0.
 *
 * Snacks are extra meals with the slot "snack": one with known values adds
 * them, an "Other snack" is eaten with unknown values (like "Ate something
 * else"), so its day leaves the averages.
 *
 * Pure functions with no imports, so `node --test` can load this file
 * directly (tests/analysis.test.mjs). The server builds the day inputs
 * (src/lib/server/foodAnalysis.ts).
 */

export const MACROS = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;
/** Estimated once per master-menu dish by the reviewed nutrition fill (decision 5), so always labelled as estimates. */
export const MICROS = [
    'sugar_g', 'sodium_mg', 'iron_mg', 'calcium_mg', 'potassium_mg', 'magnesium_mg', 'vitamin_b12_mcg',
    'vitamin_d_mcg', 'vitamin_c_mg', 'folate_mcg', 'zinc_mg',
] as const;
export const NUTRIENTS = [...MACROS, ...MICROS] as const;

export type Macro = (typeof MACROS)[number];
export type Micro = (typeof MICROS)[number];
export type Nutrient = (typeof NUTRIENTS)[number];
export type Values = Partial<Record<Nutrient, number>>;

export interface DishValues extends Values {
    name: string;
}

export type Slot = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export const SLOTS: readonly Slot[] = ['breakfast', 'lunch', 'dinner', 'snack'];
const MAIN_SLOTS: ReadonlySet<Slot> = new Set(['breakfast', 'lunch', 'dinner']);
export const isMainSlot = (slot: Slot) => MAIN_SLOTS.has(slot);

export type CountedState = 'from_plan' | 'ate' | 'half' | 'elsewhere' | 'skipped' | 'unknown';
export type DayStatus = 'eligible' | 'excluded' | 'before_join';

export interface MealInput {
    slot: Slot;
    state: CountedState;
    /** The dish and the values one serving counts for; null when nothing is known about it. */
    dish: DishValues | null;
    /** The state comes from the person's correction (not from the plan or an advance skip). */
    corrected?: boolean;
    /** HH:MM, when the person said when they ate. */
    time?: string | null;
}

export interface DayInput {
    date: string;
    status: DayStatus;
    meals: MealInput[];
}

/** Minimum data before a figure is shown. Constants, easy to tune. */
export const MINIMUM = {
    average: 3,
    highLow: 5,
    weekPart: 2,
    comparison: 3,
    insights: 5,
    mealTimes: 3,
} as const;

/** Confidence never goes above medium: most meals are counted from the plan. */
export const MEDIUM_CONFIDENCE = { days: 7, coverage: 0.7 } as const;

/** A meal with at least this much protein counts as protein-rich. */
export const PROTEIN_RICH_MEAL_G = 15;

export type Confidence = 'medium' | 'low';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isMicro = (n: Nutrient): n is Micro => (MICROS as readonly string[]).includes(n);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The same dish across menus: case and spacing don't matter. */
export const dishKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

export const isTime = (value: unknown): value is string =>
    typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
function fromMinutes(minutes: number): string {
    const m = Math.round(minutes);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Dish values
// ---------------------------------------------------------------------------

/**
 * Values from a stored dish copy or a template item. Calories must be above
 * 0 to count. Protein, carbs, fat and fiber count only when at least one is
 * above 0 (all zeros is a placeholder); likewise the micronutrients.
 */
export function readValues(source: unknown): Values {
    const out: Values = {};
    if (!isObject(source)) return out;
    const kcal = source.kcal ?? source.calories;
    if (isAmount(kcal) && kcal > 0) out.kcal = kcal;
    const nutrients = isObject(source.nutrients) ? source.nutrients : source;
    const macros = (['protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const).filter(k => isAmount(nutrients[k]));
    if (macros.some(k => (nutrients[k] as number) > 0)) for (const k of macros) out[k] = nutrients[k] as number;
    const micros = isObject(source.micronutrients) ? source.micronutrients : source;
    const known = MICROS.filter(k => isAmount(micros[k]));
    if (known.some(k => (micros[k] as number) > 0)) for (const k of known) out[k] = micros[k] as number;
    return out;
}

/** FNV-1a, enough to notice that master-menu values changed. */
function fingerprint(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export interface MasterDish {
    values: Values;
    ingredients: string[];
}

export interface MasterValues {
    index: Map<string, MasterDish>;
    /** Changes whenever a master-menu value changes; part of the analysis cache key. */
    version: string;
}

/**
 * Master-menu (menu_templates) values and ingredients by dish name. For each
 * value the first day that has it wins, so pass the days in a fixed order.
 */
export function masterValuesIndex(days: readonly unknown[]): MasterValues {
    const index = new Map<string, MasterDish>();
    for (const day of days) {
        if (!isObject(day)) continue;
        for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
            const item = day[slot];
            if (!isObject(item) || typeof item.item_name !== 'string') continue;
            const name = item.item_name.trim();
            if (!name || name === 'Not Set') continue;
            const key = dishKey(name);
            const values = readValues(item);
            const ingredients = Array.isArray(item.ingredients)
                ? item.ingredients.filter((i): i is string => typeof i === 'string' && i.trim() !== '').slice(0, 40)
                : [];
            const known = index.get(key);
            index.set(key, {
                values: { ...values, ...(known?.values ?? {}) },
                ingredients: known?.ingredients.length ? known.ingredients : ingredients,
            });
        }
    }
    const sorted = [...index.entries()].map(([key, d]) => [key, d.values] as const).sort(([a], [b]) => byName(a, b));
    return { index, version: fingerprint(JSON.stringify(sorted)) };
}

/**
 * The dish with any value it lacks filled in from the master-menu dish of
 * the same name. Values it has are never changed, so a saved day keeps what
 * it saved; this only fills gaps, such as days saved before the reviewed
 * fill ran, and the estimated micronutrients.
 */
export function withMasterValues(dish: DishValues, master: ReadonlyMap<string, MasterDish> | null | undefined): DishValues {
    const extra = master?.get(dishKey(dish.name))?.values;
    if (!extra) return dish;
    const out: DishValues = { ...dish };
    for (const n of NUTRIENTS) if (out[n] === undefined && extra[n] !== undefined) out[n] = extra[n];
    return out;
}

// ---------------------------------------------------------------------------
// Meals and days
// ---------------------------------------------------------------------------

/** How much of the dish a meal counts: null when unknown. */
export function portionOf(state: CountedState): number | null {
    if (state === 'from_plan' || state === 'ate') return 1;
    if (state === 'half') return 0.5;
    if (state === 'skipped') return 0;
    return null;
}

const EATEN: ReadonlySet<CountedState> = new Set(['from_plan', 'ate', 'half', 'elsewhere']);
export const isEaten = (state: CountedState) => EATEN.has(state);

export interface MealResult {
    slot: Slot;
    state: CountedState;
    name: string | null;
    corrected: boolean;
    time: string | null;
    /** Values this meal adds, already multiplied by its portion. Only known values. */
    intake: Values;
}

export interface DayResult {
    date: string;
    status: DayStatus;
    /** Empty for days that don't count (left out or before joining). */
    meals: MealResult[];
    /** Every meal is from the plan, ate, half or skipped. Only eligible days can be complete. */
    complete: boolean;
    eaten: number;
    skipped: number;
    /** Every meal was skipped: no total, and never a 0 kcal day. */
    allSkipped: boolean;
    /** Day totals that are known (see the file comment). */
    totals: Values;
    /** All known intake, a floor for incomplete days. Only for period totals. */
    floor: Values;
}

/** Meal intake = portion × saved value; a value the dish doesn't have stays unknown. */
export function mealIntake(meal: MealInput): Values {
    const portion = portionOf(meal.state);
    if (!portion || !meal.dish) return {};
    const out: Values = {};
    for (const n of NUTRIENTS) {
        const v = meal.dish[n];
        if (isAmount(v)) out[n] = v * portion;
    }
    return out;
}

export function dayNutrition(day: DayInput): DayResult {
    if (day.status !== 'eligible') {
        return { date: day.date, status: day.status, meals: [], complete: false, eaten: 0, skipped: 0, allSkipped: false, totals: {}, floor: {} };
    }
    const meals: MealResult[] = day.meals.map(m => ({
        slot: m.slot,
        state: m.state,
        name: m.dish?.name ?? null,
        corrected: !!m.corrected,
        time: isTime(m.time) ? m.time : null,
        intake: mealIntake(m),
    }));
    const eatenMeals = meals.filter(m => isEaten(m.state));
    const skipped = meals.filter(m => m.state === 'skipped').length;
    const complete = meals.length > 0 && meals.every(m => m.state !== 'unknown' && m.state !== 'elsewhere');
    const totals: Values = {};
    const floor: Values = {};
    for (const n of NUTRIENTS) {
        const known = eatenMeals.map(m => m.intake[n]).filter((v): v is number => v !== undefined);
        if (known.length) floor[n] = sum(known);
        if (complete && eatenMeals.length > 0 && known.length === eatenMeals.length) totals[n] = sum(known);
    }
    return {
        date: day.date,
        status: day.status,
        meals,
        complete,
        eaten: eatenMeals.length,
        skipped,
        allSkipped: complete && eatenMeals.length === 0 && skipped > 0,
        totals,
        floor,
    };
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export interface Average {
    /** Unrounded; null when no day has a known total. */
    value: number | null;
    /** The denominator: days with a known total. */
    days: number;
    /** At least MINIMUM.average days. */
    enough: boolean;
}

export interface MealAverage {
    value: number;
    /** Eaten meals of this type with a known value. */
    meals: number;
}

export interface Coverage {
    days: {
        selected: number;
        excluded: number;
        beforeJoin: number;
        eligible: number;
        complete: number;
        incomplete: number;
        allSkipped: number;
    };
    /** Breakfast, lunch and dinner on eligible days. Snacks are counted on their own. */
    meals: {
        total: number;
        fromPlan: number;
        ate: number;
        half: number;
        elsewhere: number;
        skipped: number;
        unknown: number;
        /** Meals whose state is the person's correction, whatever the answer. */
        corrected: number;
    };
    snacks: { count: number; unknownValues: number };
    /** Eaten meals (snacks included) with a known value, out of eaten meals. */
    nutrients: Record<Nutrient, { known: number; eaten: number }>;
}

export interface DayValue {
    date: string;
    value: number;
}

export interface SeriesPoint {
    date: string;
    /** Null for a gap: never plotted as 0. */
    value: number | null;
    status: 'known' | 'incomplete' | 'all_skipped' | 'missing_value' | 'excluded' | 'before_join';
}

export interface WeekPoint {
    /** Monday of the week. */
    week: string;
    value: number | null;
    days: number;
}

export interface Contributor {
    name: string;
    total: number;
    /** Share of the nutrient's known intake, 0–1. */
    share: number;
}

export interface MacroSplit {
    /** Days with known protein, carbs and fat totals. */
    days: number;
    /** Shares of the energy from the three, 0–1 each. */
    protein: number;
    carbs: number;
    fat: number;
}

export interface Patterns {
    /** Breakfast, lunch and dinner dishes eaten, most eaten first. */
    dishes: { name: string; count: number }[];
    distinctDishes: number;
    eatenWithDish: number;
    /** Distinct dishes ÷ eaten meals with a dish, 0–1; null without meals. */
    variety: number | null;
    /** Snacks with a name, most eaten first. */
    snacks: { name: string; count: number }[];
    breakfastSkip: { skipped: number; total: number };
    /** Skipped main meals ÷ main meals eaten or skipped. */
    skipRate: { skipped: number; total: number };
    weekdayWeekend: {
        weekday: Record<'kcal' | 'protein_g', Average>;
        weekend: Record<'kcal' | 'protein_g', Average>;
        enough: boolean;
    };
    /** Median HH:MM for each slot with at least MINIMUM.mealTimes timed meals. */
    mealTimes: Partial<Record<Slot, { median: string; count: number }>>;
    /** Eaten meals with at least `threshold` g of protein, out of eaten meals with a known protein value. */
    proteinRich: { count: number; meals: number; threshold: number };
}

export interface PeriodResult {
    days: DayResult[];
    averages: Record<Nutrient, Average>;
    /** All known intake on eligible days, incomplete days included. Never compared with a target. */
    totals: Values;
    mealAverages: Record<Slot, Partial<Record<Nutrient, MealAverage>>>;
    coverage: Coverage;
    confidence: Record<Nutrient, Confidence | null>;
    highLow: Partial<Record<Nutrient, { highest: DayValue[]; lowest: DayValue[] }>>;
    contributors: Partial<Record<Nutrient, Contributor[]>>;
    daily: Record<Nutrient, SeriesPoint[]>;
    weekly: Record<Nutrient, WeekPoint[]>;
    macroSplit: MacroSplit | null;
    patterns: Patterns;
}

function averageOf(values: number[]): Average {
    const days = values.length;
    return { value: days ? sum(values) / days : null, days, enough: days >= MINIMUM.average };
}

/** Monday of the date's week. */
export function weekOf(date: string): string {
    const d = new Date(`${date}T00:00:00Z`);
    const back = (d.getUTCDay() + 6) % 7;
    return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

const isWeekend = (date: string) => {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return day === 0 || day === 6;
};

/** Medium needs 7 days with a known total and the value known for 70% of eaten meals; estimates stay low. */
export function confidenceFor(n: Nutrient, days: number, known: number, eaten: number): Confidence | null {
    if (days < MINIMUM.average) return null;
    if (isMicro(n)) return 'low';
    return days >= MEDIUM_CONFIDENCE.days && eaten > 0 && known / eaten >= MEDIUM_CONFIDENCE.coverage ? 'medium' : 'low';
}

/**
 * Everything worked out for one period. `inputs` holds every day of the
 * period in order, left-out ones included (they only count as left out).
 */
export function periodNutrition(inputs: DayInput[]): PeriodResult {
    const days = inputs.map(dayNutrition);
    const eligible = days.filter(d => d.status === 'eligible');
    const eatenMeals = eligible.flatMap(d => d.meals.filter(m => isEaten(m.state)));

    const averages = {} as Record<Nutrient, Average>;
    const totals: Values = {};
    const daily = {} as Record<Nutrient, SeriesPoint[]>;
    const weekly = {} as Record<Nutrient, WeekPoint[]>;
    const highLow: PeriodResult['highLow'] = {};
    const confidence = {} as Record<Nutrient, Confidence | null>;
    const nutrientCoverage = {} as Coverage['nutrients'];
    const contributors: PeriodResult['contributors'] = {};

    for (const n of NUTRIENTS) {
        const known = eligible.filter(d => d.totals[n] !== undefined);
        averages[n] = averageOf(known.map(d => d.totals[n] as number));
        if (eligible.some(d => d.floor[n] !== undefined)) totals[n] = sum(eligible.map(d => d.floor[n] ?? 0));

        daily[n] = days.map(d => ({
            date: d.date,
            value: d.totals[n] ?? null,
            status:
                d.status !== 'eligible' ? d.status
                : d.totals[n] !== undefined ? 'known'
                : d.allSkipped ? 'all_skipped'
                : !d.complete ? 'incomplete'
                : 'missing_value',
        }));

        const byWeek = new Map<string, number[]>();
        for (const d of eligible) {
            const week = weekOf(d.date);
            if (!byWeek.has(week)) byWeek.set(week, []);
            if (d.totals[n] !== undefined) byWeek.get(week)!.push(d.totals[n] as number);
        }
        weekly[n] = [...byWeek.entries()].map(([week, vals]) => ({
            week,
            value: vals.length ? sum(vals) / vals.length : null,
            days: vals.length,
        }));

        if (known.length >= MINIMUM.highLow) {
            const sorted = known
                .map(d => ({ date: d.date, value: d.totals[n] as number }))
                .sort((a, b) => b.value - a.value || byName(a.date, b.date));
            highLow[n] = { highest: sorted.slice(0, 3), lowest: sorted.slice(-3).reverse() };
        }

        const withValue = eatenMeals.filter(m => m.intake[n] !== undefined);
        nutrientCoverage[n] = { known: withValue.length, eaten: eatenMeals.length };
        confidence[n] = confidenceFor(n, known.length, withValue.length, eatenMeals.length);

        const byDish = new Map<string, Contributor>();
        let intakeSum = 0;
        for (const m of withValue) {
            if (!m.name) continue;
            const v = m.intake[n] as number;
            const key = dishKey(m.name);
            const entry = byDish.get(key) ?? { name: m.name, total: 0, share: 0 };
            entry.total += v;
            byDish.set(key, entry);
            intakeSum += v;
        }
        if (intakeSum > 0) {
            contributors[n] = [...byDish.values()]
                .map(c => ({ ...c, share: c.total / intakeSum }))
                .sort((a, b) => b.total - a.total || byName(a.name, b.name))
                .slice(0, 5);
        }
    }

    const mealAverages = {} as PeriodResult['mealAverages'];
    for (const slot of SLOTS) {
        mealAverages[slot] = {};
        const meals = eatenMeals.filter(m => m.slot === slot);
        for (const n of NUTRIENTS) {
            const vals = meals.map(m => m.intake[n]).filter((v): v is number => v !== undefined);
            if (vals.length) mealAverages[slot][n] = { value: sum(vals) / vals.length, meals: vals.length };
        }
    }

    const main = eligible.flatMap(d => d.meals.filter(m => isMainSlot(m.slot)));
    const snacks = eligible.flatMap(d => d.meals.filter(m => m.slot === 'snack' && isEaten(m.state)));
    const count = (state: CountedState) => main.filter(m => m.state === state).length;
    const coverage: Coverage = {
        days: {
            selected: days.length,
            excluded: days.filter(d => d.status === 'excluded').length,
            beforeJoin: days.filter(d => d.status === 'before_join').length,
            eligible: eligible.length,
            complete: eligible.filter(d => d.complete).length,
            incomplete: eligible.filter(d => !d.complete).length,
            allSkipped: eligible.filter(d => d.allSkipped).length,
        },
        meals: {
            total: main.length,
            fromPlan: count('from_plan'),
            ate: count('ate'),
            half: count('half'),
            elsewhere: count('elsewhere'),
            skipped: count('skipped'),
            unknown: count('unknown'),
            corrected: main.filter(m => m.corrected).length,
        },
        snacks: { count: snacks.length, unknownValues: snacks.filter(m => m.state === 'elsewhere').length },
        nutrients: nutrientCoverage,
    };

    return {
        days,
        averages,
        totals,
        mealAverages,
        coverage,
        confidence,
        highLow,
        contributors,
        daily,
        weekly,
        macroSplit: macroSplitOf(eligible),
        patterns: patternsOf(eligible),
    };
}

/** Share of energy from protein (4 kcal/g), carbs (4) and fat (9), over days where all three are known. */
function macroSplitOf(eligible: DayResult[]): MacroSplit | null {
    const days = eligible.filter(d => d.totals.protein_g !== undefined && d.totals.carbs_g !== undefined && d.totals.fat_g !== undefined);
    if (days.length < MINIMUM.average) return null;
    const protein = sum(days.map(d => d.totals.protein_g as number)) * 4;
    const carbs = sum(days.map(d => d.totals.carbs_g as number)) * 4;
    const fat = sum(days.map(d => d.totals.fat_g as number)) * 9;
    const energy = protein + carbs + fat;
    if (energy <= 0) return null;
    return { days: days.length, protein: protein / energy, carbs: carbs / energy, fat: fat / energy };
}

function patternsOf(eligible: DayResult[]): Patterns {
    const dishCounts = new Map<string, { name: string; count: number }>();
    const snackCounts = new Map<string, { name: string; count: number }>();
    let eatenWithDish = 0;
    let breakfastSkipped = 0;
    let breakfastTotal = 0;
    let skipped = 0;
    let mainCounted = 0;
    let proteinRich = 0;
    let proteinKnown = 0;
    const times = new Map<Slot, number[]>();
    const tally = (map: Map<string, { name: string; count: number }>, name: string) => {
        const key = dishKey(name);
        const entry = map.get(key) ?? { name, count: 0 };
        entry.count++;
        map.set(key, entry);
    };

    for (const day of eligible) {
        for (const m of day.meals) {
            const main = isMainSlot(m.slot);
            if (main && (isEaten(m.state) || m.state === 'skipped')) {
                mainCounted++;
                if (m.state === 'skipped') skipped++;
                if (m.slot === 'breakfast') {
                    breakfastTotal++;
                    if (m.state === 'skipped') breakfastSkipped++;
                }
            }
            if (!isEaten(m.state)) continue;
            if (m.time) {
                if (!times.has(m.slot)) times.set(m.slot, []);
                times.get(m.slot)!.push(toMinutes(m.time));
            }
            if (m.intake.protein_g !== undefined) {
                proteinKnown++;
                if (m.intake.protein_g >= PROTEIN_RICH_MEAL_G) proteinRich++;
            }
            if (!m.name || m.state === 'elsewhere') continue;
            if (!main) {
                tally(snackCounts, m.name);
                continue;
            }
            eatenWithDish++;
            tally(dishCounts, m.name);
        }
    }
    const ranked = (map: Map<string, { name: string; count: number }>) =>
        [...map.values()].sort((a, b) => b.count - a.count || byName(a.name, b.name));
    const dishes = ranked(dishCounts);

    const part = (weekend: boolean, n: 'kcal' | 'protein_g') =>
        averageOf(eligible.filter(d => isWeekend(d.date) === weekend && d.totals[n] !== undefined).map(d => d.totals[n] as number));
    const weekday = { kcal: part(false, 'kcal'), protein_g: part(false, 'protein_g') };
    const weekend = { kcal: part(true, 'kcal'), protein_g: part(true, 'protein_g') };

    const mealTimes: Patterns['mealTimes'] = {};
    for (const slot of SLOTS) {
        const list = times.get(slot);
        if (!list || list.length < MINIMUM.mealTimes) continue;
        const sorted = [...list].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        mealTimes[slot] = { median: fromMinutes(median), count: list.length };
    }

    return {
        dishes,
        distinctDishes: dishes.length,
        eatenWithDish,
        variety: eatenWithDish ? dishes.length / eatenWithDish : null,
        snacks: ranked(snackCounts),
        breakfastSkip: { skipped: breakfastSkipped, total: breakfastTotal },
        skipRate: { skipped, total: mainCounted },
        weekdayWeekend: {
            weekday,
            weekend,
            enough: weekday.kcal.days >= MINIMUM.weekPart && weekend.kcal.days >= MINIMUM.weekPart,
        },
        mealTimes,
        proteinRich: { count: proteinRich, meals: proteinKnown, threshold: PROTEIN_RICH_MEAL_G },
    };
}

/** Days with a known protein total that reached 80% of the target; null without a target or such days. */
export function proteinConsistency(result: PeriodResult, target: number | null | undefined): { reached: number; days: number } | null {
    if (!target) return null;
    const known = result.days.filter(d => d.status === 'eligible' && d.totals.protein_g !== undefined);
    if (known.length === 0) return null;
    return { reached: known.filter(d => (d.totals.protein_g as number) >= 0.8 * target).length, days: known.length };
}

export interface Comparison {
    /** The previous period has no eligible day at all. */
    nothingEarlier: boolean;
    averages: Record<Nutrient, { current: Average; previous: Average; enough: boolean; change: number | null }>;
    variety: { current: number | null; previous: number | null };
    skipRate: { current: number | null; previous: number | null };
}

/** The previous period against this one: an average is compared only with MINIMUM.comparison days in each. */
export function comparePeriods(current: PeriodResult, previous: PeriodResult): Comparison {
    const averages = {} as Comparison['averages'];
    for (const n of NUTRIENTS) {
        const c = current.averages[n];
        const p = previous.averages[n];
        const enough = c.days >= MINIMUM.comparison && p.days >= MINIMUM.comparison;
        averages[n] = { current: c, previous: p, enough, change: enough && c.value !== null && p.value !== null ? c.value - p.value : null };
    }
    const rate = (r: { skipped: number; total: number }) => (r.total ? r.skipped / r.total : null);
    return {
        nothingEarlier: previous.coverage.days.eligible === 0,
        averages,
        variety: { current: current.patterns.variety, previous: previous.patterns.variety },
        skipRate: { current: rate(current.patterns.skipRate), previous: rate(previous.patterns.skipRate) },
    };
}
