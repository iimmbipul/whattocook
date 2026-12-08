/**
 * What each person ate, for the food analysis. Shared by the server and the
 * browser.
 *
 * Nobody has to log anything. A past meal counts as eaten, one serving of the
 * dish planned that day, unless the person marked it Skipping. Anyone who
 * wants more accurate numbers can correct today and the 14 days before it:
 * Ate it, Ate half, Skipped or Ate something else.
 *
 * Each past day's dishes are saved once as a plan snapshot, so a later change
 * to the plan (a new diet plan, an edited monthly day) can't rewrite what was
 * planned.
 *
 * Pure functions with no imports, so they can be unit-tested directly with
 * `node --test` (tests/consumption.test.mjs). Firestore access lives in
 * src/lib/server/foodLog.ts.
 */

export type MealSlot = 'breakfast' | 'lunch' | 'dinner';
export const MEAL_SLOTS: readonly MealSlot[] = ['breakfast', 'lunch', 'dinner'];

/** Corrections cover today and this many days before it. */
export const CORRECTION_DAYS = 14;
/** At most this many missed past days are saved when someone opens the app after a gap. */
export const SNAPSHOT_CATCH_UP_DAYS = 14;

export const CORRECTION_ANSWERS = ['ate', 'half', 'skipped', 'elsewhere'] as const;
export type CorrectionAnswer = (typeof CORRECTION_ANSWERS)[number];

/** Answers that count the planned dish, so they need one and keep a copy of it. */
const NEEDS_DISH: ReadonlySet<CorrectionAnswer> = new Set<CorrectionAnswer>(['ate', 'half']);

/** PLACEHOLDER_MEAL_NAME in mealSlots.ts (this file has no imports). */
const NOT_SET = 'Not Set';
const MAX_NAME_LENGTH = 120;

