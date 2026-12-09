import 'server-only';

import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue, type Transaction } from 'firebase-admin/firestore';
import type { User, UserRole } from '@/types/meal';
import { collectionForRole, USERS_COLLECTION } from './currentUser';
import { adminFirestore } from './firebaseAdmin';
import { isSafeDocId } from './guards';
import { masterNutrition } from './masterMenu';
import { findMeals } from './mealLookup';
import { joinDate } from './ratings';
import { localTime } from '../ratings/logic';
import { dishKey as valuesKey } from '../analysis/nutrition';
import {
    MAX_SNACKS_PER_DAY,
    MEAL_SLOTS,
    REMINDER_SNOOZE_DAYS,
    SNAPSHOT_CATCH_UP_DAYS,
    addDays,
    buildCorrection,
    canCorrect,
    correctionDates,
    dishNutrition,
    isIsoDate,
    parseCorrectionInput,
    parseSnackInput,
    planSnapshot,
    readCorrection,
    readReminder,
    readSnacks,
    readSnapshot,
    reminderDue,
    sameCorrection,
    snapshotDatesToSave,
    type Correction,
    type DishCopy,
    type MealSlot,
    type PlanSnapshot,
    type Snack,
} from '../consumption/logic';
import type { CorrectionResult, FoodLogSnack, FoodLogWeek, SnackChoices, SnackResult } from '../consumption/types';

/*
 * What each person ate (food analysis). Server-only: Firestore rules keep
 * the browser out of all of it.
 *
 *   households/{hid}/plan_snapshots/{YYYY-MM-DD}
 *       The dishes planned for a past day and the values they count for.
 *       Created once with create() and never changed, so a later change to
 *       the plan can't rewrite history. Saved when anyone in the household
 *       opens the app after the day ends, catching up 14 missed days, and by
 *       the analysis for older days it covers.
 *   households/{hid}/food_log/{uid}
 *       version: goes up on every change that can alter an analysis (a
 *       correction, a snack, an advance skip, a profile edit), so saved
 *       results can't go stale. Also the food profile, sharing and the
 *       reminder (src/lib/server/foodAnalysis.ts).
 *   households/{hid}/food_log/{uid}/corrections/{YYYY-MM-DD}
 *       Optional corrections, one entry per meal: answer, a copy of the dish
 *       for "Ate it" and "Ate half", an optional time, answered_at and
 *       answered_by; and `extras`, the snacks added that day.
 *
 * Nothing here touches the household's meal documents: "I'm skipping" stays
 * in attendance on the dated meal doc, and is read from there.
 */

export type Fs = ReturnType<typeof adminFirestore>;
export type DayCorrections = Partial<Record<MealSlot, Correction>>;
export interface DayRecord {
    meals: DayCorrections;
    snacks: Snack[];
}

/** Who a food record belongs to (the session user, or a member whose analysis is shared). */
export interface FoodPerson {
    uid: string;
    role: UserRole;
    householdId: string;
}

const SNACK_CATALOG = 'snack_catalog';
export const snapshotsPath = (hid: string) => `households/${hid}/plan_snapshots`;
export const foodLogPath = (hid: string, uid: string) => `households/${hid}/food_log/${uid}`;
export const correctionsPath = (hid: string, uid: string) => `${foodLogPath(hid, uid)}/corrections`;
export const datedMealPath = (hid: string, date: string) => `households/${hid}/meals/${date}`;

/** Owners and members keep a food record; hired cooks don't. */
export const keepsFoodLog = (user: FoodPerson) =>
    (user.role === 'user' || user.role === 'member') && isSafeDocId(user.uid) && isSafeDocId(user.householdId);

/** The India-time date of a join date, or null when it isn't recorded. */
export const dayOf = (date: Date | null) => (date && !Number.isNaN(date.getTime()) ? localTime(date).date : null);

/** gRPC ALREADY_EXISTS: another device created the document first. */
const alreadyExists = (err: unknown) => (err as { code?: unknown } | null)?.code === 6;

// ---------------------------------------------------------------------------
// Plan snapshots
// ---------------------------------------------------------------------------

