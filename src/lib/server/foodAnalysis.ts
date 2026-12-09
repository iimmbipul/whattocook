import 'server-only';

import { createHash } from 'node:crypto';
import { FieldPath, FieldValue, Timestamp, type DocumentData } from 'firebase-admin/firestore';
import type { User } from '@/types/meal';
import { MEMBERS_COLLECTION } from './currentUser';
import { adminFirestore } from './firebaseAdmin';
import { isSafeDocId } from './guards';
import { masterMenu, type MasterMenu } from './masterMenu';
import {
    createSnapshots,
    deleteFoodLog,
    foodLogPath,
    keepsFoodLog,
    readCorrections,
    readSnapshots,
    startDates,
    type DayRecord,
    type FoodPerson,
    type Fs,
} from './foodLog';
import { localTime } from '../ratings/logic';
import { MEAL_SLOTS, isIsoDate, mealState, readReminder, type PlanSnapshot } from '../consumption/logic';
import { analysisKeySource, analysisRange, datesOf, dayStatus, parseExclusions, previousRange, type Exclusions, type Range } from '../analysis/period';
import {
    MINIMUM,
    comparePeriods,
    dishKey,
    isEaten,
    isMainSlot,
    periodNutrition,
    proteinConsistency,
    readValues,
    withMasterValues,
    type DayInput,
    type DishValues,
    type MealInput,
    type PeriodResult,
} from '../analysis/nutrition';
import { calorieWorking, parseFoodProfile, readFoodProfile, targetsFor } from '../analysis/targets';
import { qualityScore } from '../analysis/foodGroups';
import { buildSummary, type FoodSummary } from '../analysis/summary';
import type { AnalysisResponse, FoodProfileData, ProfileSaveResult, SharedPerson } from '../analysis/types';

/*
 * The food analysis service (P1). One entry point, getFoodAnalysis, runs the
 * pure modules under src/lib/analysis/ in order: the period and left-out
 * days, each day's meals (plan snapshot, advance skips, corrections, snacks),
 * the nutrition engine, targets, the plate score, then the summary.
 *
 *   households/{hid}/food_log/{uid}
 *       profile, target_overrides: the private food profile
 *       share_with_owner: a member let the owner see their analysis
 *       reminder: the optional weekly reminder (src/lib/server/foodLog.ts)
 *   households/{hid}/food_log/{uid}/analysis/{sha256 of the key}
 *       Saved summaries, 30 days. The key holds the period, left-out days,
 *       the person's `version`, the master-menu fingerprint and
 *       ANALYSIS_VERSION, so any change that could alter a result misses.
 *
 * Only the person sees their profile, targets and analysis. An owner sees a
 * member's analysis only while the member shares it, and then without the
 * profile, targets or AI insights.
 */

const CACHE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const analysisPath = (hid: string, uid: string) => `${foodLogPath(hid, uid)}/analysis`;

type View = 'self' | 'owner';

export interface AnalysisInput {
    days?: unknown;
    from?: unknown;
    to?: unknown;
    weekdays?: unknown;
    dates?: unknown;
    subject?: unknown;
}

/** The person whose analysis is asked for: yourself, or (owners) a member who shares theirs. */
async function resolveSubject(fs: Fs, user: User, subject: unknown): Promise<{ person: FoodPerson; view: View; name?: string } | 'not-shared'> {
    if (subject === undefined || subject === null || subject === '' || subject === user.uid) {
        return { person: { uid: user.uid, role: user.role, householdId: user.householdId }, view: 'self' };
    }
    if (user.role !== 'user' || !isSafeDocId(subject)) return 'not-shared';
    const [member, log] = await fs.getAll(fs.doc(`${MEMBERS_COLLECTION}/${subject}`), fs.doc(foodLogPath(user.householdId, subject)));
    if (!member.exists || member.data()?.linkedUserId !== user.householdId) return 'not-shared';
    if (log.data()?.share_with_owner !== true) return 'not-shared';
    return { person: { uid: subject, role: 'member', householdId: user.householdId }, view: 'owner', name: memberName(member.data()) };
}

