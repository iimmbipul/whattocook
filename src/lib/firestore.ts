'use server';

import { db, collection, doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp, getDocs, writeBatch } from './server/db';
import { MealDocument, MealItem } from '@/types/meal';
import { createNotification } from './notifications';
import { syncMealCalendarAsync } from './calendarSync';
import { canEditMeal, getTodayDate } from './permissions';
import { getHouseholdMemberIds, resetHouseholdResponsibilities as resetResponsibilitiesFor } from './server/household';
import { getSessionUser } from './server/currentUser';
import { recordAdminAction } from './server/audit';
import { bumpFoodLogVersion } from './server/foodLog';
import { masterNutrition } from './server/masterMenu';
import { dishKey } from './consumption/logic';
import { localTime } from './ratings/logic';
import { dayTotalCalories, emptyMeal, isPlannedMeal, weekdayOf } from './mealSlots';
import { asMonthlyDay, changesForDate, isMonthlyDayId, mergeDays, upcomingDates } from './mealDays';
import {
    authorizeAppAdmin,
    authorizeHousehold,
    isFullDateId,
    isHouseholdParticipant,
    isValidMealId,
} from './server/guards';

/**
 * Every export below is a server action, i.e. a public endpoint. Each one
 * resolves the household (and acting user) from the verified session and
 * rejects a `householdId` / `userId` argument that doesn't match it; the
 * arguments are kept for backward compatibility. Notification `actor`s are
 * likewise rebuilt from the session — a passed actor only signals "notify".
 */

export type NotificationActor = { uid: string; name: string };

/**
 * Template collection — the read-only default menu that all new households see.
 * Admin can edit this via the Admin JSON Editor.
 */
const TEMPLATES_COLLECTION = 'menu_templates';

type MealType = 'breakfast' | 'lunch' | 'dinner';
const MEAL_TYPES: readonly MealType[] = ['breakfast', 'lunch', 'dinner'];
const isMealType = (v: unknown): v is MealType => MEAL_TYPES.includes(v as MealType);

/** Only the meal contents may be changed through updateMeal. */
function pickMealUpdates(updates: unknown): Partial<MealDocument> | null {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) return null;
    const src = updates as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of MEAL_TYPES) {
        if (src[key] === undefined) continue;
        const item = src[key];
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        // master_values is added for display when a meal is loaded; it's never stored.
        const stored = { ...(item as Record<string, unknown>) };
        delete stored.master_values;
        out[key] = stored;
    }
    if (src.total_calories !== undefined) {
        if (typeof src.total_calories !== 'number' || !Number.isFinite(src.total_calories)) return null;
        out.total_calories = src.total_calories;
    }
    return Object.keys(out).length > 0 ? (out as Partial<MealDocument>) : null;
}

/** Display names that end up in notification payloads. */
function cleanName(name: unknown): string {
    return typeof name === 'string' ? name.slice(0, 120) : '';
}

/**
 * Returns the Firestore collection name for a specific household's meals.
 * Each household gets its own collection so edits are isolated.
 */
function getHouseholdCollection(householdId: string): string {
    return `households/${householdId}/meals`;
}

/**
 * Safely parse a Firestore timestamp into a JS Date.
 * Handles: real Firestore Timestamp, plain {seconds, nanoseconds} object, and ISO strings.
 */
function resolveTimestamp(value: any): Date {
    if (!value) return new Date();
    if (typeof value.toDate === 'function') return value.toDate();          // Firestore Timestamp
    if (typeof value.seconds === 'number') return new Date(value.seconds * 1000); // plain {seconds}
    if (typeof value === 'string') return new Date(value);                   // ISO string
    return new Date();
}

/**
 * Helper to get the Document ID from a date — always returns zero-padded 2-digit string.
 * Accepts: "2026-01-31" → "31" | "01" → "01" | "1" → "01" | "31" → "31"
 */
function getDayId(dateString: string): string {
    // Already a 1 or 2 digit number (with or without leading zero)
    if (/^\d{1,2}$/.test(dateString)) {
        return parseInt(dateString, 10).toString().padStart(2, '0');
    }
    // Full ISO date e.g. "2026-01-31"
    const parts = dateString.split('-');
    if (parts.length === 3) {
        return parseInt(parts[2], 10).toString().padStart(2, '0');
    }
    const date = new Date(dateString);
    if (!isNaN(date.getTime())) {
        return date.getDate().toString().padStart(2, '0');
    }
    return dateString;
}

/**
 * Parse a raw Firestore document snapshot into a MealDocument. Monthly days
 * come without what belongs to a single date (see asMonthlyDay).
 */
function parseMealDoc(docSnap: any): MealDocument {
    const raw = docSnap.data();
    const data = isMonthlyDayId(docSnap.id) ? asMonthlyDay(raw) : raw;
    return {
        ...data,
        id: docSnap.id, // not a stored "id", which a copied day can get wrong
        created_at: resolveTimestamp(data.created_at),
        updated_at: resolveTimestamp(data.updated_at),
    } as MealDocument;
}

/**
 * Candidate doc refs for `id` in priority order: the ID itself, then its
 * unpadded form for day-of-month IDs ("07" → "7"). Full dates have no
 * unpadded form (parseInt("2026-03-17") would yield the meaningless "2026").
 */
function candidatesFor(collectionName: string, id: string): Array<[string, string]> {
    const candidates: Array<[string, string]> = [[collectionName, id]];
    if (/^\d{1,2}$/.test(id)) {
        const unpadded = parseInt(id, 10).toString();
        if (unpadded !== id) candidates.push([collectionName, unpadded]);
    }
    return candidates;
}

/**
 * Read all candidates in one parallel round trip and return the first that
 * exists, honouring the given priority order. Replaces chains of sequential
 * getDoc calls, where every miss cost another full Firestore round trip.
 */
