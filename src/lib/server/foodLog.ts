import 'server-only';

import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import type { User } from '@/types/meal';
import { collectionForRole, USERS_COLLECTION } from './currentUser';
import { adminFirestore } from './firebaseAdmin';
import { isSafeDocId } from './guards';
import { findMeals } from './mealLookup';
import { joinDate } from './ratings';
import { localTime } from '../ratings/logic';
import {
    MEAL_SLOTS,
    SNAPSHOT_CATCH_UP_DAYS,
    addDays,
    buildCorrection,
    correctionDates,
    dishNutrition,
    isIsoDate,
    masterIndex,
    parseCorrectionInput,
    planSnapshot,
    readCorrection,
    readSnapshot,
    sameCorrection,
    snapshotDatesToSave,
    type Correction,
    type DishCopy,
    type MasterIndex,
    type MealSlot,
    type PlanSnapshot,
} from '../consumption/logic';
import type { CorrectionResult, FoodLogDay, FoodLogWeek } from '../consumption/types';

/*
 * What each person ate (food analysis P0). Server-only: Firestore rules keep
 * the browser out of all of it.
 *
 *   households/{hid}/plan_snapshots/{YYYY-MM-DD}
 *       The dishes planned for a past day and the values they count for.
 *       Created once with create() and never changed, so a later change to
 *       the plan can't rewrite history. Saved when anyone in the household
 *       opens the app after the day ends, catching up 14 missed days.
 *   households/{hid}/food_log/{uid}
 *       version: goes up on every change that can alter an analysis (a
 *       correction, an advance skip), so saved results can't go stale.
 *   households/{hid}/food_log/{uid}/corrections/{YYYY-MM-DD}
 *       Optional corrections, one entry per meal: answer, a copy of the dish
 *       for "Ate it" and "Ate half", answered_at and answered_by.
 *
 * Nothing here touches the household's meal documents: "I'm skipping" stays
 * in attendance on the dated meal doc, and is read from there.
 */

type Fs = ReturnType<typeof adminFirestore>;
type DayCorrections = Partial<Record<MealSlot, Correction>>;

const TEMPLATES_COLLECTION = 'menu_templates';
const snapshotsPath = (hid: string) => `households/${hid}/plan_snapshots`;
const foodLogPath = (hid: string, uid: string) => `households/${hid}/food_log/${uid}`;
const correctionsPath = (hid: string, uid: string) => `${foodLogPath(hid, uid)}/corrections`;
const datedMealPath = (hid: string, date: string) => `households/${hid}/meals/${date}`;

/** Owners and members keep a food record; hired cooks don't. */
const keepsFoodLog = (user: User) =>
    (user.role === 'user' || user.role === 'member') && isSafeDocId(user.uid) && isSafeDocId(user.householdId);

/** The India-time date of a join date, or null when it isn't recorded. */
const dayOf = (date: Date | null) => (date && !Number.isNaN(date.getTime()) ? localTime(date).date : null);

/** gRPC ALREADY_EXISTS: another device created the document first. */
const alreadyExists = (err: unknown) => (err as { code?: unknown } | null)?.code === 6;

// ---------------------------------------------------------------------------
// Master-menu dish values (decision 3: they fill in dishes that have none)
// ---------------------------------------------------------------------------

const MASTER_TTL_MS = 10 * 60 * 1000;
let masterCache: { at: number; index: Promise<MasterIndex> } | null = null;

/** Master-menu dish values by name, read at most every ten minutes per server instance. */
function masterNutrition(fs: Fs): Promise<MasterIndex> {
    if (masterCache && Date.now() - masterCache.at < MASTER_TTL_MS) return masterCache.index;
    const index = fs
        .collection(TEMPLATES_COLLECTION)
        .get()
        .then(snap => masterIndex(snap.docs.sort((a, b) => a.id.localeCompare(b.id)).map(d => d.data())));
    const entry = { at: Date.now(), index };
    masterCache = entry;
    index.catch(() => {
        if (masterCache === entry) masterCache = null;
    });
    return index;
}

// ---------------------------------------------------------------------------
// Plan snapshots
// ---------------------------------------------------------------------------

/** When the household started, and when this person joined it (never before the household). */
async function startDates(fs: Fs, user: User): Promise<{ household: string | null; person: string | null }> {
    const ownerRef = fs.doc(`${USERS_COLLECTION}/${user.householdId}`);
    const ownRef = fs.doc(`${collectionForRole(user.role)}/${user.uid}`);
    const same = ownerRef.path === ownRef.path;
    const [owner, own] = await fs.getAll(...(same ? [ownerRef] : [ownerRef, ownRef]));
    const household = dayOf(joinDate(owner.data()));
    const joined = same ? household : dayOf(joinDate(own.data()));
    const person = household && joined ? (joined > household ? joined : household) : joined ?? household;
    return { household, person };
}