/** A member's first name for the owner's picker (never their phone number). */
function memberName(data: DocumentData | undefined): string {
    const name = typeof data?.displayName === 'string' ? data.displayName.trim() : '';
    return (name || String(data?.email ?? '').split('@')[0] || '').slice(0, 60);
}

/** Skips marked on the household's dated meal docs, for this person. */
async function readSkips(fs: Fs, hid: string, uid: string, from: string, to: string): Promise<Map<string, Record<string, unknown>>> {
    const snap = await fs
        .collection(`households/${hid}/meals`)
        .where(FieldPath.documentId(), '>=', from)
        .where(FieldPath.documentId(), '<=', to)
        .select('attendance')
        .get();
    const out = new Map<string, Record<string, unknown>>();
    for (const doc of snap.docs) {
        const mine = doc.data()?.attendance?.[uid];
        if (isIsoDate(doc.id) && mine && typeof mine === 'object') out.set(doc.id, mine as Record<string, unknown>);
    }
    return out;
}

/** A stored dish copy (snapshot, correction or snack) as analysis values, gaps filled from the master menu. */
function dishValues(copy: { name: string } & object, master: MasterMenu): DishValues {
    return withMasterValues({ name: copy.name, ...readValues(copy) }, master.values.index);
}

/** Each day of `dates` as the engine reads it. Periods end yesterday, so no meal is still "planned". */
export function buildDays(
    dates: string[],
    ctx: {
        today: string;
        exclusions: Exclusions;
        joined: string | null;
        snapshots: Map<string, PlanSnapshot>;
        skips: Map<string, Record<string, unknown>>;
        records: Map<string, DayRecord>;
        master: MasterMenu;
    },
): DayInput[] {
    return dates.map(date => {
        const status = dayStatus(date, ctx.exclusions, ctx.joined);
        if (status !== 'eligible') return { date, status, meals: [] };
        const snapshot = ctx.snapshots.get(date);
        const record = ctx.records.get(date);
        const skips = ctx.skips.get(date);
        const meals: MealInput[] = MEAL_SLOTS.map(slot => {
            const planned = snapshot?.[slot] ?? null;
            const correction = record?.meals[slot] ?? null;
            const state = mealState({ date, today: ctx.today, planned, skipping: skips?.[slot] === false, correction });
            const source = correction?.dish ?? planned;
            return {
                slot,
                state: state === 'planned' ? 'unknown' : state,
                dish: source ? dishValues(source, ctx.master) : null,
                corrected: !!correction,
                time: correction?.time ?? null,
            };
        });
        for (const snack of record?.snacks ?? []) {
            const known = snack.source !== 'other';
            meals.push({
                slot: 'snack',
                state: !known ? 'elsewhere' : snack.portion === 0.5 ? 'half' : 'ate',
                dish: known ? dishValues(snack, ctx.master) : null,
                corrected: true,
                time: snack.time ?? null,
            });
        }
        return { date, status, meals };
    });
}

/** Eaten breakfasts, lunches and dinners with a dish, for the plate score (skipped meals never lower it). */
function qualityMeals(result: PeriodResult, master: MasterMenu) {
    return result.days.flatMap(day =>
        day.meals
            .filter(m => isMainSlot(m.slot) && isEaten(m.state) && m.state !== 'elsewhere' && m.name)
            .map(m => ({ name: m.name as string, ingredients: master.values.index.get(dishKey(m.name as string))?.ingredients ?? [] })),
    );
}

function cacheId(keySource: string, view: View): string {
    return createHash('sha256').update(`${keySource}|${view}`).digest('hex').slice(0, 40);
}

async function readCachedSummary(fs: Fs, hid: string, uid: string, id: string): Promise<FoodSummary | null> {
    try {
        const doc = await fs.doc(`${analysisPath(hid, uid)}/${id}`).get();
        const data = doc.data();
        if (!data || !(data.expires_at instanceof Timestamp) || data.expires_at.toMillis() < Date.now()) return null;
        return typeof data.summary === 'string' ? (JSON.parse(data.summary) as FoodSummary) : null;
    } catch (err) {
        console.warn('[foodAnalysis] reading a saved result failed:', err);
        return null;
    }
}