async function firstExistingDoc(candidates: Array<[string, string]>): Promise<MealDocument | null> {
    const seen = new Set<string>();
    const unique = candidates.filter(([c, id]) => {
        const key = `${c}/${id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    const snaps = await Promise.all(unique.map(([c, id]) => getDoc(doc(db, c, id))));
    const hit = snaps.find(snap => snap.exists());
    return hit ? parseMealDoc(hit) : null;
}

// ─────────────────────────────────────────────────────────────
// READ operations — household first, template fallback
// ─────────────────────────────────────────────────────────────

/**
 * Get a meal document by date (YYYY-MM-DD) for a specific household.
 * Tries the household collection specific date first, then the household generic day, then template.
 */
export async function getMealByDate(date: string, householdId?: string): Promise<MealDocument | null> {
    try {
        const access = await authorizeHousehold('getMealByDate', householdId);
        if (!access || !isValidMealId(date)) return null;
        return await lookupMealByDate(date, access.householdId);
    } catch (error) {
        console.error('Error fetching meal by date:', error);
        return null;
    }
}

/**
 * Meals for several days (YYYY-MM-DD) in one call: a single authorization
 * check, then all lookups in parallel. Used to prefetch the dashboard's date
 * strip; calling getMealByDate per day would re-check the session each time.
 */
export async function getMealsByDates(
    dates: string[],
    householdId?: string
): Promise<Record<string, MealDocument | null>> {
    try {
        const access = await authorizeHousehold('getMealsByDates', householdId);
        if (!access || !Array.isArray(dates)) return {};
        const valid = Array.from(new Set(
            dates.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && isValidMealId(d))
        )).slice(0, 31);
        const meals = await Promise.all(valid.map(d =>
            lookupMealByDate(d, access.householdId).catch(error => {
                console.error('Error fetching meal by date:', error);
                return null;
            })
        ));
        return Object.fromEntries(valid.map((d, i) => [d, meals[i]]));
    } catch (error) {
        console.error('Error fetching meals by dates:', error);
        return {};
    }
}

/**
 * Unguarded lookup — callers must authorize the household first. Not exported:
 * every export of this 'use server' module is a public endpoint.
 */
async function lookupMealByDate(date: string, householdId: string): Promise<MealDocument | null> {
    const hhCollection = getHouseholdCollection(householdId);
    const docId = getDayId(date);

    // Same priority as always — 1. specific date in household (e.g. 2026-03-17),
    // 2. generic day in household, 3. master template — but the candidates are
    // fetched in parallel instead of one sequential read per miss.
    const meal = await firstExistingDoc([
        ...candidatesFor(hhCollection, date),
        ...candidatesFor(hhCollection, docId),
        ...candidatesFor(TEMPLATES_COLLECTION, docId),
    ]);
    return withMasterValues(meal);
}

const hasOwnNutrients = (item: MealItem | undefined) =>
    !!item?.nutrients && ['protein_g', 'carbs_g', 'fat_g', 'fiber_g'].some(k => Number(item.nutrients?.[k as keyof MealItem['nutrients']]) > 0);

/**
 * Dishes with no protein, carbs, fat or fiber of their own get the values of
 * the master-menu dish with the same name, as `master_values`, for the meal
 * card. Display only: the stored meal is unchanged, and updateMeal drops the
 * field if it's ever sent back. The master menu is cached for ten minutes.
 */
async function withMasterValues(meal: MealDocument | null): Promise<MealDocument | null> {
    if (!meal) return meal;
    const missing = MEAL_TYPES.filter(slot => typeof meal[slot]?.item_name === 'string' && meal[slot].item_name.trim() && !hasOwnNutrients(meal[slot]));
    if (missing.length === 0) return meal;
    let master;
    try {
        master = await masterNutrition();
    } catch (error) {
        console.warn('Master menu values unavailable for the meal card:', error);
        return meal;
    }
    const out: MealDocument = { ...meal };
    for (const slot of missing) {
        const found = master.get(dishKey(meal[slot].item_name));
        if (!found) continue;
        const n = found.nutrients;
        out[slot] = {
            ...meal[slot],
            master_values: {
                ...(found.kcal !== undefined ? { calories: found.kcal } : {}),
                protein_g: n.protein_g ?? 0,
                carbs_g: n.carbs_g ?? 0,
                fat_g: n.fat_g ?? 0,
                fiber_g: n.fiber_g ?? 0,
            },
        };
    }
    return out;
}

/**
 * Get today's meal for a household
 */
export async function getTodayMeal(householdId?: string): Promise<MealDocument | null> {
    const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    return getMealByDate(today, householdId);
}

/**
 * Get tomorrow's meal for a household
 */
export async function getTomorrowMeal(householdId?: string): Promise<MealDocument | null> {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowDate = tomorrow.toISOString().split('T')[0]; // YYYY-MM-DD
    return getMealByDate(tomorrowDate, householdId);
}

// ─────────────────────────────────────────────────────────────
// COPY-ON-WRITE: Ensure household doc exists before writing
// ─────────────────────────────────────────────────────────────

/**
 * Ensure a meal document exists in the household collection.
 * If it doesn't, copies it from the template collection or generic fallback.
 * Returns true if the doc exists (or was successfully copied).
 */
async function ensureHouseholdDoc(docId: string, householdId: string): Promise<boolean> {
    const hhCollection = getHouseholdCollection(householdId);
    const hhRef = doc(db, hhCollection, docId);
    const hhSnap = await getDoc(hhRef);

    if (hhSnap.exists()) return true;

    // It doesn't exist. We need to copy from fallback.
    let fallbackDoc = null;
    const isFullDate = /^\d{4}-\d{2}-\d{2}$/.test(docId);

    if (isFullDate) {
        const dayId = getDayId(docId);
        // Household generic day (padded, then unpadded), then the template —
        // looked up in one parallel round trip.
        fallbackDoc = await firstExistingDoc([
            ...candidatesFor(hhCollection, dayId),
            ...candidatesFor(TEMPLATES_COLLECTION, dayId),
        ]);
    } else {
        // Just day ID, fallback is template
        fallbackDoc = await firstExistingDoc(candidatesFor(TEMPLATES_COLLECTION, docId));
    }

    if (!fallbackDoc) {
        // Nothing planned for this day anywhere (adding a meal to an empty
        // day): start from three unplanned slots, which the dashboard shows
        // as "Add breakfast" etc.
        fallbackDoc = {
            id: docId,
            date: isFullDate ? docId : "unknown",
            day_of_week: weekdayOf(docId),
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
            total_calories: 0,
            breakfast: emptyMeal(),
            lunch: emptyMeal(),
            dinner: emptyMeal(),
        };
    }

    const { id, created_at, updated_at, ...rest } = fallbackDoc;
    await setDoc(hhRef, {
        ...rest,
        date: isFullDate ? docId : rest.date,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });

    return true;
}

// ─────────────────────────────────────────────────────────────
// WRITE operations — always target the household collection
// ─────────────────────────────────────────────────────────────

/**
 * The household's document for a day of the month: "09", or "9" when that is
 * the one an older household has.
 */
async function monthlyDocId(dayId: string, householdId: string): Promise<string> {
    const unpadded = parseInt(dayId, 10).toString();
    if (unpadded === dayId) return dayId;
    const hhCollection = getHouseholdCollection(householdId);
    const [paddedSnap, unpaddedSnap] = await Promise.all([
        getDoc(doc(db, hhCollection, dayId)),
        getDoc(doc(db, hhCollection, unpadded)),
    ]);
    return !paddedSnap.exists() && unpaddedSnap.exists() ? unpadded : dayId;
}

/**
 * Update a meal document in the household collection.
 */
export async function updateMeal(
    mealId: string,
    updates: Partial<MealDocument>,
    householdId?: string,
    applyToAllMonths: boolean = false,
    actor?: NotificationActor
): Promise<boolean> {
    try {
        // Cooks are view-only; past dates are locked (same rule as the UI).
        const access = await authorizeHousehold('updateMeal', householdId, ['user', 'member']);
        if (!access || !isValidMealId(mealId)) return false;
        if (isFullDateId(mealId) && !canEditMeal(access.user.role, mealId)) {
            console.warn(`[authz] updateMeal: rejected — ${mealId} is in the past`);
            return false;
        }
        const allowedUpdates = pickMealUpdates(updates);
        if (!allowedUpdates) return false;
        updates = allowedUpdates;
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;
        applyToAllMonths = applyToAllMonths === true;

        const isFullDate = /^\d{4}-\d{2}-\d{2}$/.test(mealId);
        const everyMonth = applyToAllMonths && isFullDate;
        const docId = isFullDate && !everyMonth ? mealId : await monthlyDocId(getDayId(mealId), householdId);

        await ensureHouseholdDoc(docId, householdId);

        const hhCollection = getHouseholdCollection(householdId);
        const mealRef = doc(db, hhCollection, docId);

        // Capture previous name(s) so the notification can render "from → to".
        const prevSnap = await getDoc(mealRef);
        const prevData = prevSnap.exists() ? (prevSnap.data() as MealDocument) : null;

        // The day's total follows its meals (it used to keep the old value after an edit).
        const batch = writeBatch(db);
        batch.update(mealRef, {
            ...updates,
            total_calories: dayTotalCalories({ ...(prevData ?? {}), ...updates }),
            updated_at: serverTimestamp(),
        });

        // A date with its own document hides the monthly day, so an every-month
        // change goes there too: always on the edited date, and on upcoming
        // dates that don't have a dish of their own.
        const changedDates = isFullDate ? [mealId] : [];
        if (everyMonth) {
            const dates = [...new Set([mealId, ...upcomingDates(getDayId(mealId), getTodayDate())])];
            const snaps = await Promise.all(dates.map(d => getDoc(doc(db, hhCollection, d))));
            for (const snap of snaps) {
                if (!snap.exists()) continue;
                const data = snap.data() as MealDocument;
                const changes = snap.id === mealId ? updates : changesForDate(updates, prevData, data);
                if (Object.keys(changes).length === 0) continue;
                batch.update(snap.ref, {
                    ...changes,
                    total_calories: dayTotalCalories({ ...data, ...changes }),
                    updated_at: serverTimestamp(),
                });
                if (snap.id !== mealId) changedDates.push(snap.id);
            }
        }
        await batch.commit();

        const notify = async () => {
            if (!actor) return;
            for (const type of ['breakfast', 'lunch', 'dinner'] as const) {
                const next = (updates as any)?.[type] as MealItem | undefined;
                if (!next) continue;
                const prev = prevData?.[type] as MealItem | undefined;
                if (prev && prev.item_name === next.item_name) continue;
                await createNotification(access.householdId, {
                    type: 'meal_updated',
                    actorId: actor.uid,
                    actorName: actor.name,
                    date: isFullDate ? mealId : undefined,
                    mealType: type,
                    payload: {
                        // Empty when the slot had no dish: the bell says "added" instead of "updated".
                        fromName: isPlannedMeal(prev) ? prev!.item_name : '',
                        toName: next.item_name,
                        applyToAllMonths: applyToAllMonths ? 1 : 0,
                    },
                });
            }
        };

        // Notifications and the calendar push are independent, so run them
        // side by side instead of one after the other. Push updated meal
        // details to the chef's Google Calendar (only meaningful for
        // specific-date docs; template days are skipped).
        const syncCalendars = async () => {
            // One at a time, to go easy on Google's API.
            for (const date of changedDates) await syncMealCalendarAsync(access.householdId, date);
        };
        await Promise.all([notify(), syncCalendars()]);

        return true;
    } catch (error) {
        console.error('Error updating meal:', error);
        return false;
    }
}

/**
 * Toggle meal attendance for a user (Skip/Eat) — writes to household collection.
 */
export async function toggleMealAttendance(
    mealId: string,
    mealType: 'breakfast' | 'lunch' | 'dinner',
    userId: string,
    isSkipping: boolean,
    householdId?: string,
    actor?: NotificationActor
): Promise<boolean> {
    try {
        // You can only mark your own attendance.
        const access = await authorizeHousehold('toggleMealAttendance', householdId, ['user', 'member']);
        if (!access || !isFullDateId(mealId) || !isMealType(mealType)) return false;
        if (userId && userId !== access.user.uid) {
            console.warn(`[authz] toggleMealAttendance: rejected — ${access.user.uid} tried to change ${userId}`);
            return false;
        }
        userId = access.user.uid;
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;
        isSkipping = isSkipping === true;

        const docId = mealId; // Always specific date
        await ensureHouseholdDoc(docId, householdId);

        const hhCollection = getHouseholdCollection(householdId);
        const mealRef = doc(db, hhCollection, docId);

        const mealSnap = await getDoc(mealRef);
        if (!mealSnap.exists()) return false;

        const data = mealSnap.data() as MealDocument;
        const currentAttendance = data.attendance || {};
        const userAttendance = currentAttendance[userId] || { breakfast: true, lunch: true, dinner: true };

        userAttendance[mealType] = !isSkipping;

        // Only this person's attendance, so a change made to the day meanwhile isn't undone.
        await updateDoc(mealRef, { [`attendance.${userId}`]: userAttendance });

        const resp = data.responsibility || {};
        const isBLSlot = mealType === 'breakfast' || mealType === 'lunch';
        const slot: 'breakfastLunchId' | 'dinnerId' | null = isBLSlot
            ? 'breakfastLunchId'
            : mealType === 'dinner'
                ? 'dinnerId'
                : null;

        console.log('[toggleMealAttendance]', { mealId, mealType, userId, isSkipping, slot, responsibility: data.responsibility });
        if (slot) {
            if (isSkipping) {
                // Hand off only when the chef will actually miss the whole
                // slot. For the combined breakfast+lunch slot that means
                // both meals are skipped; skipping just one still leaves
                // them cooking for the other, so keep the assignment.
                const skipsWholeSlot = slot === 'breakfastLunchId'
                    ? userAttendance.breakfast === false && userAttendance.lunch === false
                    : userAttendance.dinner === false;
                if (resp[slot] === userId && skipsWholeSlot) {
                    await reassignSkippedSlot(docId, slot, householdId, userId);
                }
            } else {
                // Coming back to eat: if this user was the original chef
                // before a skip-triggered handoff, restore the slot to them.
                const originalField = slot === 'breakfastLunchId'
                    ? 'breakfastLunchOriginalId'
                    : 'dinnerOriginalId';
                if (resp[originalField] === userId) {
                    await updateDoc(mealRef, {
                        [`responsibility.${slot}`]: userId,
                        [`responsibility.${originalField}`]: deleteField(),
                    });
                }
            }
        }

        // The notification, the calendar sync and the food log are independent;
        // run them in parallel. Attendance toggles can hand off / restore a chef
        // assignment (see reassignSkippedSlot) — that has already been written
        // above — so the sync reflects the current owner of the slot. A skip
        // changes what the food analysis counts, so the person's food log
        // version goes up; the skip itself is saved even if that fails.
        await Promise.all([
            bumpFoodLogVersion(householdId, userId).catch(err =>
                console.warn('[toggleMealAttendance] food log version not bumped:', err)),
            actor
                ? createNotification(householdId, {
                    type: isSkipping ? 'meal_skipped' : 'meal_unskipped',
                    actorId: actor.uid,
                    actorName: actor.name,
                    date: mealId,
                    mealType,
                    payload: {
                        mealName: (data as any)?.[mealType]?.item_name ?? '',
                    },
                })
                : undefined,
            syncMealCalendarAsync(householdId, mealId),
        ]);

        return true;
    } catch (error) {
        console.error('Error toggling attendance:', error);
        return false;
    }
}

/**
 * Add one guest under a member for a specific meal on a given date.
 */
export async function addGuest(
    mealId: string,
    mealType: 'breakfast' | 'lunch' | 'dinner',
    userId: string,
    householdId?: string,
    actor?: NotificationActor
): Promise<boolean> {
    try {
        // Guests are recorded under the signed-in member only.
        const access = await authorizeHousehold('addGuest', householdId, ['user', 'member']);
        if (!access || !isFullDateId(mealId) || !isMealType(mealType)) return false;
        if (userId && userId !== access.user.uid) {
            console.warn(`[authz] addGuest: rejected — ${access.user.uid} tried to add under ${userId}`);
            return false;
        }
        userId = access.user.uid;
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;

        const docId = mealId;
        await ensureHouseholdDoc(docId, householdId);

        const hhCollection = getHouseholdCollection(householdId);
        const mealRef = doc(db, hhCollection, docId);

        const mealSnap = await getDoc(mealRef);
        if (!mealSnap.exists()) return false;

        const data = mealSnap.data() as MealDocument;
        const guests = data.guests || {};
        const userGuests = guests[userId] || {};
        const current = userGuests[mealType] || 0;

        await updateDoc(mealRef, {
            [`guests.${userId}.${mealType}`]: current + 1,
        });

        if (actor) {
            await createNotification(householdId, {
                type: 'guest_added',
                actorId: actor.uid,
                actorName: actor.name,
                date: mealId,
                mealType,
                payload: {
                    mealName: (data as any)?.[mealType]?.item_name ?? '',
                    newCount: current + 1,
                },
            });
        }

        return true;
    } catch (error) {
        console.error('Error adding guest:', error);
        return false;
    }
}

/**
 * Remove one guest under a member for a specific meal on a given date.
 * No-op if the member has no guests recorded for that meal.
 */
export async function removeGuest(
    mealId: string,
    mealType: 'breakfast' | 'lunch' | 'dinner',
    userId: string,
    householdId?: string,
    actor?: NotificationActor
): Promise<boolean> {
    try {
        const access = await authorizeHousehold('removeGuest', householdId, ['user', 'member']);
        if (!access || !isFullDateId(mealId) || !isMealType(mealType)) return false;
        if (userId && userId !== access.user.uid) {
            console.warn(`[authz] removeGuest: rejected — ${access.user.uid} tried to remove under ${userId}`);
            return false;
        }
        userId = access.user.uid;
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;

        const docId = mealId;
        await ensureHouseholdDoc(docId, householdId);

        const hhCollection = getHouseholdCollection(householdId);
        const mealRef = doc(db, hhCollection, docId);

        const mealSnap = await getDoc(mealRef);
        if (!mealSnap.exists()) return false;

        const data = mealSnap.data() as MealDocument;
        const current = data.guests?.[userId]?.[mealType] ?? 0;
        if (current <= 0) return false;

        const next = current - 1;
        await updateDoc(mealRef, {
            [`guests.${userId}.${mealType}`]: next > 0 ? next : deleteField(),
        });

        if (actor) {
            await createNotification(householdId, {
                type: 'guest_removed',
                actorId: actor.uid,
                actorName: actor.name,
                date: mealId,
                mealType,
                payload: {
                    mealName: (data as any)?.[mealType]?.item_name ?? '',
                    newCount: next,
                },
            });
        }

        return true;
    } catch (error) {
        console.error('Error removing guest:', error);
        return false;
    }
}

/**
 * Update meal responsibility assignment — writes to household collection.
 */
export async function updateMealResponsibility(
    mealId: string,
    slot: 'breakfastLunchId' | 'dinnerId',
    userId: string | null,
    householdId?: string,
    actor?: NotificationActor,
    memberNames?: { fromName?: string; toName?: string }
): Promise<boolean> {
    try {
        // The assignee (if any) must belong to the caller's household.
        const access = await authorizeHousehold('updateMealResponsibility', householdId, ['user', 'member']);
        if (!access || !isFullDateId(mealId) || (slot !== 'breakfastLunchId' && slot !== 'dinnerId')) return false;
        if (userId && !(await isHouseholdParticipant(access.householdId, userId, { includeCooks: true }))) {
            console.warn(`[authz] updateMealResponsibility: rejected — ${userId} is not in household ${access.householdId}`);
            return false;
        }
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;
        memberNames = { fromName: cleanName(memberNames?.fromName), toName: cleanName(memberNames?.toName) };

        const docId = mealId; // Always specific date
        await ensureHouseholdDoc(docId, householdId);

        const hhCollection = getHouseholdCollection(householdId);
        const mealRef = doc(db, hhCollection, docId);

        const fieldPath = `responsibility.${slot}`;

        await updateDoc(mealRef, {
            [fieldPath]: userId || null
        });

        await Promise.all([
            actor
                ? createNotification(householdId, {
                    type: 'responsibility_changed',
                    actorId: actor.uid,
                    actorName: actor.name,
                    date: mealId,
                    payload: {
                        slot,
                        fromName: memberNames?.fromName ?? '',
                        toName: memberNames?.toName ?? '',
                    },
                })
                : undefined,
            syncMealCalendarAsync(householdId, mealId),
        ]);

        return true;
    } catch (error) {
        console.error('Error updating responsibility:', error);
        return false;
    }
}

/**
 * Bulk update meal responsibility for multiple dates — writes to household collection.
 */
export async function bulkUpdateMealResponsibility(
    dates: string[],
    updates: { breakfastLunchId?: string | null; dinnerId?: string | null },
    householdId?: string,
    actor?: NotificationActor,
    memberNames?: { breakfastLunchName?: string; dinnerName?: string }
): Promise<{ success: boolean; updated: number; error?: string }> {
    try {
        // Admin page only (household owner); assignees must be in the household.
        const access = await authorizeHousehold('bulkUpdateMealResponsibility', householdId, ['user']);
        if (!access) return { success: false, updated: 0, error: 'Not allowed.' };
        if (!Array.isArray(dates) || dates.length > 400 || !dates.every(isFullDateId)) {
            return { success: false, updated: 0, error: 'Invalid dates.' };
        }
        const requested = updates && typeof updates === 'object' ? updates : {};
        updates = {};
        for (const slot of ['breakfastLunchId', 'dinnerId'] as const) {
            const assignee = requested[slot];
            if (assignee === undefined) continue;
            if (assignee !== null && !(await isHouseholdParticipant(access.householdId, assignee, { includeCooks: true }))) {
                console.warn(`[authz] bulkUpdateMealResponsibility: rejected — ${assignee} is not in household ${access.householdId}`);
                return { success: false, updated: 0, error: 'That person is not in your household.' };
            }
            updates[slot] = assignee;
        }
        householdId = access.householdId;
        actor = actor ? access.actor : undefined;
        memberNames = { breakfastLunchName: cleanName(memberNames?.breakfastLunchName), dinnerName: cleanName(memberNames?.dinnerName) };

        if (dates.length === 0) return { success: true, updated: 0 };

        const hhCollection = getHouseholdCollection(householdId);

        // Ensure all household docs exist first (copy-on-write). Each date is a
        // separate doc, so they can be checked/copied concurrently.
        await Promise.all(
            Array.from(new Set(dates)).map(dateStr => ensureHouseholdDoc(dateStr, access.householdId))
        );

        const batch = writeBatch(db);
        let count = 0;

        dates.forEach(dateStr => {
            const docId = dateStr; // Specific date
            const mealRef = doc(db, hhCollection, docId);

            const updateNested: any = { responsibility: {} };

            if (updates.breakfastLunchId !== undefined) {
                updateNested.responsibility.breakfastLunchId = updates.breakfastLunchId;
            }

            if (updates.dinnerId !== undefined) {
                updateNested.responsibility.dinnerId = updates.dinnerId;
            }

            if (Object.keys(updateNested.responsibility).length > 0) {
                batch.set(mealRef, updateNested, { merge: true });
                count++;
            }
        });

        await batch.commit();

        const syncCalendars = async () => {
            if (count === 0) return;
            // Fan out calendar sync per changed date. Kept sequential to
            // avoid hammering Google's API when a full month is redistributed.
            for (const dateStr of dates) {
                await syncMealCalendarAsync(access.householdId, dateStr);
            }
        };

        // The notification doesn't depend on the calendar sync, so don't make
        // it wait behind the whole sequential sync loop.
        await Promise.all([
            syncCalendars(),
            actor && count > 0
                ? createNotification(householdId, {
                    type: 'responsibility_bulk_changed',
                    actorId: actor.uid,
                    actorName: actor.name,
                    payload: {
                        count,
                        breakfastLunchName: memberNames?.breakfastLunchName ?? '',
                        dinnerName: memberNames?.dinnerName ?? '',
                        hasBL: updates.breakfastLunchId !== undefined ? 1 : 0,
                        hasDinner: updates.dinnerId !== undefined ? 1 : 0,
                    },
                })
                : undefined,
        ]);

        return { success: true, updated: count };
    } catch (error: any) {
        console.error('Error in bulk update responsibility:', error);
        return { success: false, updated: 0, error: error.message };
    }
}

// ─────────────────────────────────────────────────────────────
// FAIR DISTRIBUTION of cooking responsibility
// ─────────────────────────────────────────────────────────────

/**
 * Reset & evenly distribute cooking responsibility across the household
 * (owner only, own household). The implementation lives in
 * ./server/household so trusted server code can call it without a session.
 */
export async function resetHouseholdResponsibilities(
    householdId?: string
): Promise<{ success: boolean; updated: number; error?: string }> {
    const access = await authorizeHousehold('resetHouseholdResponsibilities', householdId, ['user']);
    if (!access) return { success: false, updated: 0, error: 'Only the household owner can do this.' };
    return resetResponsibilitiesFor(access.householdId);
}

/**
 * Per-member cooking-task counts, using the same rules as getUserMeals
 * (My Plates → Cooking Duties) so the numbers match what the user sees there:
 *   - counts individual meals, not responsibility slots
 *     (Breakfast+Lunch assignment contributes 2, Dinner contributes 1)
 *   - expands template day-of-month docs into current + next calendar month
 *   - only counts today and future dates
 */
export async function getHouseholdAssignmentCounts(
    householdId?: string
): Promise<Record<string, number>> {
    const access = await authorizeHousehold('getHouseholdAssignmentCounts', householdId);
    if (!access) return {};
    householdId = access.householdId;

    const counts: Record<string, number> = {};
    const bump = (uid: string, n: number) => {
        counts[uid] = (counts[uid] ?? 0) + n;
    };

    const allMeals = await getAllMeals(householdId);

    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth() + 1;
    const todayStr = today.toISOString().split('T')[0];

    const activeMealsMap = new Map<string, MealDocument>();

    allMeals.forEach(doc => {
        const isFullDate = /^\d{4}-\d{2}-\d{2}$/.test(doc.id);
        if (isFullDate) {
            activeMealsMap.set(doc.id, doc);
        } else {
            const dayNum = parseInt(doc.id, 10);
            if (!isNaN(dayNum) && dayNum >= 1 && dayNum <= 31) {
                const dateKey = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
                if (!activeMealsMap.has(dateKey)) activeMealsMap.set(dateKey, doc);

                let nextMonth = currentMonth + 1;
                let nextYear = currentYear;
                if (nextMonth > 12) { nextMonth = 1; nextYear++; }

                const nextDateKey = `${nextYear}-${nextMonth.toString().padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
                if (!activeMealsMap.has(nextDateKey)) activeMealsMap.set(nextDateKey, doc);
            }
        }
    });

    activeMealsMap.forEach((doc, dateStr) => {
        if (dateStr < todayStr) return;

        const bl = doc.responsibility?.breakfastLunchId;
        if (bl) {
            let n = 0;
            if (doc.breakfast) n++;
            if (doc.lunch) n++;
            if (n > 0) bump(bl, n);
        }

        const dn = doc.responsibility?.dinnerId;
        if (dn && doc.dinner) {
            bump(dn, 1);
        }
    });

    return counts;
}