/** When the household started, and when this person joined it (never before the household). */
export async function startDates(fs: Fs, user: FoodPerson): Promise<{ household: string | null; person: string | null }> {
    const ownerRef = fs.doc(`${USERS_COLLECTION}/${user.householdId}`);
    const ownRef = fs.doc(`${collectionForRole(user.role)}/${user.uid}`);
    const same = ownerRef.path === ownRef.path;
    const [owner, own] = await fs.getAll(...(same ? [ownerRef] : [ownerRef, ownRef]));
    const household = dayOf(joinDate(owner.data()));
    const joined = same ? household : dayOf(joinDate(own.data()));
    const person = household && joined ? (joined > household ? joined : household) : joined ?? household;
    return { household, person };
}

export async function readSnapshots(fs: Fs, hid: string, from: string, to: string): Promise<Map<string, PlanSnapshot>> {
    if (from > to) return new Map();
    const snap = await fs
        .collection(snapshotsPath(hid))
        .where(FieldPath.documentId(), '>=', from)
        .where(FieldPath.documentId(), '<=', to)
        .get();
    return new Map(snap.docs.filter(d => isIsoDate(d.id)).map(d => [d.id, readSnapshot(d.id, d.data())]));
}

/**
 * Saves a snapshot of each of `dates` from the plan as it stands now. A day
 * is created once and never changed: when another device saved it first,
 * that snapshot stands and is returned instead.
 */
export async function createSnapshots(fs: Fs, hid: string, dates: string[]): Promise<Map<string, PlanSnapshot>> {
    const saved = new Map<string, PlanSnapshot>();
    if (dates.length === 0) return saved;
    const [meals, master] = await Promise.all([findMeals(fs, hid, dates), masterNutrition(fs)]);
    await Promise.all(
        dates.map(async date => {
            const ref = fs.doc(`${snapshotsPath(hid)}/${date}`);
            const snapshot = planSnapshot(date, meals.get(date) ?? null, master);
            try {
                await ref.create({ ...snapshot, saved_at: FieldValue.serverTimestamp() });
                saved.set(date, snapshot);
            } catch (err) {
                if (!alreadyExists(err)) throw err;
                saved.set(date, readSnapshot(date, (await ref.get()).data()));
            }
        }),
    );
    return saved;
}

/**
 * The snapshots of the past SNAPSHOT_CATCH_UP_DAYS days, saving the ones
 * still missing (none before the household started).
 */
async function recentSnapshots(
    fs: Fs,
    hid: string,
    today: string,
    since: string | null,
): Promise<{ snapshots: Map<string, PlanSnapshot>; created: number }> {
    const snapshots = await readSnapshots(fs, hid, addDays(today, -SNAPSHOT_CATCH_UP_DAYS), addDays(today, -1));
    const created = await createSnapshots(fs, hid, snapshotDatesToSave(today, snapshots.keys(), { since }));
    for (const [date, snapshot] of created) snapshots.set(date, snapshot);
    return { snapshots, created: created.size };
}

/**
 * Called once a day per device when someone opens the app: saves the past
 * days that have no snapshot yet. Any household account can trigger it.
 * Returns how many days were saved.
 */
export async function savePlanSnapshots(user: User, now: Date = new Date()): Promise<number> {
    if (!isSafeDocId(user.householdId)) return 0;
    const fs = adminFirestore();
    const owner = await fs.doc(`${USERS_COLLECTION}/${user.householdId}`).get();
    const { created } = await recentSnapshots(fs, user.householdId, localTime(now).date, dayOf(joinDate(owner.data())));
    return created;
}

/** The dish planned for a meal: from the day's snapshot once the day is over (saving it if needed), live for today. */
async function plannedDish(fs: Fs, hid: string, date: string, slot: MealSlot, today: string, since: string | null): Promise<DishCopy | null> {
    if (date === today) {
        const [meals, master] = await Promise.all([findMeals(fs, hid, [today]), masterNutrition(fs)]);
        return dishNutrition(meals.get(today)?.[slot], master);
    }
    const ref = fs.doc(`${snapshotsPath(hid)}/${date}`);
    const existing = await ref.get();
    if (existing.exists) return readSnapshot(date, existing.data())[slot] ?? null;
    if (since && date < since) return null;
    return (await createSnapshots(fs, hid, [date])).get(date)?.[slot] ?? null;
}

// ---------------------------------------------------------------------------
// Corrections and snacks
// ---------------------------------------------------------------------------