async function writeCachedSummary(fs: Fs, hid: string, uid: string, id: string, keySource: string, view: View, summary: FoodSummary) {
    try {
        const col = fs.collection(analysisPath(hid, uid));
        await col.doc(id).set({
            key_source: keySource,
            view,
            summary: JSON.stringify(summary),
            created_at: FieldValue.serverTimestamp(),
            expires_at: Timestamp.fromMillis(Date.now() + CACHE_DAYS * DAY_MS),
        });
        // Tidy a few expired results on the way out.
        const old = await col.where('expires_at', '<', Timestamp.now()).limit(10).get();
        await Promise.all(old.docs.map(d => d.ref.delete()));
    } catch (err) {
        console.warn('[foodAnalysis] saving a result failed:', err);
    }
}

/** Summary for one person and period, plus what the insights step needs. */
export interface ComputedAnalysis {
    today: string;
    person: FoodPerson;
    view: View;
    name?: string;
    range: Range;
    exclusions: Exclusions;
    summary: FoodSummary;
}

/**
 * The analysis for a period and left-out days. Served from a saved result
 * when nothing it depends on changed; otherwise worked out from the
 * household's plan snapshots (saving any that are missing), the person's
 * skips, corrections and snacks, and saved for 30 days.
 */
export async function computeFoodAnalysis(user: User, input: AnalysisInput, now: Date = new Date()): Promise<ComputedAnalysis | Exclude<AnalysisResponse, { ok: true }>> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const today = localTime(now).date;
    const presetOrCustom = input.from !== undefined || input.to !== undefined ? { from: input.from, to: input.to } : { days: input.days };
    const range = analysisRange(presetOrCustom, today);
    if (!range) return { ok: false, error: 'invalid' };
    const exclusions = parseExclusions({ weekdays: input.weekdays, dates: input.dates });
    const previous = previousRange(range);
    const fs = adminFirestore();

    const subject = await resolveSubject(fs, user, input.subject);
    if (subject === 'not-shared') return { ok: false, error: 'not-shared' };
    const { person, view } = subject;
    const hid = person.householdId;

    const [logDoc, master] = await Promise.all([fs.doc(foodLogPath(hid, person.uid)).get(), masterMenu(fs)]);
    const log = logDoc.data() ?? {};
    const version = typeof log.version === 'number' ? log.version : 0;
    const keySource = analysisKeySource({ range, exclusions, version, masterVersion: master.values.version });
    const id = cacheId(keySource, view);
    const cached = await readCachedSummary(fs, hid, person.uid, id);
    if (cached) return { today, person, view, name: subject.name, range, exclusions, summary: cached };

    const start = await startDates(fs, person);
    const from = previous.from;
    const to = range.to;
    const allDates = datesOf({ from, to, days: previous.days + range.days });
    const [snapshots, skips, records] = await Promise.all([
        readSnapshots(fs, hid, from, to),
        readSkips(fs, hid, person.uid, from, to),
        readCorrections(fs, hid, person.uid, from, to),
    ]);
    // Days that count and have no saved plan yet are saved now, so every later analysis reads the same plan.
    const missing = allDates.filter(date => !snapshots.has(date) && dayStatus(date, exclusions, start.person ?? start.household) === 'eligible');
    for (const [date, snapshot] of await createSnapshots(fs, hid, missing)) snapshots.set(date, snapshot);

    const ctx = { today, exclusions, joined: start.person ?? start.household, snapshots, skips, records, master };
    const current = periodNutrition(buildDays(datesOf(range), ctx));
    const before = periodNutrition(buildDays(datesOf(previous), ctx));
    const year = Number(today.slice(0, 4));
    const stored = readFoodProfile(log, year);
    const targets = view === 'self' ? targetsFor(stored.profile, stored.overrides, year) : null;

    const summary = buildSummary({
        range,
        previousRange: previous,
        exclusions,
        current,
        previous: before,
        comparison: comparePeriods(current, before),
        targets,
        proteinConsistency: proteinConsistency(current, targets?.byKey.protein_g.value ?? null),
        quality: qualityScore(qualityMeals(current, master)),
        minimum: MINIMUM,
    });
    await writeCachedSummary(fs, hid, person.uid, id, keySource, view, summary);
    return { today, person, view, name: subject.name, range, exclusions, summary };
}