/**
 * Count how many BL/Dinner slots each member is currently assigned across
 * every household meal doc. Used to find the least-loaded replacement.
 */
async function countResponsibilities(
    householdId: string,
    memberIds: string[]
): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    memberIds.forEach(id => counts.set(id, 0));

    const hhCollection = getHouseholdCollection(householdId);
    const snap = await getDocs(collection(db, hhCollection));
    snap.forEach(d => {
        const data = d.data() as MealDocument;
        const bl = data.responsibility?.breakfastLunchId;
        const dn = data.responsibility?.dinnerId;
        if (bl && counts.has(bl)) counts.set(bl, counts.get(bl)! + 1);
        if (dn && counts.has(dn)) counts.set(dn, counts.get(dn)! + 1);
    });

    return counts;
}

/**
 * When the assigned cook for a slot skips one of its meals, find the
 * least-loaded member who isn't skipping the same slot and reassign.
 * If nobody is available (everyone skips), the slot is left unassigned.
 */
async function reassignSkippedSlot(
    mealId: string,
    slot: 'breakfastLunchId' | 'dinnerId',
    householdId: string,
    excludeUserId: string
): Promise<void> {
    const memberIds = await getHouseholdMemberIds(householdId);
    if (!memberIds.length) return;

    const hhCollection = getHouseholdCollection(householdId);
    const mealRef = doc(db, hhCollection, mealId);
    const mealSnap = await getDoc(mealRef);
    if (!mealSnap.exists()) return;

    const mealData = mealSnap.data() as MealDocument;
    const attendance = mealData.attendance || {};
    const slotMeals: Array<'breakfast' | 'lunch' | 'dinner'> =
        slot === 'breakfastLunchId' ? ['breakfast', 'lunch'] : ['dinner'];

    const isSkipping = (uid: string) => {
        const a = attendance[uid];
        if (!a) return false;
        return slotMeals.some(m => a[m] === false);
    };

    const counts = await countResponsibilities(householdId, memberIds);

    const candidates = memberIds
        .filter(id => id !== excludeUserId && !isSkipping(id))
        .sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0));

    const newAssignee = candidates[0] ?? null;

    const originalField = slot === 'breakfastLunchId'
        ? 'breakfastLunchOriginalId'
        : 'dinnerOriginalId';
    const existingOriginal = mealData.responsibility?.[originalField];

    await updateDoc(mealRef, {
        [`responsibility.${slot}`]: newAssignee,
        // Preserve the original chef so they can reclaim the slot on un-skip.
        // Only set on the first handoff — later hops keep the true original.
        ...(existingOriginal ? {} : { [`responsibility.${originalField}`]: excludeUserId }),
    });
}


