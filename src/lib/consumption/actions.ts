'use server';

/**
 * Meal corrections and snacks, as server actions (public endpoints). The
 * person always comes from the verified session: owners and members change
 * only their own record, and hired cooks keep none. Everything the browser
 * sends is checked in src/lib/server/foodLog.ts.
 *
 * The "What I ate" list loads through GET /api/food-log instead, so it runs
 * alongside the page's other loads (the browser runs server actions one at a
 * time).
 */

import { authorizeHousehold } from '../server/guards';
import { addSnack as addSnackFor, removeSnack as removeSnackFor, saveFoodCorrection } from '../server/foodLog';
import type { CorrectionResult, SnackResult } from './types';

const plain = (input: unknown) => (input && typeof input === 'object' ? input : {});

/** Correct a meal from today or the 14 days before it; `answer: null` undoes the correction. `time` is optional HH:MM. */
export async function correctMeal(input: { date: string; slot: string; answer: string | null; time?: string | null }): Promise<CorrectionResult> {
    const access = await authorizeHousehold('correctMeal', undefined, ['user', 'member']);
    if (!access) return { ok: false, error: 'auth' };
    return saveFoodCorrection(access.user, plain(input));
}

/** Add a snack or extra to one of the last 15 days. */
export async function addSnack(input: {
    date: string;
    source: string;
    catalogId?: string;
    name?: string;
    portion: number;
    time?: string | null;
}): Promise<SnackResult> {
    const access = await authorizeHousehold('addSnack', undefined, ['user', 'member']);
    if (!access) return { ok: false, error: 'auth' };
    return addSnackFor(access.user, plain(input));
}

/** Remove a snack the person added. */
export async function removeSnack(input: { date: string; id: string }): Promise<SnackResult> {
    const access = await authorizeHousehold('removeSnack', undefined, ['user', 'member']);
    if (!access) return { ok: false, error: 'auth' };
    return removeSnackFor(access.user, plain(input));
}
