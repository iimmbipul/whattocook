import type { CorrectionAnswer, MealSlot, SnackSource } from './logic';

/** One meal in the "What I ate" list. */
export interface FoodLogMeal {
    slot: MealSlot;
    /** The dish planned for it: saved with the day once the day is over, live for today. Null when nothing was planned. */
    dish: { name: string; kcal?: number } | null;
    /** Marked Skipping on the meal card before the day ended. */
    skipping: boolean;
    /** The person's correction, if they made one. */
    correction: CorrectionAnswer | null;
    /** HH:MM, when the person said when they ate. */
    time: string | null;
}

/** A snack or extra the person added to a day. */
export interface FoodLogSnack {
    id: string;
    /** Empty for an unnamed "Other snack". */
    name: string;
    source: SnackSource;
    portion: 1 | 0.5;
    kcal?: number;
    time: string | null;
}

export interface FoodLogDay {
    date: string;
    meals: FoodLogMeal[];
    snacks: FoodLogSnack[];
}

/** Today and the days before it that can still be corrected, newest first. */
export interface FoodLogWeek {
    /** India-time date the list was worked out for. */
    today: string;
    days: FoodLogDay[];
}

export type CorrectionResult =
    | { ok: true; correction: CorrectionAnswer | null; time: string | null }
    | { ok: false; error: 'auth' | 'invalid' | 'not-eligible' | 'no-dish' | 'failed' };

/** Snacks a person can pick from: the reviewed list and dishes from their household's recent menu. */
export interface SnackChoices {
    catalog: { id: string; name: string; kcal?: number; serving?: string }[];
    menu: { name: string; kcal?: number }[];
}

export type SnackResult =
    | { ok: true; snacks: FoodLogSnack[] }
    | { ok: false; error: 'auth' | 'invalid' | 'not-eligible' | 'not-found' | 'full' | 'failed' };