// ─────────────────────────────────────────────────────────────
// GET ALL — merges household overrides with template defaults
// ─────────────────────────────────────────────────────────────

/**
 * Get all meals — merges household collection with template fallbacks.
 * Days that exist in the household collection use that data;
 * Days only in the template use the template data.
 */
export async function getAllMeals(householdId?: string): Promise<MealDocument[]> {
    try {
        const access = await authorizeHousehold('getAllMeals', householdId);
        if (!access) return [];
        householdId = access.householdId;

        // Load all templates and the household overrides in parallel.
        const hhCollection = getHouseholdCollection(householdId);
        const [templateSnapshot, hhSnapshot] = await Promise.all([
            getDocs(collection(db, TEMPLATES_COLLECTION)),
            getDocs(collection(db, hhCollection)),
        ]);

        // Household days replace template days, as in lookupMealByDate.
        return Array.from(mergeDays(
            templateSnapshot.docs.map(parseMealDoc),
            hhSnapshot.docs.map(parseMealDoc),
        ).values());
    } catch (error) {
        console.error('Error fetching all meals:', error);
        return [];
    }
}

/**
 * Get all template meals (admin-only, for the template editor).
 */
export async function getAllTemplateMeals(): Promise<MealDocument[]> {
    try {
        if (!(await getSessionUser())) return [];

        const templatesRef = collection(db, TEMPLATES_COLLECTION);
        const querySnapshot = await getDocs(templatesRef);

        const meals: MealDocument[] = [];
        querySnapshot.forEach((docSnap) => {
            meals.push(parseMealDoc(docSnap));
        });

        return meals;
    } catch (error) {
        console.error('Error fetching template meals:', error);
        return [];
    }
}


