'use server';

/**
 * Food profile, sharing, reminder and "Delete my food data", as server
 * actions (public endpoints). The person always comes from the verified
 * session and changes only their own record; hired cooks keep none.
 * Everything the browser sends is checked in src/lib/server/foodAnalysis.ts
 * and src/lib/server/foodLog.ts.
 */

import { authorizeHousehold } from '../server/guards';
import { deleteMyFoodData as deleteFor, saveFoodProfile as saveFor, setFoodSharing as shareFor } from '../server/foodAnalysis';
import { setFoodReminder as remindFor, snoozeFoodReminder as snoozeFor } from '../server/foodLog';
import type { ProfileSaveResult } from './types';

const ROLES = ['user', 'member'] as const;

/** Save the food profile and typed targets (every field optional). */
export async function saveFoodProfile(input: { profile: Record<string, unknown>; overrides: Record<string, unknown> }): Promise<ProfileSaveResult> {
    const access = await authorizeHousehold('saveFoodProfile', undefined, ROLES);
    if (!access) return { ok: false, error: 'auth' };
    return saveFor(access.user, input && typeof input === 'object' ? input : {});
}

/** Members: let the household owner see your analysis (not your profile, targets or insights). */
export async function setFoodSharing(on: boolean): Promise<boolean> {
    const access = await authorizeHousehold('setFoodSharing', undefined, ['member']);
    if (!access) return false;
    return shareFor(access.user, on === true).catch(() => false);
}

/** Switch the weekly "check what you ate" reminder on or off. */
export async function setFoodReminder(weekly: boolean): Promise<boolean> {
    const access = await authorizeHousehold('setFoodReminder', undefined, ROLES);
    if (!access) return false;
    return remindFor(access.user, weekly === true).catch(() => false);
}

/** "Not now" on the dashboard reminder. */
export async function snoozeFoodReminder(): Promise<boolean> {
    const access = await authorizeHousehold('snoozeFoodReminder', undefined, ROLES);
    if (!access) return false;
    return snoozeFor(access.user).catch(() => false);
}

/** Delete the profile, targets, corrections, snacks and saved results in one step. */
export async function deleteMyFoodData(): Promise<boolean> {
    const access = await authorizeHousehold('deleteMyFoodData', undefined, ROLES);
    if (!access) return false;
    return deleteFor(access.user).catch(err => {
        console.error('[foodAnalysis] deleting food data failed:', err);
        return false;
    });
}