const NUTRIENT_KEYS = ['protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;
type NutrientKey = (typeof NUTRIENT_KEYS)[number];
export type Nutrients = Partial<Record<NutrientKey, number>>;

/** A planned dish with the values one serving counts for. A value the dish doesn't have is left out, never 0. */
export interface DishCopy extends Nutrients {
    name: string;
    kcal?: number;
    /** Where protein, carbs, fat and fiber came from: the dish itself, or the master-menu dish with the same name. */
    source: 'dish' | 'master';
}

/** The dishes planned for one past day. A slot is missing when nothing was planned ("Not Set"). */
export interface PlanSnapshot {
    date: string;
    breakfast?: DishCopy;
    lunch?: DishCopy;
    dinner?: DishCopy;
}

/** One person's correction of one meal. "Ate it" and "Ate half" keep a copy of the dish they mean. */
export interface Correction {
    answer: CorrectionAnswer;
    dish?: DishCopy;
}

/**
 * How a meal counts in the analysis:
 *   planned    today or later, so not counted yet
 *   from_plan  a past meal nobody corrected: one serving of the planned dish
 *   ate        corrected to "Ate it": one serving
 *   half       corrected to "Ate half": half a serving
 *   elsewhere  corrected to "Ate something else": eaten, values unknown
 *   skipped    marked Skipping before the day ended, or corrected to "Skipped"
 *   unknown    a past meal with nothing planned and no correction
 */
export type MealState = 'planned' | 'from_plan' | CorrectionAnswer | 'unknown';

/** What the "What I ate" list shows on a meal's chip. */
export type ChipState = 'from_plan' | 'skipping' | 'not_set' | CorrectionAnswer;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const oneDecimal = (n: number) => Math.round(n * 10) / 10;

/** A real calendar date written as YYYY-MM-DD. */
export function isIsoDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(`${value}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Calendar arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function addDays(date: string, days: number): string {
    const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
    return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

export const isMealSlot = (value: unknown): value is MealSlot =>
    value === 'breakfast' || value === 'lunch' || value === 'dinner';

export const isCorrectionAnswer = (value: unknown): value is CorrectionAnswer =>
    (CORRECTION_ANSWERS as readonly unknown[]).includes(value);

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** Days that can be corrected, newest first: today and the CORRECTION_DAYS before it, none before `since`. */
export function correctionDates(today: string, since?: string | null): string[] {
    const dates = Array.from({ length: CORRECTION_DAYS + 1 }, (_, i) => addDays(today, -i));
    return since ? dates.filter(date => date >= since) : dates;
}

/** Whether `date` can be corrected on `today`: not in the future and at most CORRECTION_DAYS back. */
export function canCorrect(date: unknown, today: string): date is string {
    return isIsoDate(date) && date <= today && date >= addDays(today, -CORRECTION_DAYS);
}

/**
 * Past days still without a snapshot, oldest first: at most `days` days
 * back, never today (it isn't over), and none before the household started.
 */
export function snapshotDatesToSave(
    today: string,
    saved: Iterable<string>,
    { since = null, days = SNAPSHOT_CATCH_UP_DAYS }: { since?: string | null; days?: number } = {},
): string[] {
    const have = new Set(saved);
    const missing: string[] = [];
    for (let back = days; back >= 1; back--) {
        const date = addDays(today, -back);
        if ((!since || date >= since) && !have.has(date)) missing.push(date);
    }
    return missing;
}

// ---------------------------------------------------------------------------
// Dish values
// ---------------------------------------------------------------------------

/** The same dish across menus: case and spacing don't matter. */
export const dishKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

function dishName(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const name = value.trim().slice(0, MAX_NAME_LENGTH);
    return name && name !== NOT_SET ? name : null;
}

/** Calories per serving, or undefined when not known (missing or 0). */
function kcalOf(value: unknown): number | undefined {
    return isAmount(value) && value > 0 ? Math.round(value) : undefined;
}

/** Protein, carbs, fat and fiber from a stored `nutrients` object; null when it holds none (missing or all 0). */
function nutrientsOf(value: unknown): Nutrients | null {
    if (!isObject(value)) return null;
    const out: Nutrients = {};
    for (const key of NUTRIENT_KEYS) {
        if (isAmount(value[key])) out[key] = oneDecimal(value[key] as number);
    }
    return Object.values(out).some(v => (v ?? 0) > 0) ? out : null;
}

export interface MasterNutrition {
    kcal?: number;
    nutrients: Nutrients;
}
export type MasterIndex = ReadonlyMap<string, MasterNutrition>;

/**
 * Values of master-menu (menu_templates) dishes, by dish name. Only dishes
 * with their own protein, carbs, fat or fiber are kept. When a name appears
 * more than once, the first one wins, so pass the days in a fixed order.
 */
export function masterIndex(days: readonly unknown[]): Map<string, MasterNutrition> {
    const index = new Map<string, MasterNutrition>();
    for (const day of days) {
        if (!isObject(day)) continue;
        for (const slot of MEAL_SLOTS) {
            const item = day[slot];
            if (!isObject(item)) continue;
            const name = dishName(item.item_name);
            const nutrients = nutrientsOf(item.nutrients);
            if (!name || !nutrients || index.has(dishKey(name))) continue;
            const kcal = kcalOf(item.calories);
            index.set(dishKey(name), kcal === undefined ? { nutrients } : { kcal, nutrients });
        }
    }
    return index;
}

/** Drops fields with no value: Firestore refuses `undefined`. */
function withoutEmpty<T extends object>(value: T): T {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * The values one serving of a planned dish counts for. The dish's own come
 * first. When it has no protein, carbs, fat or fiber, those of the master-menu
 * dish with the same name are used. Otherwise only its calories count.
 * Null for an empty or "Not Set" slot.
 */
export function dishNutrition(item: unknown, master?: MasterIndex | null): DishCopy | null {
    if (!isObject(item)) return null;
    const name = dishName(item.item_name);
    if (!name) return null;
    const kcal = kcalOf(item.calories);
    const own = nutrientsOf(item.nutrients);
    if (own) return withoutEmpty<DishCopy>({ name, kcal, ...own, source: 'dish' });
    const fallback = master?.get(dishKey(name));
    if (fallback) return withoutEmpty<DishCopy>({ name, kcal: kcal ?? fallback.kcal, ...fallback.nutrients, source: 'master' });
    return withoutEmpty<DishCopy>({ name, kcal, source: 'dish' });
}

/** A past day's snapshot from the meal planned for it (a day with nothing planned has no slots). */
export function planSnapshot(date: string, meal: unknown, master?: MasterIndex | null): PlanSnapshot {
    const snapshot: PlanSnapshot = { date };
    if (!isObject(meal)) return snapshot;
    for (const slot of MEAL_SLOTS) {
        const dish = dishNutrition(meal[slot], master);
        if (dish) snapshot[slot] = dish;
    }
    return snapshot;
}

// ---------------------------------------------------------------------------
// Reading what is stored (documents may be old or hand-edited)
// ---------------------------------------------------------------------------

export function readDish(value: unknown): DishCopy | null {
    if (!isObject(value)) return null;
    const name = dishName(value.name);
    if (!name) return null;
    const dish: DishCopy = { name, source: value.source === 'master' ? 'master' : 'dish' };
    const kcal = kcalOf(value.kcal);
    if (kcal !== undefined) dish.kcal = kcal;
    for (const key of NUTRIENT_KEYS) {
        if (isAmount(value[key])) dish[key] = value[key] as number;
    }
    return dish;
}

export function readSnapshot(date: string, data: unknown): PlanSnapshot {
    const snapshot: PlanSnapshot = { date };
    if (!isObject(data)) return snapshot;
    for (const slot of MEAL_SLOTS) {
        const dish = readDish(data[slot]);
        if (dish) snapshot[slot] = dish;
    }
    return snapshot;
}

/** A stored correction; null when there is none or it can't be read. */
export function readCorrection(value: unknown): Correction | null {
    if (!isObject(value) || !isCorrectionAnswer(value.answer)) return null;
    const dish = NEEDS_DISH.has(value.answer) ? readDish(value.dish) : null;
    return dish ? { answer: value.answer, dish } : { answer: value.answer };
}

// ---------------------------------------------------------------------------
// Corrections
// ---------------------------------------------------------------------------

export interface CorrectionInput {
    date: string;
    slot: MealSlot;
    /** null clears the correction: the meal counts as planned again (or as skipped, if marked Skipping). */
    answer: CorrectionAnswer | null;
}

/** A correction sent by the browser, checked against `today`; null when anything is off. */
export function parseCorrectionInput(input: unknown, today: string): CorrectionInput | null {
    if (!isObject(input)) return null;
    const { date, slot, answer } = input;
    if (!canCorrect(date, today) || !isMealSlot(slot)) return null;
    if (answer !== null && !isCorrectionAnswer(answer)) return null;
    return { date, slot, answer };
}

/** Answers that make sense for a meal: "Ate it" and "Ate half" need a planned dish. */
export function answersFor(planned: { name: string } | null): CorrectionAnswer[] {
    return CORRECTION_ANSWERS.filter(answer => !NEEDS_DISH.has(answer) || planned !== null);
}

/** The correction to store for an answer; null when the answer needs a planned dish and there was none. */
export function buildCorrection(answer: CorrectionAnswer, planned: DishCopy | null): Correction | null {
    if (!NEEDS_DISH.has(answer)) return { answer };
    return planned ? { answer, dish: planned } : null;
}

function sameDish(a: DishCopy | undefined, b: DishCopy | undefined): boolean {
    if (!a || !b) return a === b;
    return a.name === b.name && a.source === b.source && a.kcal === b.kcal && NUTRIENT_KEYS.every(key => a[key] === b[key]);
}

/** Whether saving `next` over `current` would change nothing. */
export function sameCorrection(current: Correction | null, next: Correction | null): boolean {
    if (!current || !next) return current === next;
    return current.answer === next.answer && sameDish(current.dish, next.dish);
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

/**
 * How one meal counts. A correction always wins. Otherwise a meal today or
 * later is only planned, a meal marked Skipping is skipped, a planned dish is
 * eaten from the plan, and a past meal with nothing planned is unknown.
 */
export function mealState({
    date,
    today,
    planned,
    skipping,
    correction,
}: {
    date: string;
    today: string;
    planned: DishCopy | null;
    skipping: boolean;
    correction?: Correction | null;
}): MealState {
    if (correction) return correction.answer;
    if (date >= today) return 'planned';
    if (skipping) return 'skipped';
    return planned ? 'from_plan' : 'unknown';
}

/** The chip in "What I ate": the correction, or "From plan" / "Skipping" until there is one. */
export function chipState({
    planned,
    skipping,
    correction,
}: {
    planned: { name: string } | null;
    skipping: boolean;
    correction: CorrectionAnswer | null;
}): ChipState {
    if (correction) return correction;
    if (skipping) return 'skipping';
    return planned ? 'from_plan' : 'not_set';
}