// ─────────────────────────────────────────────────────────────
// ADMIN: Update template dates to current month
// ─────────────────────────────────────────────────────────────

/**
 * Update all meal dates to the current month AND migrate IDs to Day format.
 * Operates on the TEMPLATE collection only (admin function).
 */
export async function updateMealDatesToCurrentMonth(): Promise<{ success: boolean; updated: number; error?: string }> {
    try {
        // Rewrites the template shared by every household: app admins only.
        const admin = await authorizeAppAdmin('updateMealDatesToCurrentMonth');
        if (!admin) {
            return { success: false, updated: 0, error: 'Only app admins (ADMIN_EMAILS) can change the shared templates.' };
        }

        console.log('Starting template date update and ID migration...');
        const meals = await getAllTemplateMeals();
        console.log(`Found ${meals.length} template meals to update`);

        if (meals.length === 0) {
            return { success: false, updated: 0, error: 'No meals found in template database' };
        }

        const batch = writeBatch(db);
        const currentDate = new Date();
        const currentYear = currentDate.getFullYear();
        const currentMonth = currentDate.getMonth(); // 0-indexed

        let updatedCount = 0;

        for (const meal of meals) {
            try {
                const oldDateString = meal.date;
                const oldDate = new Date(oldDateString + 'T00:00:00');
                const dayOfMonth = oldDate.getDate();

                const newDate = new Date(currentYear, currentMonth, dayOfMonth);
                const newDateString = newDate.toISOString().split('T')[0];
                const newDocId = dayOfMonth.toString().padStart(2, '0');

                console.log(`Migrating/Updating: ${meal.id} -> DocID: ${newDocId} (Date: ${newDateString})`);

                const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
                const newDayOfWeek = daysOfWeek[newDate.getDay()];

                const oldRef = doc(db, TEMPLATES_COLLECTION, meal.id);
                const newRef = doc(db, TEMPLATES_COLLECTION, newDocId);

                const cleanData: any = {};
                for (const [key, value] of Object.entries(meal)) {
                    if (key !== 'id' && key !== 'created_at' && key !== 'updated_at') {
                        cleanData[key] = value;
                    }
                }

                cleanData.date = newDateString;
                cleanData.day_of_week = newDayOfWeek;
                cleanData.updated_at = serverTimestamp();
                cleanData.created_at = meal.created_at || serverTimestamp();

                if (meal.id === newDocId) {
                    batch.update(newRef, cleanData);
                } else {
                    batch.delete(oldRef);
                    batch.set(newRef, cleanData);
                }

                updatedCount++;
            } catch (itemError: any) {
                console.error(`Error processing meal ${meal.id}:`, itemError);
            }
        }

        console.log(`Committing batch update/migration for ${updatedCount} meals...`);
        await batch.commit();
        console.log('Batch update completed successfully!');

        await recordAdminAction(admin, 'maintenance.meal_dates', { type: 'collection', id: 'menu_templates' }, { note: `Updated ${updatedCount} template meals to the current month` });
        return { success: true, updated: updatedCount };
    } catch (error: any) {
        console.error('Error updating meal dates:', error);
        return { success: false, updated: 0, error: error.message || 'Unknown error occurred' };
    }
}


