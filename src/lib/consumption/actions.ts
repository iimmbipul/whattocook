'use server';

/**
 * Meal corrections, as a server action (a public endpoint). The person always
 * comes from the verified session: owners and members correct only their own
 * meals, and hired cooks keep no food record. Everything the browser sends is
 * checked in src/lib/server/foodLog.ts.
 *
 * The "What I ate" list loads through GET /api/food-log instead, so it runs
 * alongside the page's other loads (the browser runs server actions one at a
 * time).
 */

import { authorizeHousehold } from '../server/guards';
import { saveFoodCorrection } from '../server/foodLog';
import type { CorrectionResult } from './types';

/** Correct a meal from today or the 14 days before it; `answer: null` undoes the correction. */
export async function correctMeal(input: { date: string; slot: string; answer: string | null }): Promise<CorrectionResult> {
    const access = await authorizeHousehold('correctMeal', undefined, ['user', 'member']);
    if (!access) return { ok: false, error: 'auth' };
    return saveFoodCorrection(access.user, input && typeof input === 'object' ? input : {});
}