function readDayRecord(data: Record<string, unknown> | undefined): DayRecord {
    const meals: DayCorrections = {};
    for (const slot of MEAL_SLOTS) {
        const correction = readCorrection(data?.[slot]);
        if (correction) meals[slot] = correction;
    }
    return { meals, snacks: readSnacks(data?.extras) };
}

/** The person's corrections and snacks for each date from `from` to `to`. */
export async function readCorrections(fs: Fs, hid: string, uid: string, from: string, to: string): Promise<Map<string, DayRecord>> {
    const snap = await fs
        .collection(correctionsPath(hid, uid))
        .where(FieldPath.documentId(), '>=', from)
        .where(FieldPath.documentId(), '<=', to)
        .get();
    const out = new Map<string, DayRecord>();
    for (const doc of snap.docs) {
        if (isIsoDate(doc.id)) out.set(doc.id, readDayRecord(doc.data()));
    }
    return out;
}

/** A snack the way "What I ate" shows it: calories already for the portion eaten. */
const snackView = (s: Snack): FoodLogSnack => ({
    id: s.id,
    name: s.name,
    source: s.source,
    portion: s.portion,
    ...(s.kcal ? { kcal: Math.round(s.kcal * s.portion) } : {}),
    time: s.time ?? null,
});

/**
 * The "What I ate" list: today and the 14 days before it (none before the
 * person joined), newest first, each meal with its planned dish, whether it
 * was marked Skipping, and the person's correction, plus the day's snacks.
 */
export async function getFoodLogWeek(user: User, now: Date = new Date()): Promise<FoodLogWeek | null> {
    if (!keepsFoodLog(user)) return null;
    const fs = adminFirestore();
    const hid = user.householdId;
    const today = localTime(now).date;
    const start = await startDates(fs, user);
    const dates = correctionDates(today, start.person);
    if (dates.length === 0) return { today, days: [] };

    const [{ snapshots }, todayMeals, datedMeals, records] = await Promise.all([
        recentSnapshots(fs, hid, today, start.household),
        findMeals(fs, hid, [today]),
        fs.getAll(...dates.map(date => fs.doc(datedMealPath(hid, date)))),
        readCorrections(fs, hid, user.uid, dates[dates.length - 1], today),
    ]);

    const live = todayMeals.get(today) ?? null;
    return {
        today,
        days: dates.map((date, i) => {
            // Skips are only ever saved on the dated doc (monthly days drop them).
            const attendance = datedMeals[i].exists ? datedMeals[i].data()?.attendance?.[user.uid] : undefined;
            const snapshot = date === today ? null : snapshots.get(date);
            const record = records.get(date);
            return {
                date,
                meals: MEAL_SLOTS.map(slot => {
                    const dish = date === today ? dishNutrition(live?.[slot]) : snapshot?.[slot] ?? null;
                    const correction = record?.meals[slot];
                    return {
                        slot,
                        dish: dish ? { name: dish.name, ...(dish.kcal ? { kcal: dish.kcal } : {}) } : null,
                        skipping: attendance?.[slot] === false,
                        correction: correction?.answer ?? null,
                        time: correction?.time ?? null,
                    };
                }),
                snacks: (record?.snacks ?? []).map(snackView),
            };
        }),
    };
}

/** Bumps the person's version inside a transaction. */
function bumpVersion(tx: Transaction, fs: Fs, hid: string, uid: string) {
    tx.set(fs.doc(foodLogPath(hid, uid)), { version: FieldValue.increment(1), updated_at: FieldValue.serverTimestamp() }, { merge: true });
}

const hasAnyCorrection = (data: Record<string, unknown>, except?: MealSlot) =>
    MEAL_SLOTS.some(slot => slot !== except && readCorrection(data[slot]));

/**
 * Save or clear (answer null) the person's correction of one of their own
 * meals, from today or the 14 days before it. "Ate it" and "Ate half" copy
 * the planned dish and its values; an eaten meal may carry the time it was
 * eaten. Saving the same correction again changes nothing; any real change
 * bumps the person's `version` in the same transaction.
 */
