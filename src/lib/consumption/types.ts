import type { CorrectionAnswer, MealSlot } from './logic';

/** One meal in the "What I ate" list. */
export interface FoodLogMeal {
    slot: MealSlot;
    /** The dish planned for it: saved with the day once the day is over, live for today. Null when nothing was planned. */
    dish: { name: string; kcal?: number } | null;
    /** Marked Skipping on the meal card before the day ended. */
    skipping: boolean;
    /** The person's correction, if they made one. */
    correction: CorrectionAnswer | null;
}

export interface FoodLogDay {
    date: string;
    meals: FoodLogMeal[];
}

/** Today and the days before it that can still be corrected, newest first. */
export interface FoodLogWeek {
    /** India-time date the list was worked out for. */
    today: string;
    days: FoodLogDay[];
}

export type CorrectionResult =
    | { ok: true; correction: CorrectionAnswer | null }
    | { ok: false; error: 'auth' | 'invalid' | 'not-eligible' | 'no-dish' | 'failed' };
