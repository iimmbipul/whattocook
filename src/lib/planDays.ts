/**
 * Turns one day of a diet-plan template (category_templates/{diet}.plan) into
 * the household's day document. Pure functions with no imports, so they can be
 * unit-tested directly with `node --test` (tests/planDays.test.mjs).
 *
 * A template day always has names and calories (what the AI generates and
 * saves). It may also hold full meals under breakfast / lunch / dinner, as a
 * template pasted into the admin JSON editor does. Those details used to be
 * dropped, so households saw dishes without ingredients or steps.
 */

const SLOTS = ['breakfast', 'lunch', 'dinner'] as const;
type Slot = (typeof SLOTS)[number];

/** Same value as PLACEHOLDER_MEAL_NAME in mealSlots.ts (this file has no imports). */
const NOT_SET = 'Not Set';

/** A template day as stored: flat fields, full meals, or both. */
export interface PlanDay {
    day?: number | string;
    _id?: string;
    breakfast_name?: string;
    lunch_name?: string;
    dinner_name?: string;
    breakfast_cal?: number;
    lunch_cal?: number;
    dinner_cal?: number;
    breakfast?: unknown;
    lunch?: unknown;
    dinner?: unknown;
}

export interface PlanMealTranslation {
    item_name: string;
    ingredients?: string[];
    cooking_instructions?: string[];
}

export interface PlanMeal {
    item_name: string;
    calories: number;
    recipe_url: string;
    image_url: string;
    prep_time_minutes: number;
    is_vegetarian: boolean;
    ingredients: string[];
    cooking_instructions: string[];
    nutrients?: { protein_g: number; fiber_g: number; carbs_g: number; fat_g: number };
    translations?: Record<string, PlanMealTranslation>;
}

export interface HouseholdPlanDay {
    id: string;
    total_calories: number;
    breakfast: PlanMeal;
    lunch: PlanMeal;
    dinner: PlanMeal;
}

const MAX_LINES = 60;
const MAX_LINE_LENGTH = 1000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const lines = (v: unknown): string[] =>
    Array.isArray(v) ? v.map(text).filter(Boolean).slice(0, MAX_LINES).map(s => s.slice(0, MAX_LINE_LENGTH)) : [];

/** "01" to "31", or null when the entry is not a usable day. */
export function planDayId(day: unknown): string | null {
    if (!isObject(day)) return null;
    for (const value of [day.day, day._id]) {
        const s = typeof value === 'number' ? String(value) : text(value);
        if (!/^\d{1,2}$/.test(s)) continue;
        const n = Number(s);
        if (n >= 1 && n <= 31) return String(n).padStart(2, '0');
    }
    return null;
}

function nutrientsOf(v: unknown): PlanMeal['nutrients'] {
    if (!isObject(v)) return undefined;
    const { protein_g, fiber_g, carbs_g, fat_g } = v;
    const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
    return ok(protein_g) && ok(fiber_g) && ok(carbs_g) && ok(fat_g) ? { protein_g, fiber_g, carbs_g, fat_g } : undefined;
}

function translationsOf(v: unknown, ingredients: string[], steps: string[]): PlanMeal['translations'] {
    if (!isObject(v)) return undefined;
    const out: Record<string, PlanMealTranslation> = {};
    for (const [locale, entry] of Object.entries(v)) {
        if (!/^[a-z]{2}$/.test(locale) || !isObject(entry)) continue;
        const item_name = text(entry.item_name);
        if (!item_name) continue;
        // A list is kept only when it covers every line; otherwise the card
        // falls back to the English one (an empty list would hide it).
        const ing = lines(entry.ingredients), cook = lines(entry.cooking_instructions);
        out[locale] = {
            item_name,
            ...(ing.length > 0 && ing.length === ingredients.length ? { ingredients: ing } : {}),
            ...(cook.length > 0 && cook.length === steps.length ? { cooking_instructions: cook } : {}),
        };
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function planMeal(day: PlanDay, slot: Slot, isVegetarian: boolean): PlanMeal {
    const flatName = text(day[`${slot}_name`]);
    const stored = isObject(day[slot]) ? (day[slot] as Record<string, unknown>) : null;
    const storedName = text(stored?.item_name);
    // Details are used only for the dish they were written for.
    const full = stored && storedName && (!flatName || flatName === storedName) ? stored : null;

    const ingredients = lines(full?.ingredients);
    const steps = lines(full?.cooking_instructions);
    const nutrients = nutrientsOf(full?.nutrients);
    const translations = translationsOf(full?.translations, ingredients, steps);
    return {
        item_name: flatName || storedName || NOT_SET,
        calories: amount(day[`${slot}_cal`]) || amount(full?.calories),
        recipe_url: text(full?.recipe_url),
        image_url: text(full?.image_url),
        prep_time_minutes: Math.round(amount(full?.prep_time_minutes)),
        is_vegetarian: typeof full?.is_vegetarian === 'boolean' ? full.is_vegetarian : isVegetarian,
        ingredients,
        cooking_instructions: steps,
        ...(nutrients ? { nutrients } : {}),
        ...(translations ? { translations } : {}),
    };
}

/** The household day for a template day, or null when the entry is not a usable day. */
export function householdDayFromPlan(day: PlanDay, isVegetarian: boolean): HouseholdPlanDay | null {
    const id = planDayId(day);
    if (!id) return null;
    const [breakfast, lunch, dinner] = SLOTS.map(slot => planMeal(day, slot, isVegetarian));
    return { id, total_calories: Math.round(breakfast.calories + lunch.calories + dinner.calories), breakfast, lunch, dinner };
}

/** All usable days of a template plan. */
export function householdDaysFromPlan(plan: unknown, isVegetarian: boolean): HouseholdPlanDay[] {
    if (!Array.isArray(plan)) return [];
    return plan.map(day => householdDayFromPlan(day as PlanDay, isVegetarian)).filter((d): d is HouseholdPlanDay => d !== null);
}