export async function saveFoodCorrection(user: User, input: unknown, now: Date = new Date()): Promise<CorrectionResult> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const today = localTime(now).date;
    const parsed = parseCorrectionInput(input, today);
    if (!parsed) return { ok: false, error: 'invalid' };
    const { date, slot, answer, time } = parsed;
    const fs = adminFirestore();
    const hid = user.householdId;

    try {
        const start = await startDates(fs, user);
        if (start.person && date < start.person) return { ok: false, error: 'not-eligible' };

        let next: Correction | null = null;
        if (answer) {
            const needsDish = answer === 'ate' || answer === 'half';
            next = buildCorrection(answer, needsDish ? await plannedDish(fs, hid, date, slot, today, start.household) : null, time);
            if (!next) return { ok: false, error: 'no-dish' };
        }

        const ref = fs.doc(`${correctionsPath(hid, user.uid)}/${date}`);
        await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const data = snap.data() ?? {};
            if (sameCorrection(readCorrection(data[slot]), next)) return;
            const stamp = FieldValue.serverTimestamp();
            if (next) {
                // mergeFields replaces the whole meal entry, so an old dish copy or time can't linger.
                tx.set(
                    ref,
                    { date, [slot]: { ...next, answered_at: stamp, answered_by: user.uid }, updated_at: stamp },
                    { mergeFields: ['date', slot, 'updated_at'] },
                );
            } else if (hasAnyCorrection(data, slot) || readSnacks(data.extras).length > 0) {
                tx.update(ref, { [slot]: FieldValue.delete(), updated_at: stamp });
            } else {
                tx.delete(ref);
            }
            bumpVersion(tx, fs, hid, user.uid);
        });
        return { ok: true, correction: next?.answer ?? null, time: next?.time ?? null };
    } catch (err) {
        console.error('[foodLog] correction failed:', err);
        return { ok: false, error: 'failed' };
    }
}

// ---------------------------------------------------------------------------
// Snacks
// ---------------------------------------------------------------------------

interface CatalogSnack {
    id: string;
    name: string;
    serving?: string;
    values: Pick<Snack, 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g' | 'fiber_g' | 'micronutrients'>;
}

const CATALOG_TTL_MS = 10 * 60 * 1000;
let catalogCache: { at: number; list: Promise<CatalogSnack[]> } | null = null;

/**
 * The reviewed snack list (filled by scripts/fill-dish-nutrition.mjs
 * --snacks), read at most every ten minutes per server instance.
 */
function snackCatalog(fs: Fs): Promise<CatalogSnack[]> {
    if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.list;
    const list = fs
        .collection(SNACK_CATALOG)
        .limit(300)
        .get()
        .then(snap => {
            const list: CatalogSnack[] = [];
            for (const d of snap.docs) {
                if (!/^[A-Za-z0-9_-]{1,40}$/.test(d.id) || d.data().hidden === true) continue;
                // readSnacks checks and cleans the values the same way stored snacks are read.
                const [snack] = readSnacks([{ ...d.data(), id: d.id, source: 'catalog', portion: 1 }]);
                if (!snack || !snack.kcal) continue;
                const serving = d.data().serving;
                const { kcal, protein_g, carbs_g, fat_g, fiber_g, micronutrients } = snack;
                list.push({
                    id: d.id,
                    name: snack.name,
                    ...(typeof serving === 'string' && serving.trim() ? { serving: serving.trim().slice(0, 40) } : {}),
                    values: { kcal, protein_g, carbs_g, fat_g, fiber_g, micronutrients },
                });
            }
            return list.sort((a, b) => a.name.localeCompare(b.name));
        });
    const entry = { at: Date.now(), list };
    catalogCache = entry;
    list.catch(() => {
        if (catalogCache === entry) catalogCache = null;
    });
    return list;
}

/** Dishes the household planned over the past two weeks and today, by name. */
async function recentMenuDishes(fs: Fs, hid: string, today: string, since: string | null): Promise<Map<string, DishCopy>> {
    const [{ snapshots }, todayMeals, master] = await Promise.all([
        recentSnapshots(fs, hid, today, since),
        findMeals(fs, hid, [today]),
        masterNutrition(fs),
    ]);
    const dishes = new Map<string, DishCopy>();
    const add = (dish: DishCopy | null | undefined) => {
        if (dish && !dishes.has(valuesKey(dish.name))) dishes.set(valuesKey(dish.name), dish);
    };
    const live = todayMeals.get(today);
    for (const slot of MEAL_SLOTS) add(dishNutrition(live?.[slot], master));
    for (const snapshot of [...snapshots.values()].reverse()) for (const slot of MEAL_SLOTS) add(snapshot[slot]);
    return dishes;
}

