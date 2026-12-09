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
    /** HH:MM, when the person said when they ate (optional, never for a skip). */
    time?: string;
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

/** A time of day written as HH:MM (24-hour). */
export const isMealTime = (value: unknown): value is string =>
    typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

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
    const correction: Correction = dish ? { answer: value.answer, dish } : { answer: value.answer };
    if (value.answer !== 'skipped' && isMealTime(value.time)) correction.time = value.time;
    return correction;
}

// ---------------------------------------------------------------------------
// Corrections
// ---------------------------------------------------------------------------

export interface CorrectionInput {
    date: string;
    slot: MealSlot;
    /** null clears the correction: the meal counts as planned again (or as skipped, if marked Skipping). */
    answer: CorrectionAnswer | null;
    /** Optional HH:MM for an eaten meal. */
    time?: string;
}

/** A correction sent by the browser, checked against `today`; null when anything is off. */
export function parseCorrectionInput(input: unknown, today: string): CorrectionInput | null {
    if (!isObject(input)) return null;
    const { date, slot, answer, time } = input;
    if (!canCorrect(date, today) || !isMealSlot(slot)) return null;
    if (answer !== null && !isCorrectionAnswer(answer)) return null;
    if (time !== undefined && time !== null && time !== '' && !isMealTime(time)) return null;
    return isMealTime(time) && answer && answer !== 'skipped' ? { date, slot, answer, time } : { date, slot, answer };
}

/** Answers that make sense for a meal: "Ate it" and "Ate half" need a planned dish. */
export function answersFor(planned: { name: string } | null): CorrectionAnswer[] {
    return CORRECTION_ANSWERS.filter(answer => !NEEDS_DISH.has(answer) || planned !== null);
}

/** The correction to store for an answer; null when the answer needs a planned dish and there was none. */
export function buildCorrection(answer: CorrectionAnswer, planned: DishCopy | null, time?: string | null): Correction | null {
    const when = answer !== 'skipped' && isMealTime(time) ? { time } : {};
    if (!NEEDS_DISH.has(answer)) return { answer, ...when };
    return planned ? { answer, dish: planned, ...when } : null;
}

function sameDish(a: DishCopy | undefined, b: DishCopy | undefined): boolean {
    if (!a || !b) return a === b;
    return a.name === b.name && a.source === b.source && a.kcal === b.kcal && NUTRIENT_KEYS.every(key => a[key] === b[key]);
}

/** Whether saving `next` over `current` would change nothing. */
export function sameCorrection(current: Correction | null, next: Correction | null): boolean {
    if (!current || !next) return current === next;
    return current.answer === next.answer && sameDish(current.dish, next.dish) && (current.time ?? null) === (next.time ?? null);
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

// ---------------------------------------------------------------------------
// Snacks and extras
// ---------------------------------------------------------------------------

export const MAX_SNACKS_PER_DAY = 8;
export const SNACK_SOURCES = ['catalog', 'menu', 'other'] as const;
/** catalog: the reviewed snack list; menu: a dish from the household's menu; other: values unknown. */
export type SnackSource = (typeof SNACK_SOURCES)[number];
const SNACK_MICROS = [
    'sugar_g', 'sodium_mg', 'iron_mg', 'calcium_mg', 'potassium_mg', 'magnesium_mg', 'vitamin_b12_mcg',
    'vitamin_d_mcg', 'vitamin_c_mg', 'folate_mcg', 'zinc_mg',
] as const;

/** A snack or extra the person added to a day. Values are one serving's, copied when it was added. */
export interface Snack extends Nutrients {
    id: string;
    /** Empty for an "Other snack" the person didn't name. */
    name: string;
    source: SnackSource;
    portion: 1 | 0.5;
    kcal?: number;
    micronutrients?: Partial<Record<(typeof SNACK_MICROS)[number], number>>;
    time?: string;
}

export interface SnackInput {
    date: string;
    source: SnackSource;
    /** The catalog entry, for a catalog snack. */
    catalogId?: string;
    /** The dish name, for a menu dish or a named "Other snack". */
    name?: string;
    portion: 1 | 0.5;
    time?: string;
}

const isSnackSource = (value: unknown): value is SnackSource => (SNACK_SOURCES as readonly unknown[]).includes(value);
const SNACK_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** A snack sent by the browser, checked against `today`; null when anything is off. */
export function parseSnackInput(input: unknown, today: string): SnackInput | null {
    if (!isObject(input)) return null;
    const { date, source, catalogId, name, portion, time } = input;
    if (!canCorrect(date, today) || !isSnackSource(source)) return null;
    if (portion !== 1 && portion !== 0.5) return null;
    if (time !== undefined && time !== null && time !== '' && !isMealTime(time)) return null;
    const out: SnackInput = { date, source, portion };
    if (isMealTime(time)) out.time = time;
    if (source === 'catalog') {
        if (typeof catalogId !== 'string' || !SNACK_ID.test(catalogId)) return null;
        out.catalogId = catalogId;
    } else {
        const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
        if (source === 'menu' && !dishName(clean)) return null;
        if (clean) out.name = clean;
    }
    return out;
}

/** Stored snacks of one day (documents may be old or hand-edited). */
export function readSnacks(value: unknown): Snack[] {
    if (!Array.isArray(value)) return [];
    const out: Snack[] = [];
    for (const item of value.slice(0, MAX_SNACKS_PER_DAY)) {
        if (!isObject(item) || typeof item.id !== 'string' || !SNACK_ID.test(item.id) || !isSnackSource(item.source)) continue;
        const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
        if (item.source !== 'other' && !name) continue;
        const snack: Snack = { id: item.id, name, source: item.source, portion: item.portion === 0.5 ? 0.5 : 1 };
        if (item.source !== 'other') {
            const kcal = kcalOf(item.kcal);
            if (kcal !== undefined) snack.kcal = kcal;
            for (const key of NUTRIENT_KEYS) if (isAmount(item[key])) snack[key] = item[key] as number;
            if (isObject(item.micronutrients)) {
                const micros: Snack['micronutrients'] = {};
                for (const key of SNACK_MICROS) if (isAmount(item.micronutrients[key])) micros[key] = item.micronutrients[key] as number;
                if (Object.keys(micros).length) snack.micronutrients = micros;
            }
        }
        if (isMealTime(item.time)) snack.time = item.time;
        out.push(snack);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Reminders to check "What I ate" (off by default)
// ---------------------------------------------------------------------------

/** The reminder comes back this many days after "What I ate" was last opened. */
export const REMINDER_DAYS = 7;
/** "Not now" hides it for this many days. */
export const REMINDER_SNOOZE_DAYS = 2;

export interface ReminderState {
    weekly: boolean;
    /** Hidden until this date (India time). */
    snoozedUntil: string | null;
    /** When "What I ate" was last opened. */
    lastReviewed: string | null;
}

export function readReminder(value: unknown): ReminderState {
    const r = isObject(value) ? value : {};
    return {
        weekly: r.weekly === true,
        snoozedUntil: isIsoDate(r.snoozed_until) ? r.snoozed_until : null,
        lastReviewed: isIsoDate(r.last_reviewed) ? r.last_reviewed : null,
    };
}

/** Whether to show the reminder today: switched on, a week since the last look, and not snoozed. */
export function reminderDue(state: ReminderState, today: string): boolean {
    if (!state.weekly) return false;
    if (state.snoozedUntil && today < state.snoozedUntil) return false;
    return !state.lastReviewed || today >= addDays(state.lastReviewed, REMINDER_DAYS);
}