async function readSnapshots(fs: Fs, hid: string, from: string, to: string): Promise<Map<string, PlanSnapshot>> {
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
async function createSnapshots(fs: Fs, hid: string, dates: string[]): Promise<Map<string, PlanSnapshot>> {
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
// Corrections
// ---------------------------------------------------------------------------

async function readCorrections(fs: Fs, hid: string, uid: string, from: string, to: string): Promise<Map<string, DayCorrections>> {
    const snap = await fs
        .collection(correctionsPath(hid, uid))
        .where(FieldPath.documentId(), '>=', from)
        .where(FieldPath.documentId(), '<=', to)
        .get();
    const out = new Map<string, DayCorrections>();
    for (const doc of snap.docs) {
        if (!isIsoDate(doc.id)) continue;
        const data = doc.data();
        const day: DayCorrections = {};
        for (const slot of MEAL_SLOTS) {
            const correction = readCorrection(data[slot]);
            if (correction) day[slot] = correction;
        }
        out.set(doc.id, day);
    }
    return out;
}

/**
 * The "What I ate" list: today and the 14 days before it (none before the
 * person joined), newest first, each meal with its planned dish, whether it
 * was marked Skipping, and the person's correction.
 */
export async function getFoodLogWeek(user: User, now: Date = new Date()): Promise<FoodLogWeek | null> {
    if (!keepsFoodLog(user)) return null;
    const fs = adminFirestore();
    const hid = user.householdId;
    const today = localTime(now).date;
    const start = await startDates(fs, user);
    const dates = correctionDates(today, start.person);
    if (dates.length === 0) return { today, days: [] };

    const [{ snapshots }, todayMeals, datedMeals, corrections] = await Promise.all([
        recentSnapshots(fs, hid, today, start.household),
        findMeals(fs, hid, [today]),
        fs.getAll(...dates.map(date => fs.doc(datedMealPath(hid, date)))),
        readCorrections(fs, hid, user.uid, dates[dates.length - 1], today),
    ]);

    const live = todayMeals.get(today) ?? null;
    const days: FoodLogDay[] = dates.map((date, i) => {
        // Skips are only ever saved on the dated doc (monthly days drop them).
        const attendance = datedMeals[i].exists ? datedMeals[i].data()?.attendance?.[user.uid] : undefined;
        const snapshot = date === today ? null : snapshots.get(date);
        const answers = corrections.get(date);
        return {
            date,
            meals: MEAL_SLOTS.map(slot => {
                const dish = date === today ? dishNutrition(live?.[slot]) : snapshot?.[slot] ?? null;
                return {
                    slot,
                    dish: dish ? { name: dish.name, ...(dish.kcal ? { kcal: dish.kcal } : {}) } : null,
                    skipping: attendance?.[slot] === false,
                    correction: answers?.[slot]?.answer ?? null,
                };
            }),
        };
    });
    return { today, days };
}

/**
 * Save or clear (answer null) the person's correction of one of their own
 * meals, from today or the 14 days before it. "Ate it" and "Ate half" copy
 * the planned dish and its values. Saving the same correction again changes
 * nothing; any real change bumps the person's `version` in the same
 * transaction.
 */
export async function saveFoodCorrection(user: User, input: unknown, now: Date = new Date()): Promise<CorrectionResult> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const today = localTime(now).date;
    const parsed = parseCorrectionInput(input, today);
    if (!parsed) return { ok: false, error: 'invalid' };
    const { date, slot, answer } = parsed;
    const fs = adminFirestore();
    const hid = user.householdId;

    try {
        const start = await startDates(fs, user);
        if (start.person && date < start.person) return { ok: false, error: 'not-eligible' };

        let next: Correction | null = null;
        if (answer) {
            const needsDish = answer === 'ate' || answer === 'half';
            next = buildCorrection(answer, needsDish ? await plannedDish(fs, hid, date, slot, today, start.household) : null);
            if (!next) return { ok: false, error: 'no-dish' };
        }

        const ref = fs.doc(`${correctionsPath(hid, user.uid)}/${date}`);
        const logRef = fs.doc(foodLogPath(hid, user.uid));
        await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const data = snap.data() ?? {};
            if (sameCorrection(readCorrection(data[slot]), next)) return;
            const stamp = FieldValue.serverTimestamp();
            if (next) {
                // mergeFields replaces the whole meal entry, so an old dish copy can't linger.
                tx.set(
                    ref,
                    { date, [slot]: { ...next, answered_at: stamp, answered_by: user.uid }, updated_at: stamp },
                    { mergeFields: ['date', slot, 'updated_at'] },
                );
            } else if (MEAL_SLOTS.some(other => other !== slot && readCorrection(data[other]))) {
                tx.update(ref, { [slot]: FieldValue.delete(), updated_at: stamp });
            } else {
                tx.delete(ref);
            }
            tx.set(logRef, { version: FieldValue.increment(1), updated_at: stamp }, { merge: true });
        });
        return { ok: true, correction: next?.answer ?? null };
    } catch (err) {
        console.error('[foodLog] correction failed:', err);
        return { ok: false, error: 'failed' };
    }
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

/** A member left the household: their food record and corrections go with them. */
export async function deleteFoodLog(hid: string, uid: string): Promise<void> {
    if (!isSafeDocId(hid) || !isSafeDocId(uid)) return;
    const fs = adminFirestore();
    await fs.recursiveDelete(fs.doc(foodLogPath(hid, uid)));
}