/** What the snack picker offers: the reviewed list and the household's recent dishes. */
export async function getSnackChoices(user: User, now: Date = new Date()): Promise<SnackChoices | null> {
    if (!keepsFoodLog(user)) return null;
    const fs = adminFirestore();
    const today = localTime(now).date;
    const start = await startDates(fs, user);
    const [catalog, menu] = await Promise.all([snackCatalog(fs), recentMenuDishes(fs, user.householdId, today, start.household)]);
    return {
        catalog: catalog.map(s => ({ id: s.id, name: s.name, ...(s.values.kcal ? { kcal: s.values.kcal } : {}), ...(s.serving ? { serving: s.serving } : {}) })),
        menu: [...menu.values()]
            .map(d => ({ name: d.name, ...(d.kcal ? { kcal: d.kcal } : {}) }))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, 60),
    };
}

/** Values copied with a snack: only what is known, never undefined (Firestore refuses it). */
function snackValues(values: CatalogSnack['values'] | DishCopy): Partial<Snack> {
    const out: Partial<Snack> = {};
    for (const key of ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const) {
        if (typeof values[key] === 'number') out[key] = values[key];
    }
    if ('micronutrients' in values && values.micronutrients && Object.keys(values.micronutrients).length) {
        out.micronutrients = values.micronutrients;
    }
    return out;
}

/**
 * Add a snack or extra to one of the person's days (today or the 14 days
 * before it): from the reviewed list, a dish from the household's recent
 * menu, or an "Other snack" whose values are unknown. Bumps `version`.
 */
export async function addSnack(user: User, input: unknown, now: Date = new Date()): Promise<SnackResult> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const today = localTime(now).date;
    const parsed = parseSnackInput(input, today);
    if (!parsed) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    const hid = user.householdId;

    try {
        const start = await startDates(fs, user);
        if (start.person && parsed.date < start.person) return { ok: false, error: 'not-eligible' };

        let snack: Snack;
        const id = randomUUID().replace(/-/g, '').slice(0, 16);
        const base = { id, source: parsed.source, portion: parsed.portion, ...(parsed.time ? { time: parsed.time } : {}) };
        if (parsed.source === 'catalog') {
            const found = (await snackCatalog(fs)).find(s => s.id === parsed.catalogId);
            if (!found) return { ok: false, error: 'not-found' };
            snack = { ...base, name: found.name, ...snackValues(found.values) };
        } else if (parsed.source === 'menu') {
            const dish = (await recentMenuDishes(fs, hid, today, start.household)).get(valuesKey(parsed.name ?? ''));
            if (!dish) return { ok: false, error: 'not-found' };
            snack = { ...base, name: dish.name, ...snackValues(dish) };
        } else {
            snack = { ...base, name: parsed.name ?? '' };
        }

        const ref = fs.doc(`${correctionsPath(hid, user.uid)}/${parsed.date}`);
        const snacks = await fs.runTransaction(async tx => {
            const data = (await tx.get(ref)).data() ?? {};
            const current = readSnacks(data.extras);
            if (current.length >= MAX_SNACKS_PER_DAY) return null;
            const next = [...current, snack];
            tx.set(ref, { date: parsed.date, extras: next.map(s => ({ ...s, added_at: Date.now() })), updated_at: FieldValue.serverTimestamp() }, { merge: true });
            bumpVersion(tx, fs, hid, user.uid);
            return next;
        });
        if (!snacks) return { ok: false, error: 'full' };
        return { ok: true, snacks: snacks.map(snackView) };
    } catch (err) {
        console.error('[foodLog] adding a snack failed:', err);
        return { ok: false, error: 'failed' };
    }
}