export async function getFoodAnalysis(user: User, input: AnalysisInput, now: Date = new Date()): Promise<AnalysisResponse> {
    try {
        const result = await computeFoodAnalysis(user, input, now);
        if ('ok' in result) return result;
        return {
            ok: true,
            today: result.today,
            subject: { uid: result.person.uid, self: result.view === 'self', ...(result.name ? { name: result.name } : {}) },
            summary: result.summary,
        };
    } catch (err) {
        console.error('[foodAnalysis] analysis failed:', err);
        return { ok: false, error: 'failed' };
    }
}

// ---------------------------------------------------------------------------
// Food profile, sharing and "Delete my food data"
// ---------------------------------------------------------------------------

function profileData(user: User, log: DocumentData, now: Date): FoodProfileData {
    const year = Number(localTime(now).date.slice(0, 4));
    const { profile, overrides } = readFoodProfile(log, year);
    return {
        profile,
        overrides,
        targets: targetsFor(profile, overrides, year),
        working: calorieWorking(profile, year),
        currentYear: year,
        sharing: { allowed: user.role === 'member', on: user.role === 'member' && log.share_with_owner === true },
        reminder: { weekly: readReminder(log.reminder).weekly },
    };
}

/** The person's own profile, typed targets and the targets worked out from them. */
export async function getFoodProfile(user: User, now: Date = new Date()): Promise<FoodProfileData | null> {
    if (!keepsFoodLog(user)) return null;
    const doc = await adminFirestore().doc(foodLogPath(user.householdId, user.uid)).get();
    return profileData(user, doc.data() ?? {}, now);
}

/**
 * Save the profile and typed targets, replacing the old ones. Bumps
 * `version`, so the next analysis uses the new targets.
 */
export async function saveFoodProfile(user: User, input: unknown, now: Date = new Date()): Promise<ProfileSaveResult> {
    if (!keepsFoodLog(user)) return { ok: false, error: 'not-eligible' };
    const year = Number(localTime(now).date.slice(0, 4));
    const parsed = parseFoodProfile(input, year);
    if (!parsed.ok) return { ok: false, error: 'invalid', field: parsed.field };
    try {
        const ref = adminFirestore().doc(foodLogPath(user.householdId, user.uid));
        await ref.set(
            {
                profile: parsed.profile,
                target_overrides: parsed.overrides,
                version: FieldValue.increment(1),
                updated_at: FieldValue.serverTimestamp(),
            },
            { mergeFields: ['profile', 'target_overrides', 'version', 'updated_at'] },
        );
        return { ok: true, data: profileData(user, { ...(await ref.get()).data() }, now) };
    } catch (err) {
        console.error('[foodAnalysis] saving the profile failed:', err);
        return { ok: false, error: 'failed' };
    }
}

/** A member lets the household owner see their analysis (never their profile, targets or insights). */
export async function setFoodSharing(user: User, on: boolean): Promise<boolean> {
    if (!keepsFoodLog(user) || user.role !== 'member') return false;
    await adminFirestore().doc(foodLogPath(user.householdId, user.uid)).set({ share_with_owner: on === true }, { merge: true });
    return true;
}

/** The members who share their analysis with this owner. */
export async function listSharedAnalyses(user: User): Promise<SharedPerson[]> {
    if (user.role !== 'user' || !isSafeDocId(user.householdId)) return [];
    const fs = adminFirestore();
    const logs = await fs.collection(`households/${user.householdId}/food_log`).where('share_with_owner', '==', true).limit(30).get();
    const uids = logs.docs.map(d => d.id).filter(uid => isSafeDocId(uid) && uid !== user.uid);
    if (uids.length === 0) return [];
    const members = await fs.getAll(...uids.map(uid => fs.doc(`${MEMBERS_COLLECTION}/${uid}`)));
    return members
        .filter(m => m.exists && m.data()?.linkedUserId === user.householdId)
        .map(m => ({ uid: m.id, name: memberName(m.data()) || 'Member' }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** "Delete my food data": the profile, targets, corrections, snacks and saved results, in one step. */
export async function deleteMyFoodData(user: User): Promise<boolean> {
    if (!keepsFoodLog(user)) return false;
    await deleteFoodLog(user.householdId, user.uid);
    return true;
}
