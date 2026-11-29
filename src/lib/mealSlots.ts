/**
 * Meal slots (breakfast, lunch, dinner) of a day. Pure functions with no
 * imports, shared by the dashboard and the server, and unit-tested.
 */

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

/** Name stored for a slot nobody has planned yet (generated plans and new days use it). */
export const PLACEHOLDER_MEAL_NAME = 'Not Set';

/** Whether a slot holds a real dish (not missing, blank or the "Not Set" placeholder). */
export function isPlannedMeal(item: unknown): boolean {
    if (!item || typeof item !== 'object') return false;
    const name = (item as { item_name?: unknown }).item_name;
    return typeof name === 'string' && name.trim() !== '' && name.trim() !== PLACEHOLDER_MEAL_NAME;
}

/** An unplanned slot, with every field the meal card reads. */
export function emptyMeal() {
    return {
        item_name: PLACEHOLDER_MEAL_NAME,
        ingredients: [] as string[],
        recipe_url: '',
        image_url: '',
        calories: 0,
        prep_time_minutes: 0,
        is_vegetarian: false,
    };
}

/** The day's calories: the sum over its planned slots. */
export function dayTotalCalories(day: Partial<Record<MealSlot, unknown>> | null | undefined): number {
    if (!day) return 0;
    let total = 0;
    for (const slot of MEAL_SLOTS) {
        const item = day[slot];
        if (!isPlannedMeal(item)) continue;
        const calories = (item as { calories?: unknown }).calories;
        if (typeof calories === 'number' && Number.isFinite(calories) && calories > 0) total += calories;
    }
    return Math.round(total);
}

/** "Monday" for a YYYY-MM-DD date; "Unknown" for a day-of-month template. */
export function weekdayOf(dateId: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateId)) return 'Unknown';
    const d = new Date(`${dateId}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? 'Unknown' : d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}