/** Remove one of the person's snacks from today or the 14 days before it. Bumps `version`. */
export async function removeSnack(user: User, input: unknown, now: Date = new Date()): Promise<SnackResult> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const today = localTime(now).date;
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    if (!canCorrect(raw.date, today) || typeof raw.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(raw.id)) {
        return { ok: false, error: 'invalid' };
    }
    const date = raw.date;
    const id = raw.id;
    const fs = adminFirestore();
    const hid = user.householdId;
    try {
        const ref = fs.doc(`${correctionsPath(hid, user.uid)}/${date}`);
        const snacks = await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const data = snap.data() ?? {};
            const current = readSnacks(data.extras);
            if (!current.some(s => s.id === id)) return null;
            const next = current.filter(s => s.id !== id);
            const stamp = FieldValue.serverTimestamp();
            if (next.length === 0 && !hasAnyCorrection(data)) tx.delete(ref);
            else tx.update(ref, { extras: next.map(s => ({ ...s, added_at: Date.now() })), updated_at: stamp });
            bumpVersion(tx, fs, hid, user.uid);
            return next;
        });
        if (!snacks) return { ok: false, error: 'not-found' };
        return { ok: true, snacks: snacks.map(snackView) };
    } catch (err) {
        console.error('[foodLog] removing a snack failed:', err);
        return { ok: false, error: 'failed' };
    }
}

// ---------------------------------------------------------------------------
// Reminder to check "What I ate" (off by default; doesn't change any result)
// ---------------------------------------------------------------------------

async function reminderOf(fs: Fs, user: FoodPerson) {
    return readReminder((await fs.doc(foodLogPath(user.householdId, user.uid)).get()).data()?.reminder);
}

/** Whether the dashboard should show the reminder today. */
export async function getFoodReminder(user: User, now: Date = new Date()): Promise<{ show: boolean; weekly: boolean }> {
    if (!keepsFoodLog(user)) return { show: false, weekly: false };
    const state = await reminderOf(adminFirestore(), user);
    return { show: reminderDue(state, localTime(now).date), weekly: state.weekly };
}

/** "What I ate" was opened: the next reminder is a week away. */
export async function noteFoodLogReviewed(user: User, now: Date = new Date()): Promise<void> {
    if (!keepsFoodLog(user)) return;
    const fs = adminFirestore();
    const today = localTime(now).date;
    const state = await reminderOf(fs, user);
    if (!state.weekly || state.lastReviewed === today) return;
    await fs.doc(foodLogPath(user.householdId, user.uid)).set({ reminder: { last_reviewed: today } }, { merge: true });
}

/** Switch the weekly reminder on or off. Switching it on starts the week today. */
export async function setFoodReminder(user: User, weekly: boolean, now: Date = new Date()): Promise<boolean> {
    if (!keepsFoodLog(user)) return false;
    const reminder = weekly
        ? { weekly: true, last_reviewed: localTime(now).date, snoozed_until: FieldValue.delete() }
        : { weekly: false, snoozed_until: FieldValue.delete() };
    await adminFirestore().doc(foodLogPath(user.householdId, user.uid)).set({ reminder }, { merge: true });
    return true;
}

/** "Not now": hide the reminder for two days. */
export async function snoozeFoodReminder(user: User, now: Date = new Date()): Promise<boolean> {
    if (!keepsFoodLog(user)) return false;
    const until = addDays(localTime(now).date, REMINDER_SNOOZE_DAYS);
    await adminFirestore().doc(foodLogPath(user.householdId, user.uid)).set({ reminder: { snoozed_until: until } }, { merge: true });
    return true;
}

// ---------------------------------------------------------------------------
// Other changes that affect the record
// ---------------------------------------------------------------------------

/** An advance skip changed what the analysis counts: saved results for this person must not be reused. */
export async function bumpFoodLogVersion(hid: string, uid: string): Promise<void> {
    if (!isSafeDocId(hid) || !isSafeDocId(uid)) return;
    await adminFirestore()
        .doc(foodLogPath(hid, uid))
        .set({ version: FieldValue.increment(1), updated_at: FieldValue.serverTimestamp() }, { merge: true });
}

/**
 * Delete a person's food record: profile, targets, corrections, snacks and
 * saved results. Used when a member leaves the household and for "Delete my
 * food data". Plan snapshots belong to the household and stay.
 */
export async function deleteFoodLog(hid: string, uid: string): Promise<void> {
    if (!isSafeDocId(hid) || !isSafeDocId(uid)) return;
    const fs = adminFirestore();
    await fs.recursiveDelete(fs.doc(foodLogPath(hid, uid)));
}

