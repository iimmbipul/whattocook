/**
 * A household's meals live in two kinds of documents: a day of the month ("08",
 * or "8" in older households) that repeats every month, and a date
 * ("2026-12-08") that replaces it on that date. Pure functions with no imports,
 * so they can be unit-tested directly with `node --test` (tests/mealDays.test.mjs).
 */

const SLOTS = ['breakfast', 'lunch', 'dinner'] as const;
type Slot = (typeof SLOTS)[number];
type Day = Partial<Record<Slot, unknown>>;

/** PLACEHOLDER_MEAL_NAME in mealSlots.ts, in lower case (this file has no imports). */
const NOT_SET = 'not set';

/** Whether a document ID is a day of the month rather than a date. */
export const isMonthlyDayId = (id: string): boolean => /^\d{1,2}$/.test(id);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A monthly day without what belongs to a single date: who skips, guests,
 * calendar events and chef hand-offs. Until March 2026 skips were saved on the
 * monthly day, so without this an old skip comes back every month.
 */
export function asMonthlyDay<T extends object>(data: T): T {
    const day = { ...data } as Record<string, unknown>;
    delete day.attendance;
    delete day.guests;
    delete day.calendarEvents;
    if (isObject(day.responsibility)) {
        const responsibility = { ...day.responsibility };
        delete responsibility.breakfastLunchOriginalId;
        delete responsibility.dinnerOriginalId;
        day.responsibility = responsibility;
    }
    return day as T;
}

/** The chefs assigned on a day, or null when there are none. */
export function chefsOf(data: unknown): { breakfastLunchId?: string; dinnerId?: string } | null {
    const responsibility = isObject(data) && isObject(data.responsibility) ? data.responsibility : {};
    const { breakfastLunchId, dinnerId } = responsibility;
    const chefs = {
        ...(typeof breakfastLunchId === 'string' && breakfastLunchId ? { breakfastLunchId } : {}),
        ...(typeof dinnerId === 'string' && dinnerId ? { dinnerId } : {}),
    };
    return Object.keys(chefs).length > 0 ? chefs : null;
}

/** Days by date or zero-padded day of the month. Later sources win; within one, "08" wins over "8". */
export function mergeDays<T extends { id: string }>(...sources: T[][]): Map<string, T> {
    const days = new Map<string, T>();
    for (const source of sources) {
        const unpaddedFirst = [...source].sort((a, b) => Number(a.id.length > 1) - Number(b.id.length > 1));
        for (const day of unpaddedFirst) {
            days.set(isMonthlyDayId(day.id) ? day.id.padStart(2, '0') : day.id, day);
        }
    }
    return days;
}

/** Dates (YYYY-MM-DD) on this day of the month, from `from` over the next `months` months. */
export function upcomingDates(dayId: string, from: string, months = 12): string[] {
    const day = Number(dayId);
    const [year, month] = from.split('-').map(Number);
    if (!isMonthlyDayId(dayId) || day < 1 || day > 31 || !year || !month) return [];
    const dates: string[] = [];
    for (let i = 0; i <= months; i++) {
        const d = new Date(Date.UTC(year, month - 1 + i, day));
        if (d.getUTCDate() !== day) continue; // e.g. there is no 31 February
        const date = d.toISOString().slice(0, 10);
        if (date >= from) dates.push(date);
    }
    return dates;
}

const dishName = (meal: unknown): string => {
    const name = isObject(meal) && typeof meal.item_name === 'string' ? meal.item_name.trim().toLowerCase() : '';
    return name === NOT_SET ? '' : name;
};

/**
 * Which changes to a monthly day also apply to a date that has its own
 * document: slots still holding the old monthly dish, or nothing. A dish
 * chosen for that date stays.
 */
export function changesForDate(changes: Day, oldMonthly: Day | null, date: Day): Day {
    const out: Day = {};
    for (const slot of SLOTS) {
        if (changes[slot] === undefined) continue;
        const current = dishName(date[slot]);
        if (!current || current === dishName(oldMonthly?.[slot])) out[slot] = changes[slot];
    }
    return out;
}