// ─────────────────────────────────────────────────────────────
// ADMIN: Copy dailymenu → menu_templates (one-time migration)
// ─────────────────────────────────────────────────────────────

/**
 * Copy all documents from the old 'dailymenu' collection to 'menu_templates'.
 * This is a one-time migration script for admins.
 */
export async function copyDailyMenuToTemplates(): Promise<{ success: boolean; copied: number; error?: string }> {
    try {
        const admin = await authorizeAppAdmin('copyDailyMenuToTemplates');
        if (!admin) {
            return { success: false, copied: 0, error: 'Only app admins (ADMIN_EMAILS) can change the shared templates.' };
        }

        const SOURCE = 'dailymenu';

        const sourceRef = collection(db, SOURCE);
        const sourceSnapshot = await getDocs(sourceRef);

        if (sourceSnapshot.empty) {
            return { success: false, copied: 0, error: 'No documents found in dailymenu collection' };
        }

        const batch = writeBatch(db);
        let count = 0;

        sourceSnapshot.forEach((docSnap) => {
            const targetRef = doc(db, TEMPLATES_COLLECTION, docSnap.id);
            batch.set(targetRef, asMonthlyDay(docSnap.data()));
            count++;
        });

        await batch.commit();
        console.log(`Copied ${count} documents from ${SOURCE} to ${TEMPLATES_COLLECTION}`);

        await recordAdminAction(admin, 'maintenance.copy_menu', { type: 'collection', id: 'menu_templates' }, { note: `Copied ${count} meals from dailymenu` });
        return { success: true, copied: count };
    } catch (error: any) {
        console.error('Error copying dailymenu to templates:', error);
        return { success: false, copied: 0, error: error.message || 'Unknown error' };
    }
}


// ─────────────────────────────────────────────────────────────
// USER MEALS — reads from household collection (with template fallback)
// ─────────────────────────────────────────────────────────────

/**
 * Get meals for a specific user (Assigned to Cook OR Attending)
 */
export async function getUserMeals(userId: string, householdId?: string): Promise<{
    assigned: { date: string; mealType: string; meal: MealItem }[];
    attending: { date: string; mealType: string; meal: MealItem }[];
}> {
    try {
        // Your own plates, or another participant of your household.
        const access = await authorizeHousehold('getUserMeals', householdId);
        if (!access) return { assigned: [], attending: [] };
        if (userId !== access.user.uid && !(await isHouseholdParticipant(access.householdId, userId, { includeCooks: true }))) {
            console.warn(`[authz] getUserMeals: rejected — ${userId} is not in household ${access.householdId}`);
            return { assigned: [], attending: [] };
        }
        householdId = access.householdId;

        const allMeals = await getAllMeals(householdId);
        const assigned: { date: string; mealType: string; meal: MealItem }[] = [];
        const attending: { date: string; mealType: string; meal: MealItem }[] = [];

        const today = new Date();
        const currentYear = today.getFullYear();
        const currentMonth = today.getMonth() + 1; // 1-12

        const activeMealsMap = new Map<string, MealDocument>(); // Key is YYYY-MM-DD

        allMeals.forEach(doc => {
            const isFullDate = /^\d{4}-\d{2}-\d{2}$/.test(doc.id);
            if (isFullDate) {
                activeMealsMap.set(doc.id, doc);
            } else {
                const dayNum = parseInt(doc.id, 10);
                if (!isNaN(dayNum) && dayNum >= 1 && dayNum <= 31) {
                    // Map to current month
                    const dateKey = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
                    if (!activeMealsMap.has(dateKey)) activeMealsMap.set(dateKey, doc);

                    // Map to next month
                    let nextMonth = currentMonth + 1;
                    let nextYear = currentYear;
                    if (nextMonth > 12) { nextMonth = 1; nextYear++; }

                    const nextDateKey = `${nextYear}-${nextMonth.toString().padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
                    if (!activeMealsMap.has(nextDateKey)) activeMealsMap.set(nextDateKey, doc);
                }
            }
        });

        activeMealsMap.forEach((doc, realDateStr) => {
            // Check Responsibility
            if (doc.responsibility?.breakfastLunchId === userId) {
                if (doc.breakfast) assigned.push({ date: realDateStr, mealType: 'Breakfast', meal: doc.breakfast });
                if (doc.lunch) assigned.push({ date: realDateStr, mealType: 'Lunch', meal: doc.lunch });
            }
            if (doc.responsibility?.dinnerId === userId) {
                if (doc.dinner) assigned.push({ date: realDateStr, mealType: 'Dinner', meal: doc.dinner });
            }

            // Check Attendance
            const userAttendance = doc.attendance?.[userId];
            if (userAttendance) {
                if (userAttendance.breakfast && doc.breakfast) attending.push({ date: realDateStr, mealType: 'Breakfast', meal: doc.breakfast });
                if (userAttendance.lunch && doc.lunch) attending.push({ date: realDateStr, mealType: 'Lunch', meal: doc.lunch });
                if (userAttendance.dinner && doc.dinner) attending.push({ date: realDateStr, mealType: 'Dinner', meal: doc.dinner });
            } else {
                // Default: If no record, assume eating
                if (doc.breakfast) attending.push({ date: realDateStr, mealType: 'Breakfast', meal: doc.breakfast });
                if (doc.lunch) attending.push({ date: realDateStr, mealType: 'Lunch', meal: doc.lunch });
                if (doc.dinner) attending.push({ date: realDateStr, mealType: 'Dinner', meal: doc.dinner });
            }
        });

        // Sort by date
        const sortFn = (a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime();
        assigned.sort(sortFn);
        attending.sort(sortFn);

        // Filter out past cooking duties (today in India time, like the rest of My Plates)
        const todayStr = localTime(new Date()).date;
        const futureAssigned = assigned.filter(item => item.date >= todayStr);

        return { assigned: futureAssigned, attending };
    } catch (error) {
        console.error('Error getting user meals:', error);
        return { assigned: [], attending: [] };
    }
}
