import 'server-only';

import { createHash } from 'node:crypto';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { FieldValue, type DocumentData } from 'firebase-admin/firestore';
import type { User } from '@/types/meal';
import { adminFirestore } from './firebaseAdmin';
import { COOKS_COLLECTION } from './currentUser';
import { isSafeDocId } from './guards';
import { findMeals } from './mealLookup';
import { queueLevelChanges } from './milkbasketTrigger';
import { generationProviderOptions, hasAnyAiProvider, runWithFallback } from '../aiModels';
import { mealNameKey } from '../mealPhoto';
import { localTime } from '../ratings/logic';
import { createNotification } from '../notifications';
import { CATEGORIES, DEFAULT_CATALOG, defaultTracking, isCategory, itemTerms, type CatalogItem, type Category } from '../grocery/catalog';
import * as G from '../grocery/logic';
import type {
    CatalogRow,
    GroceryAdminView,
    GroceryError,
    GroceryResult,
    GroceryRow,
    GroceryView,
    IntervalChangeInfo,
    MealItems,
    MealNeedRow,
    Urgent,
    MarkedItem,
    NoteItem,
} from '../grocery/types';

/*
 * Data model:
 *
 *   grocery_catalog/{itemId}                  App-admin overrides of the built-in
 *                                             catalogue (src/lib/grocery/catalog.ts).
 *   dish_ingredients/{key}                    Cache: dish (+ its ingredient list) → item ids.
 *   households/{hid}/pantry/{itemId}          The household's item: names, level,
 *                                             interval and its source, dates.
 *   households/{hid}/pantry/{itemId}/events   History: report, bought, arrived,
 *                                             interval pinned or unpinned.
 *   households/{hid}/settings/grocery         Look-ahead days, daily limit, learning.
 *   households/{hid}/grocery_checks/{date}    The day's stock-check list, fixed when first
 *                                             built so the daily limit holds and it ends.
 *
 * Only the server reads and writes these (security rules deny the browser).
 * The hired cook (or the owner of a household with no cook) reports all four
 * levels in the daily stock check. Anyone in the household can mark an item
 * Out of stock or Full, add an item that isn't listed yet, and mark items bought.
 *
 * Level changes are handed to Milkbasket auto-order (src/lib/server/milkbasket.ts)
 * after the response is sent; it only reads them and, when it adds an item to
 * the basket, marks it bought through restockFromBasket.
 */

type Fs = ReturnType<typeof adminFirestore>;

const CATALOG_COLLECTION = 'grocery_catalog';
const DISH_CACHE_COLLECTION = 'dish_ingredients';
const pantryPath = (hid: string) => `households/${hid}/pantry`;
const settingsPath = (hid: string) => `households/${hid}/settings/grocery`;
const checkDayPath = (hid: string, date: string) => `households/${hid}/grocery_checks/${date}`;

const OUT_OF_STOCK_MERGE_MS = 30 * 60 * 1000;
const MAX_NAME = 40;

class GroceryNotFound extends Error {}
/** The item's level changed after the screen showed it. */
class GroceryChanged extends Error {}

/* ─── Catalogue ──────────────────────────────────────────────────────── */

interface LoadedCatalog {
    items: Map<string, CatalogItem>;
    index: { term: string; id: string }[];
    /** Firestore overrides: which ids are edited or hidden. */
    overrides: Map<string, { hidden: boolean }>;
}

let catalogCache: { at: number; value: LoadedCatalog } | null = null;
const CATALOG_TTL_MS = 5 * 60 * 1000;

function cleanText(value: unknown, max: number): string {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function readCatalogItem(id: string, data: DocumentData): CatalogItem | null {
    const en = cleanText(data.en, 60);
    if (!isSafeDocId(id) || !en) return null;
    return {
        id,
        en,
        hi: cleanText(data.hi, 60),
        or: cleanText(data.or, 60),
        category: isCategory(data.category) ? data.category : 'other',
        intervalDays: G.clampInterval(Number(data.intervalDays) || 7),
        aliases: Array.isArray(data.aliases)
            ? data.aliases.map((a: unknown) => cleanText(a, MAX_NAME)).filter(Boolean).slice(0, 20)
            : [],
        tracking: data.tracking === 'meals' || data.tracking === 'level' ? data.tracking : defaultTracking(id),
    };
}

async function loadCatalog(fs: Fs, fresh = false): Promise<LoadedCatalog> {
    if (!fresh && catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.value;
    const items = new Map(DEFAULT_CATALOG.map(i => [i.id, i]));
    const overrides = new Map<string, { hidden: boolean }>();
    const snap = await fs.collection(CATALOG_COLLECTION).get();
    snap.forEach(doc => {
        const data = doc.data();
        const hidden = data.hidden === true;
        overrides.set(doc.id, { hidden });
        const item = readCatalogItem(doc.id, data);
        if (hidden) items.delete(doc.id);
        else if (item) items.set(doc.id, item);
    });
    const index = G.buildTermIndex([...items.values()].map(i => ({ id: i.id, names: itemTerms(i) })));
    const value = { items, index, overrides };
    catalogCache = { at: Date.now(), value };
    return value;
}

/* ─── Pantry records ─────────────────────────────────────────────────── */

interface PantryRecord {
    id: string;
    en: string;
    hi: string;
    or: string;
    category: Category;
    active: boolean;
    state: G.PantryState;
    levelAtMs: number | null;
    reportedByName: string | null;
    reportedByRole: GroceryRow['reportedByRole'];
    lastChange: IntervalChangeInfo | null;
    virtual: boolean;
    /** Staple or meal item. Not saved: it follows the catalogue (`trackingOf`). */
    tracking: G.Tracking;
    /** The cook needs it bought for a meal; cleared when bought or reported Full or Half. */
    urgent: Urgent | null;
}

type Role = NonNullable<GroceryRow['reportedByRole']>;
const isRole = (v: unknown): v is Role => v === 'user' || v === 'member' || v === 'cook';

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

const isSlot = (v: unknown): v is G.MealSlot => v === 'breakfast' || v === 'lunch' || v === 'dinner';

function readUrgent(value: unknown): Urgent | null {
    if (!value || typeof value !== 'object') return null;
    const u = value as Record<string, unknown>;
    if (!isDate(u.date) || !isSlot(u.slot) || typeof u.atMs !== 'number') return null;
    return { date: u.date, slot: u.slot, dish: cleanText(u.dish, 120), byName: cleanText(u.byName, 80) || null, atMs: u.atMs };
}

function readPantry(id: string, data: DocumentData, today: string): PantryRecord {
    const level: G.ItemLevel = G.isStockLevel(data.level) ? data.level : 'unknown';
    const source: G.IntervalSource = data.intervalSource === 'learned' || data.intervalSource === 'pinned' ? data.intervalSource : 'default';
    const change = data.lastChange && typeof data.lastChange === 'object' ? data.lastChange : null;
    return {
        id,
        en: cleanText(data.en, 60) || id,
        hi: cleanText(data.hi, 60),
        or: cleanText(data.or, 60),
        category: isCategory(data.category) ? data.category : 'other',
        active: data.active !== false,
        state: {
            level,
            intervalDays: G.clampInterval(Number(data.intervalDays) || 7),
            intervalSource: source,
            lastRestockDate: isDate(data.lastRestockDate) ? data.lastRestockDate : null,
            lastCheckedDate: isDate(data.lastCheckedDate) ? data.lastCheckedDate : null,
            nextCheckDate: isDate(data.nextCheckDate) ? data.nextCheckDate : today,
            lowReportedThisCycle: data.lowReportedThisCycle === true,
        },
        levelAtMs: typeof data.levelAtMs === 'number' ? data.levelAtMs : null,
        reportedByName: cleanText(data.reportedByName, 80) || null,
        reportedByRole: isRole(data.reportedByRole) ? data.reportedByRole : null,
        lastChange: change && typeof change.from === 'number' && typeof change.to === 'number' && isDate(change.date)
            ? { from: change.from, to: change.to, observedDays: Number(change.observedDays) || 0, date: change.date }
            : null,
        virtual: false,
        tracking: data.tracking === 'meals' || data.tracking === 'level' ? data.tracking : defaultTracking(id),
        urgent: readUrgent(data.urgent),
    };
}

function recordFromCatalog(item: CatalogItem, today: string): PantryRecord {
    return {
        id: item.id,
        en: item.en,
        hi: item.hi,
        or: item.or,
        category: item.category,
        active: true,
        state: G.newPantryState(item.intervalDays, today),
        levelAtMs: null,
        reportedByName: null,
        reportedByRole: null,
        lastChange: null,
        virtual: true,
        tracking: item.tracking,
        urgent: null,
    };
}

function toDoc(rec: PantryRecord, nowMs: number): DocumentData {
    return {
        itemId: rec.id,
        en: rec.en,
        hi: rec.hi,
        or: rec.or,
        category: rec.category,
        active: rec.active,
        level: rec.state.level,
        intervalDays: rec.state.intervalDays,
        intervalSource: rec.state.intervalSource,
        lastRestockDate: rec.state.lastRestockDate,
        lastCheckedDate: rec.state.lastCheckedDate,
        nextCheckDate: rec.state.nextCheckDate,
        lowReportedThisCycle: rec.state.lowReportedThisCycle,
        levelAtMs: rec.levelAtMs,
        reportedByName: rec.reportedByName,
        reportedByRole: rec.reportedByRole,
        lastChange: rec.lastChange,
        urgent: rec.urgent,
        updatedAtMs: nowMs,
    };
}

function toRow(rec: PantryRecord, needed?: { date: string; dishes: string[] }): GroceryRow {
    return {
        itemId: rec.id,
        en: rec.en,
        hi: rec.hi,
        or: rec.or,
        category: rec.category,
        level: rec.state.level,
        levelAtMs: rec.levelAtMs,
        reportedByName: rec.reportedByName,
        reportedByRole: rec.reportedByRole,
        neededOn: needed?.date ?? null,
        dishes: needed?.dishes ?? [],
        intervalDays: rec.state.intervalDays,
        intervalSource: rec.state.intervalSource,
        nextCheckDate: rec.state.nextCheckDate,
        lastCheckedDate: rec.state.lastCheckedDate,
        active: rec.active,
        virtual: rec.virtual,
        tracking: rec.tracking,
        urgent: rec.urgent,
    };
}

/** An admin's catalogue setting wins over what the pantry record knows. */
function trackingOf(rec: PantryRecord, catalog: LoadedCatalog): G.Tracking {
    return catalog.items.get(rec.id)?.tracking ?? rec.tracking;
}

/** When a level was last reported or bought, as a household-local moment. */
function reportedAt(rec: PantryRecord): string | null {
    if (rec.levelAtMs === null) return null;
    const t = localTime(new Date(rec.levelAtMs));
    return G.momentOf(t.date, t.minutes);
}

/** Operation ids from the screen: one per tap, so a retried tap is saved once. */
const isOpId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);

interface ReportOptions {
    opId?: string;
    /** The level's time the screen showed; a report is refused if it changed since (Empty is always saved). */
    expectedLevelAtMs?: number | null;
}

/** Optional extras sent with a report; undefined if they're malformed. */
function readReportOptions(raw: unknown): ReportOptions | undefined {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object') return undefined;
    const o = raw as Record<string, unknown>;
    const out: ReportOptions = {};
    if (o.opId !== undefined) {
        if (!isOpId(o.opId)) return undefined;
        out.opId = o.opId;
    }
    if (o.levelAtMs !== undefined) {
        if (o.levelAtMs !== null && (typeof o.levelAtMs !== 'number' || !Number.isFinite(o.levelAtMs))) return undefined;
        out.expectedLevelAtMs = o.levelAtMs as number | null;
    }
    return out;
}

const categoryOrder = (c: Category) => CATEGORIES.indexOf(c);

function actorName(user: User): string {
    return user.displayName?.trim() || (user.email && !user.email.endsWith('@cook.local') ? user.email.split('@')[0] : '') || user.phoneNumber || '';
}

/* ─── Who can do what ────────────────────────────────────────────────── */

async function hasHiredCook(fs: Fs, hid: string): Promise<boolean> {
    const snap = await fs.collection(COOKS_COLLECTION).where('linkedUserId', '==', hid).limit(1).get();
    return !snap.empty;
}

/** The hired cook reports stock; in a household with no cook, the owner does. */
async function canCheckStock(fs: Fs, user: User): Promise<boolean> {
    if (user.role === 'cook') return true;
    if (user.role === 'user') return !(await hasHiredCook(fs, user.householdId));
    return false;
}

const validUser = (user: User) => isSafeDocId(user.uid) && isSafeDocId(user.householdId);

async function readSettings(fs: Fs, hid: string): Promise<G.GrocerySettings> {
    return G.cleanSettings((await fs.doc(settingsPath(hid)).get()).data());
}

/* ─── Menu look-ahead: which items the next few days need ────────────── */

function cacheDocId(key: string): string {
    const slug = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    const hash = createHash('sha1').update(key).digest('hex').slice(0, 12);
    return slug ? `${slug}-${hash}` : hash;
}

const dishMemo = new Map<string, string[]>();

const dishSchema = z.object({ item_ids: z.array(z.string()) });

function catalogList(catalog: LoadedCatalog): string {
    return [...catalog.items.values()].map(i => `${i.id}: ${i.en}`).join('\n');
}

async function aiDishItems(name: string, ingredients: string[], catalog: LoadedCatalog): Promise<string[]> {
    return runWithFallback('dish grocery items', async ({ model, maxRetries }) => {
        const { output } = await generateText({
            model,
            maxRetries,
            output: Output.object({ schema: dishSchema, name: 'dish_grocery_items' }),
            system: `You list the groceries an Indian home kitchen uses to cook a dish.
Choose ids only from this catalogue (id: name):
${catalogList(catalog)}
Return the ids of the items the dish needs: vegetables, flours and grains, pulses, dairy, oil and its main spices.
Leave out water and anything not in the catalogue. At most 15 ids.`,
            prompt: `Dish: ${name}\nIngredients: ${ingredients.join(', ') || '(not listed)'}`,
            temperature: 0.1,
            providerOptions: generationProviderOptions,
        });
        return output.item_ids.filter(id => catalog.items.has(id)).slice(0, 15);
    });
}

interface Dish {
    name: string;
    ingredients: string[];
}

/**
 * Catalogue items for each dish. Ingredients are matched locally first; AI is
 * used only for dishes with no ingredients or with words it can't match, and
 * the answer is cached for every household.
 */
async function itemsForDishes(fs: Fs, dishes: Dish[], catalog: LoadedCatalog): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    const keyed = dishes.map(d => {
        const ingredients = d.ingredients.map(i => cleanText(i, 80)).filter(Boolean).slice(0, 30);
        const key = `${mealNameKey(d.name)}|${ingredients.map(i => i.toLowerCase()).sort().join(',')}`;
        return { name: d.name, ingredients, key };
    });
    const missing = keyed.filter(d => {
        const memo = dishMemo.get(d.key);
        if (memo) result.set(d.name, memo.filter(id => catalog.items.has(id)));
        return !memo;
    });
    if (missing.length === 0) return result;

    const refs = missing.map(d => fs.doc(`${DISH_CACHE_COLLECTION}/${cacheDocId(d.key)}`));
    const snaps = await fs.getAll(...refs);
    await Promise.all(missing.map(async (d, i) => {
        const cached = snaps[i].data()?.itemIds;
        if (Array.isArray(cached)) {
            const ids = cached.filter((id: unknown): id is string => typeof id === 'string');
            dishMemo.set(d.key, ids);
            result.set(d.name, ids.filter(id => catalog.items.has(id)));
            return;
        }
        const local = d.ingredients.map(i => G.matchItem(catalog.index, i));
        let ids = [...new Set(local.filter((id): id is string => !!id))];
        const unmatched = d.ingredients.filter((_, j) => !local[j]);
        let aiUsed = false;
        if ((d.ingredients.length === 0 || unmatched.length > 0) && hasAnyAiProvider()) {
            try {
                ids = [...new Set([...ids, ...(await aiDishItems(d.name, d.ingredients, catalog))])];
                aiUsed = true;
            } catch (err) {
                console.warn('[grocery] dish mapping failed; using local matches only:', (err as Error).message);
                result.set(d.name, ids);
                return; // don't cache a partial answer
            }
        }
        dishMemo.set(d.key, ids);
        result.set(d.name, ids);
        await refs[i].set({ name: d.name.slice(0, 120), ingredients: d.ingredients, itemIds: ids, aiUsed, at: Date.now() });
    }));
    return result;
}

interface MenuNeeds {
    /** Every planned use of each item, from yesterday through the look-ahead. */
    uses: Map<string, G.MealUse[]>;
    /** Today's planned meals and the items each one needs. */
    today: { slot: G.MealSlot; dish: string; itemIds: string[] }[];
}

/**
 * What the menu needs, meal by meal. Yesterday is included so a meal that
 * already used an item (paneer at last night's dinner) can make the item
 * unsure again; the look-ahead starts today.
 */
async function menuNeeds(fs: Fs, hid: string, today: string, days: number, catalog: LoadedCatalog): Promise<MenuNeeds> {
    const dates = Array.from({ length: days + 1 }, (_, i) => G.addDays(today, i - 1));
    const meals = await findMeals(fs, hid, dates);
    const perDate = dates.map(date => {
        const meal = meals.get(date);
        const dishes = G.MEAL_SLOT_ORDER.flatMap(slot => {
            const item = meal?.[slot];
            if (!item || typeof item.item_name !== 'string' || !item.item_name.trim() || item.item_name === 'Not Set') return [];
            return [{ slot, name: item.item_name.trim(), ingredients: Array.isArray(item.ingredients) ? item.ingredients : [] }];
        });
        return { date, dishes };
    });
    const unique = new Map<string, Dish>();
    perDate.forEach(d => d.dishes.forEach(dish => unique.set(dish.name, dish)));
    const byDish = await itemsForDishes(fs, [...unique.values()], catalog);

    const uses = new Map<string, G.MealUse[]>();
    for (const { date, dishes } of perDate) {
        for (const dish of dishes) {
            for (const id of byDish.get(dish.name) ?? []) {
                const list = uses.get(id) ?? [];
                list.push({ date, slot: dish.slot, dish: dish.name });
                uses.set(id, list);
            }
        }
    }
    const todays = perDate.find(d => d.date === today)?.dishes ?? [];
    return { uses, today: todays.map(d => ({ slot: d.slot, dish: d.name, itemIds: byDish.get(d.name) ?? [] })) };
}

/** The first date from today that needs the item, and up to 3 dishes that day (for "Needed today: …"). */
function firstNeed(uses: G.MealUse[] | undefined, today: string): { date: string; dishes: string[] } | undefined {
    const coming = (uses ?? []).filter(u => u.date >= today);
    if (coming.length === 0) return undefined;
    const date = coming.reduce((min, u) => (u.date < min ? u.date : min), coming[0].date);
    const dishes = [...new Set(coming.filter(u => u.date === date).map(u => u.dish))].slice(0, 3);
    return { date, dishes };
}

/* ─── Views ──────────────────────────────────────────────────────────── */

const byUrgency = (a: GroceryRow, b: GroceryRow) =>
    G.LEVEL_RANK[a.level] - G.LEVEL_RANK[b.level]
    || (a.neededOn ?? '9999').localeCompare(b.neededOn ?? '9999')
    || a.en.localeCompare(b.en);

const byCategoryThenName = (a: GroceryRow, b: GroceryRow) =>
    Number(b.active) - Number(a.active) || categoryOrder(a.category) - categoryOrder(b.category) || a.en.localeCompare(b.en);

/** Everything the grocery screens need, shaped by who is asking. */
export async function getGroceryView(user: User, now: Date = new Date()): Promise<GroceryView> {
    const local = localTime(now);
    const today = local.date;
    const nowAt = G.momentOf(today, local.minutes);
    const fs = adminFirestore();
    const hid = user.householdId;
    const [settings, catalog, pantrySnap, canCheck] = await Promise.all([
        readSettings(fs, hid),
        loadCatalog(fs),
        fs.collection(pantryPath(hid)).get(),
        canCheckStock(fs, user),
    ]);
    const times = settings.mealTimes;
    const menu = await menuNeeds(fs, hid, today, settings.lookAheadDays, catalog).catch(err => {
        console.error('[grocery] menu look-ahead failed:', err);
        return { uses: new Map<string, G.MealUse[]>(), today: [] } as MenuNeeds;
    });
    const usesOf = (id: string) => menu.uses.get(id) ?? [];
    const needed = new Map<string, { date: string; dishes: string[] }>();
    for (const id of menu.uses.keys()) {
        const first = firstNeed(menu.uses.get(id), today);
        if (first) needed.set(id, first);
    }

    const records = new Map(pantrySnap.docs.map(d => [d.id, readPantry(d.id, d.data(), today)]));
    for (const id of menu.uses.keys()) {
        const item = catalog.items.get(id);
        if (!records.has(id) && item) records.set(id, recordFromCatalog(item, today));
    }
    const kindOf = (r: PantryRecord) => trackingOf(r, catalog);
    const rowOf = (r: PantryRecord) => ({ ...toRow(r, needed.get(r.id)), tracking: kindOf(r) });

    let checks: GroceryRow[] = [];
    let beforeMeal: MealNeedRow[] = [];
    let meals: MealItems[] = [];
    if (canCheck) {
        const candidates: G.CheckCandidate[] = [...records.values()].map(r => ({
            itemId: r.id,
            active: r.active,
            level: r.state.level,
            nextCheckDate: r.state.nextCheckDate,
            lastCheckedDate: r.state.lastCheckedDate,
            neededOn: needed.get(r.id)?.date ?? null,
            intervalDays: r.state.intervalDays,
            covered: kindOf(r) === 'meals' ? G.reportCovers(reportedAt(r), usesOf(r.id), nowAt, times) : undefined,
        }));
        const listed = await todaysCheckList(fs, hid, today, () => G.dailyChecks(candidates, today, settings.dailyCheckCap));
        const status = new Map([...records].map(([id, r]) => [id, { active: r.active, lastCheckedDate: r.state.lastCheckedDate }]));
        const pending = G.pendingChecks(listed, status, today);
        checks = pending.map(id => rowOf(records.get(id)!));

        // Before each of today's meals: live, so menu changes are asked about the same day.
        beforeMeal = G.beforeMealChecks(
            [...records.values()].map(r => ({
                itemId: r.id,
                active: r.active,
                tracking: kindOf(r),
                level: r.state.level,
                lastCheckedDate: r.state.lastCheckedDate,
                reportedAt: reportedAt(r),
                uses: usesOf(r.id),
            })),
            new Set(pending),
            nowAt,
            times,
        ).map(({ itemId, use }) => ({ ...rowOf(records.get(itemId)!), meal: use }));

        meals = menu.today.map(m => ({
            date: today,
            slot: m.slot,
            dish: m.dish,
            items: m.itemIds.flatMap(id => (records.has(id) ? [rowOf(records.get(id)!)] : [])),
        }));
    }

    const upcoming: MealNeedRow[] = G.upcomingNeeds(
        [...records.values()].map(r => ({
            itemId: r.id,
            active: r.active,
            tracking: kindOf(r),
            level: r.state.level,
            urgent: !!r.urgent && r.urgent.date >= today,
            uses: usesOf(r.id),
        })),
        nowAt,
        times,
    ).map(({ itemId, use, reason }) => ({ ...rowOf(records.get(itemId)!), meal: use, reason }));

    const saved = [...records.values()].filter(r => !r.virtual);
    const list = saved
        .filter(r => r.active && (G.LIST_LEVELS as readonly string[]).includes(r.state.level))
        .map(rowOf)
        .sort(byUrgency);
    const pantry = saved.map(rowOf).sort(byCategoryThenName);
    const lastCheckDate = saved.reduce<string | null>((max, r) => {
        const d = r.state.lastCheckedDate;
        return d && (!max || d > max) ? d : max;
    }, null);
    const catalogEntries = [...catalog.items.values()].map(i => ({ id: i.id, en: i.en, hi: i.hi, or: i.or, category: i.category, aliases: i.aliases }));

    return { today, canCheck, settings, checks, beforeMeal, meals, upcoming, list, pantry, catalog: catalogEntries, lastCheckDate };
}

/**
 * The day's stock-check list, built once and saved, so the daily limit holds
 * (checking items doesn't pull in the next batch) and the cook's list ends.
 * Items checked by anyone today drop off it.
 */
async function todaysCheckList(fs: Fs, hid: string, today: string, pick: () => string[]): Promise<string[]> {
    const ref = fs.doc(checkDayPath(hid, today));
    try {
        return await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const saved = snap.exists ? snap.data()?.items : undefined;
            if (Array.isArray(saved)) return saved.filter(isSafeDocId);
            const items = pick();
            tx.set(ref, { items, createdAtMs: Date.now() });
            return items;
        });
    } catch (err) {
        console.error('[grocery] daily check list failed:', err);
        return pick();
    }
}

/* ─── Cook: reports, notes ───────────────────────────────────────────── */

function tsMillis(value: unknown): number {
    if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis: unknown }).toMillis === 'function') {
        return (value as { toMillis: () => number }).toMillis();
    }
    return typeof value === 'number' ? value : 0;
}

/** One bell notification per run of Empty reports: later ones within 30 minutes are added to it. */
async function notifyOutOfStock(fs: Fs, user: User, names: string[], nowMs: number): Promise<void> {
    if (names.length === 0) return;
    try {
        const col = fs.collection(`households/${user.householdId}/notifications`);
        const recent = await col.orderBy('createdAt', 'desc').limit(5).get();
        const mine = recent.docs.find(d => {
            const n = d.data();
            return n.type === 'grocery_out' && n.actorId === user.uid && nowMs - tsMillis(n.createdAt) < OUT_OF_STOCK_MERGE_MS;
        });
        if (mine) {
            const existing = String(mine.data().payload?.items ?? '').split(', ').filter(Boolean);
            const merged = [...new Set([...existing, ...names])].slice(0, 20);
            await mine.ref.update({ 'payload.items': merged.join(', '), 'payload.count': merged.length, readBy: [] });
            return;
        }
        await createNotification(user.householdId, {
            type: 'grocery_out',
            actorId: user.uid,
            actorName: '',
            payload: { items: names.join(', '), count: names.length },
        });
    } catch (err) {
        console.error('[grocery] out-of-stock notification failed:', err);
    }
}

/**
 * "Paneer is out: needed for Palak paneer, dinner". One notification per item
 * and meal (a fixed id), so two people reporting the same shortage, or a
 * retried tap, don't send two. It is sent again only if it got worse: from
 * Not enough to None, or newly urgent.
 */
async function notifyShort(
    fs: Fs,
    user: User,
    short: { itemId: string; name: string; level: 'empty' | 'quarter'; urgent: boolean; date: string; slot: G.MealSlot; dish: string },
): Promise<void> {
    const ref = fs.doc(`households/${user.householdId}/notifications/short-${short.date}-${short.slot}-${short.itemId}`);
    const payload = { item: short.name, dish: short.dish, level: short.level, urgent: short.urgent ? 1 : 0 };
    try {
        await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const fresh = { payload, readBy: [], createdAt: FieldValue.serverTimestamp(), actorId: user.uid, actorName: actorName(user) || '' };
            if (!snap.exists) {
                tx.set(ref, { type: 'grocery_short', date: short.date, mealType: short.slot, ...fresh });
                return;
            }
            const before = (snap.data()?.payload ?? {}) as Record<string, unknown>;
            const worse = (short.level === 'empty' && before.level !== 'empty') || (short.urgent && before.urgent !== 1);
            if (worse) tx.update(ref, fresh);
        });
    } catch (err) {
        console.error('[grocery] shortage notification failed:', err);
    }
}

/**
 * Record a level for one item, by anyone allowed to: the same rules as the
 * cook's check (shopping list, next check, learning from run-outs), the item
 * is tracked again if it was not, and a new item joins the household pantry.
 * Empty sends the out-of-stock notification.
 */
interface RecordOptions extends ReportOptions {
    /** A new item that isn't in the catalogue (typed by someone). */
    newItem?: PantryRecord;
    /** Extra fields for the event, such as the meal a shortage is about. */
    event?: Record<string, unknown>;
    /** Set (or clear, with null) the urgent request; left alone when undefined. */
    urgent?: Urgent | null;
    /** Send the usual out-of-stock notification for Empty (default true). */
    notify?: boolean;
}

async function recordLevel(
    user: User,
    itemId: string,
    level: G.StockLevel,
    now: Date,
    opts: RecordOptions = {},
): Promise<{ ok: true; item: MarkedItem; levelAtMs: number | null } | { ok: false; error: GroceryError }> {
    const fs = adminFirestore();
    const [settings, catalog] = await Promise.all([readSettings(fs, user.householdId), loadCatalog(fs)]);
    const today = localTime(now).date;
    const nowMs = now.getTime();
    const ref = fs.doc(`${pantryPath(user.householdId)}/${itemId}`);
    const eventRef = opts.opId ? ref.collection('events').doc(opts.opId) : ref.collection('events').doc();
    let item: MarkedItem | null = null;
    let from: G.ItemLevel = 'unknown';
    let repeated = false;
    // The item's level time once saved, so the screen can send it with a correction.
    let savedAt: number | null = null;
    try {
        await fs.runTransaction(async tx => {
            repeated = false;
            const [snap, earlier] = await Promise.all([tx.get(ref), opts.opId ? tx.get(eventRef) : Promise.resolve(null)]);
            const catalogItem = catalog.items.get(itemId);
            if (!snap.exists && !catalogItem && !opts.newItem) throw new GroceryNotFound();
            const rec = snap.exists ? readPantry(itemId, snap.data()!, today) : catalogItem ? recordFromCatalog(catalogItem, today) : opts.newItem!;
            item = { itemId, en: rec.en, hi: rec.hi, or: rec.or, isNew: !snap.exists };
            // The same tap sent twice (a retry): it was saved the first time.
            if (earlier?.exists) {
                repeated = true;
                savedAt = rec.levelAtMs;
                return;
            }
            // Someone changed it after this screen loaded: don't overwrite their
            // newer report with an answer about the old one. Out of stock always counts.
            if (opts.expectedLevelAtMs !== undefined && level !== 'empty' && rec.levelAtMs !== opts.expectedLevelAtMs) {
                throw new GroceryChanged();
            }
            from = rec.state.level;
            const { state, change } = G.applyReport(rec.state, level, today, settings.learning);
            const urgent = opts.urgent !== undefined ? opts.urgent : level === 'full' || level === 'half' ? null : rec.urgent;
            const updated: PantryRecord = {
                ...rec,
                state,
                active: true,
                virtual: false,
                levelAtMs: nowMs,
                reportedByName: actorName(user) || null,
                reportedByRole: user.role,
                lastChange: change ? { ...change, date: today } : rec.lastChange,
                urgent,
            };
            tx.set(ref, { ...toDoc(updated, nowMs), ...(snap.exists ? {} : { createdAtMs: nowMs, addedBy: user.uid }) }, { merge: true });
            tx.set(eventRef, {
                type: snap.exists ? 'report' : 'add',
                level,
                from: rec.state.level,
                by: user.uid,
                byName: actorName(user) || null,
                role: user.role,
                at: nowMs,
                date: today,
                change: change ?? null,
                hid: user.householdId,
                ...opts.event,
            });
            item = { itemId, en: updated.en, hi: updated.hi, or: updated.or, isNew: !snap.exists };
            savedAt = nowMs;
        });
    } catch (err) {
        if (err instanceof GroceryNotFound) return { ok: false, error: 'not-found' };
        if (err instanceof GroceryChanged) return { ok: false, error: 'changed' };
        console.error('[grocery] recordLevel failed:', err);
        return { ok: false, error: 'failed' };
    }
    const marked = item as MarkedItem | null;
    if (!marked) return { ok: false, error: 'failed' };
    if (repeated) return { ok: true, item: marked, levelAtMs: savedAt };
    if (level === 'empty' && opts.notify !== false) await notifyOutOfStock(fs, user, [marked.en], nowMs);
    queueLevelChanges(user.householdId, [{ itemId, name: marked.en, from, to: level }]);
    return { ok: true, item: marked, levelAtMs: savedAt };
}

/**
 * The cook reports how much of an item is left (from the daily check, the
 * before-meal rows or the Pantry page). `options`: `opId`, and `levelAtMs`
 * as the screen showed it, so a stale answer can't overwrite a newer one.
 */
export async function reportStock(user: User, itemId: unknown, level: unknown, now: Date = new Date(), options?: unknown): Promise<GroceryResult<{ levelAtMs: number | null }>> {
    const opts = readReportOptions(options);
    if (!validUser(user) || !isSafeDocId(itemId) || !G.isStockLevel(level) || !opts) return { ok: false, error: 'invalid' };
    if (!(await canCheckStock(adminFirestore(), user))) return { ok: false, error: 'forbidden' };
    const result = await recordLevel(user, itemId, level, now, opts);
    return result.ok ? { ok: true, data: { levelAtMs: result.levelAtMs } } : result;
}

/** Anyone in the household marks a listed item Out of stock or Full. */
export async function markItem(user: User, itemId: unknown, level: unknown, now: Date = new Date(), options?: unknown): Promise<GroceryResult<MarkedItem>> {
    const opts = readReportOptions(options);
    if (!validUser(user) || !isRole(user.role) || !isSafeDocId(itemId) || !G.isMemberLevel(level) || !opts) return { ok: false, error: 'invalid' };
    const result = await recordLevel(user, itemId, level, now, opts);
    return result.ok ? { ok: true, data: result.item } : result;
}

/**
 * "Something missing" on a meal: the cook, or an owner with no cook, says an
 * item is out ('empty') or not enough ('quarter') for that meal, and can ask
 * for it to be bought urgently. The dish comes from the menu, not the screen.
 * One notification per item and meal tells the household which meal is at risk.
 */
export async function reportShort(user: User, input: unknown, now: Date = new Date()): Promise<GroceryResult<MarkedItem>> {
    if (!validUser(user) || !input || typeof input !== 'object') return { ok: false, error: 'invalid' };
    const r = input as Record<string, unknown>;
    const opts = readReportOptions({ opId: r.opId });
    const today = localTime(now).date;
    if (!opts || !isSafeDocId(r.itemId) || (r.level !== 'empty' && r.level !== 'quarter') || !isSlot(r.slot)
        || !isDate(r.date) || r.date < G.addDays(today, -1) || r.date > G.addDays(today, 7) || typeof r.urgent !== 'boolean') {
        return { ok: false, error: 'invalid' };
    }
    const fs = adminFirestore();
    if (!(await canCheckStock(fs, user))) return { ok: false, error: 'forbidden' };
    const meal = (await findMeals(fs, user.householdId, [r.date])).get(r.date);
    const dish = meal?.[r.slot];
    if (!dish || !G.MEAL_SLOT_ORDER.includes(r.slot) || typeof dish.item_name !== 'string' || !dish.item_name.trim() || dish.item_name === 'Not Set') {
        return { ok: false, error: 'invalid' };
    }
    const mealRef = { date: r.date, slot: r.slot, dish: dish.item_name.trim().slice(0, 120) };
    const result = await recordLevel(user, r.itemId, r.level, now, {
        opId: opts.opId,
        event: { type: 'short', meal: mealRef, urgent: r.urgent },
        urgent: r.urgent ? { ...mealRef, byName: actorName(user) || null, atMs: now.getTime() } : undefined,
        notify: false,
    });
    if (!result.ok) return result;
    await notifyShort(fs, user, { itemId: r.itemId, name: result.item.en, level: r.level, urgent: r.urgent, ...mealRef });
    return { ok: true, data: result.item };
}

const newItemSchema = z.object({
    catalog_id: z.string(),
    name_en: z.string(),
    name_hi: z.string(),
    name_or: z.string(),
    category: z.enum(CATEGORIES),
    interval_days: z.number(),
});

/** Names for an item someone typed: English, Hindi and Odia, its category and check interval. */
async function nameNewItem(typed: string, catalog: LoadedCatalog): Promise<{ catalogId: string | null; en: string; hi: string; or: string; category: Category; intervalDays: number }> {
    const fallback = { catalogId: null, en: typed.charAt(0).toUpperCase() + typed.slice(1), hi: '', or: '', category: 'other' as Category, intervalDays: 7 };
    if (!hasAnyAiProvider()) return fallback;
    try {
        const ai = await runWithFallback('grocery item name', async ({ model, maxRetries }) => {
            const { output } = await generateText({
                model,
                maxRetries,
                output: Output.object({ schema: newItemSchema, name: 'grocery_item' }),
                system: `Someone in an Indian home typed the name of a grocery or household supply item, in Hindi, Odia, English or a mix.
- catalog_id: the id from the catalogue below if it is the same item, otherwise "".
- name_en: its plain English name (at most 4 words, first letter capital).
- name_hi: its name in Hindi (Devanagari). name_or: its name in Odia (Odia script).
- category: one of ${CATEGORIES.join(', ')}.
- interval_days: how often a household should check how much is left (1 to 30).
Catalogue (id: name):
${catalogList(catalog)}`,
                prompt: `Item: ${typed}`,
                temperature: 0.1,
                providerOptions: generationProviderOptions,
            });
            return output;
        });
        // Keep the name people typed when it is in Latin script ("Makhana", not
        // "Fox nuts"); AI's English name is used only when they typed Hindi or Odia.
        const typedLatin = /^[\p{Script=Latin}\p{N}\s.'&()/-]+$/u.test(typed);
        const en = typedLatin ? fallback.en : cleanText(ai.name_en, MAX_NAME);
        if (!en) return fallback;
        return {
            catalogId: catalog.items.has(ai.catalog_id) ? ai.catalog_id : null,
            en,
            hi: cleanText(ai.name_hi, MAX_NAME),
            or: cleanText(ai.name_or, MAX_NAME),
            category: isCategory(ai.category) ? ai.category : 'other',
            intervalDays: G.clampInterval(ai.interval_days),
        };
    } catch (err) {
        console.error('[grocery] naming a new item failed:', err);
        return fallback;
    }
}

/**
 * Anyone in the household adds an item by name with its status. If the name
 * (or a spelling or plural of it) is already in the household or the
 * catalogue, that item is marked instead of adding a duplicate.
 */
export async function addItem(user: User, name: unknown, level: unknown, now: Date = new Date()): Promise<GroceryResult<MarkedItem>> {
    if (!validUser(user) || !isRole(user.role) || !G.isMemberLevel(level)) return { ok: false, error: 'invalid' };
    const typed = cleanText(name, MAX_NAME);
    if (typed.length < 2) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    const today = localTime(now).date;
    const [catalog, pantrySnap] = await Promise.all([loadCatalog(fs), fs.collection(pantryPath(user.householdId)).get()]);

    const known: G.NamedItem[] = [
        ...pantrySnap.docs.map(d => {
            const r = readPantry(d.id, d.data(), today);
            const c = catalog.items.get(d.id);
            return { id: d.id, names: [r.en, r.hi, r.or, ...(c ? c.aliases : [])].filter(Boolean) };
        }),
        ...[...catalog.items.values()].map(i => ({ id: i.id, names: itemTerms(i) })),
    ];
    const existing = G.exactItem(known, typed);
    const named = existing ? null : await nameNewItem(typed, catalog);
    const itemId = existing?.id ?? named!.catalogId ?? customId(named!.en);
    const newItem = named && !named.catalogId
        ? recordFromCatalog({ id: itemId, en: named.en, hi: named.hi, or: named.or, category: named.category, intervalDays: named.intervalDays, aliases: [], tracking: 'level' }, today)
        : undefined;
    const result = await recordLevel(user, itemId, level, now, { newItem });
    return result.ok ? { ok: true, data: result.item } : result;
}

/** Bought (members, owner) or Groceries arrived (cook): the items are full again. `options.opId` makes a retry safe. */
export async function restockItems(user: User, itemIds: unknown, now: Date = new Date(), options?: unknown): Promise<GroceryResult> {
    const opts = readReportOptions(options);
    if (!validUser(user) || !opts) return { ok: false, error: 'invalid' };
    const ids = Array.isArray(itemIds) ? [...new Set(itemIds.filter(isSafeDocId))].slice(0, 50) : [];
    if (ids.length === 0) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    const catalog = await loadCatalog(fs);
    const today = localTime(now).date;
    const nowMs = now.getTime();
    const refs = ids.map(id => fs.doc(`${pantryPath(user.householdId)}/${id}`));
    const changes: { itemId: string; name: string; from: string; to: string }[] = [];
    try {
        await fs.runTransaction(async tx => {
            changes.length = 0;
            const eventRefs = refs.map(ref => (opts.opId ? ref.collection('events').doc(opts.opId) : ref.collection('events').doc()));
            const snaps = await tx.getAll(...refs);
            const earlier = opts.opId ? await tx.getAll(...eventRefs) : [];
            snaps.forEach((snap, i) => {
                const catalogItem = catalog.items.get(ids[i]);
                if (!snap.exists && !catalogItem) return;
                if (earlier[i]?.exists) return; // this tap was already saved
                const rec = snap.exists ? readPantry(ids[i], snap.data()!, today) : recordFromCatalog(catalogItem!, today);
                changes.push({ itemId: ids[i], name: rec.en, from: rec.state.level, to: 'full' });
                const updated: PantryRecord = {
                    ...rec,
                    state: G.applyRestock(rec.state, today),
                    active: true,
                    virtual: false,
                    levelAtMs: nowMs,
                    reportedByName: actorName(user) || null,
                    reportedByRole: isRole(user.role) ? user.role : null,
                    urgent: null,
                };
                tx.set(refs[i], { ...toDoc(updated, nowMs), ...(snap.exists ? {} : { createdAtMs: nowMs, addedBy: user.uid }) }, { merge: true });
                tx.set(eventRefs[i], { type: user.role === 'cook' ? 'arrived' : 'bought', level: 'full', from: rec.state.level, by: user.uid, byName: actorName(user) || null, role: user.role, at: nowMs, date: today, hid: user.householdId });
            });
        });
        queueLevelChanges(user.householdId, changes);
        return { ok: true };
    } catch (err) {
        console.error('[grocery] restockItems failed:', err);
        return { ok: false, error: 'failed' };
    }
}

/**
 * Milkbasket auto-order added an item to the basket: mark it bought (Full, a
 * new cycle), like members' Bought. Returns false if the item isn't saved.
 */
export async function restockFromBasket(
    householdId: string,
    itemId: string,
    info: { requestId: string; productName: string },
    now: Date = new Date(),
): Promise<boolean> {
    if (!isSafeDocId(householdId) || !isSafeDocId(itemId)) return false;
    const fs = adminFirestore();
    const today = localTime(now).date;
    const nowMs = now.getTime();
    const ref = fs.doc(`${pantryPath(householdId)}/${itemId}`);
    const requestKey = `mb-${info.requestId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60)}`;
    const eventRef = info.requestId ? ref.collection('events').doc(requestKey) : ref.collection('events').doc();
    return fs.runTransaction(async tx => {
        const [snap, earlier] = await Promise.all([tx.get(ref), info.requestId ? tx.get(eventRef) : Promise.resolve(null)]);
        if (!snap.exists) return false;
        if (earlier?.exists) return true; // this order was already recorded
        const rec = readPantry(itemId, snap.data()!, today);
        const updated: PantryRecord = {
            ...rec,
            state: G.applyRestock(rec.state, today),
            active: true,
            virtual: false,
            levelAtMs: nowMs,
            reportedByName: 'Milkbasket',
            reportedByRole: null,
            urgent: null,
        };
        tx.set(ref, toDoc(updated, nowMs), { merge: true });
        tx.set(eventRef, {
            type: 'bought',
            level: 'full',
            by: 'milkbasket',
            byName: 'Milkbasket',
            role: null,
            at: nowMs,
            date: today,
            purchaseRequestId: info.requestId,
            productName: info.productName.slice(0, 120),
        });
        return true;
    });
}

/** The household's saved pantry items (names, level, tracked), for Milkbasket mapping. */
export async function listPantryItems(householdId: string, now: Date = new Date()): Promise<{
    itemId: string;
    en: string;
    hi: string;
    or: string;
    level: G.ItemLevel;
    active: boolean;
}[]> {
    if (!isSafeDocId(householdId)) return [];
    const today = localTime(now).date;
    const snap = await adminFirestore().collection(pantryPath(householdId)).get();
    return snap.docs.map(d => {
        const r = readPantry(d.id, d.data(), today);
        return { itemId: r.id, en: r.en, hi: r.hi, or: r.or, level: r.state.level, active: r.active };
    });
}

/** Stop (or resume) asking about an item. The cook, or the owner. */
export async function setItemTracking(user: User, itemId: unknown, active: unknown): Promise<GroceryResult> {
    if (!validUser(user) || !isSafeDocId(itemId) || typeof active !== 'boolean') return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    if (user.role !== 'user' && !(await canCheckStock(fs, user))) return { ok: false, error: 'forbidden' };
    const catalog = await loadCatalog(fs);
    const ref = fs.doc(`${pantryPath(user.householdId)}/${itemId}`);
    const today = localTime(new Date()).date;
    const catalogItem = catalog.items.get(itemId);
    try {
        await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            if (!snap.exists && !catalogItem) throw new GroceryNotFound();
            const rec = snap.exists ? readPantry(itemId, snap.data()!, today) : recordFromCatalog(catalogItem!, today);
            const nowMs = Date.now();
            tx.set(ref, { ...toDoc({ ...rec, active, virtual: false }, nowMs), ...(snap.exists ? {} : { createdAtMs: nowMs, addedBy: user.uid }) }, { merge: true });
        });
    } catch (err) {
        if (err instanceof GroceryNotFound) return { ok: false, error: 'not-found' };
        console.error('[grocery] setItemTracking failed:', err);
        return { ok: false, error: 'failed' };
    }
    return { ok: true };
}

const noteSchema = z.object({
    items: z.array(z.object({
        source: z.string(),
        catalog_id: z.string(),
        name_en: z.string(),
        name_hi: z.string(),
        name_or: z.string(),
        category: z.enum(CATEGORIES),
        interval_days: z.number(),
        level: z.enum(['full', 'half', 'quarter', 'empty', 'none']),
    })),
});

function customId(nameEn: string): string {
    const slug = nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    return `custom-${slug || createHash('sha1').update(nameEn).digest('hex').slice(0, 10)}`;
}

function fromCatalog(item: CatalogItem, level: G.StockLevel | null, source: string): NoteItem {
    return { itemId: item.id, en: item.en, hi: item.hi, or: item.or, category: item.category, intervalDays: item.intervalDays, level, isNew: false, source };
}

/**
 * Understand the cook's typed note ("pyaz khatam, aata aadha") without saving
 * anything: catalogue words are matched locally; only the rest goes to AI,
 * which names new items in English, Hindi and Odia.
 */
export async function parseGroceryNote(user: User, text: unknown): Promise<GroceryResult<NoteItem[]>> {
    if (!validUser(user) || typeof text !== 'string') return { ok: false, error: 'invalid' };
    const note = text.replace(/\s+/g, ' ').trim();
    if (!note || note.length > G.MAX_NOTE_LENGTH) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    if (!(await canCheckStock(fs, user))) return { ok: false, error: 'forbidden' };
    const catalog = await loadCatalog(fs);

    const found: NoteItem[] = [];
    const unmatched: string[] = [];
    for (const part of G.splitNote(note)) {
        const id = G.matchItem(catalog.index, part);
        const item = id ? catalog.items.get(id) : undefined;
        if (item) found.push(fromCatalog(item, G.parseLevelWords(part), part));
        else unmatched.push(part);
    }

    if (unmatched.length > 0) {
        if (!hasAnyAiProvider()) {
            if (found.length === 0) return { ok: false, error: 'ai-unavailable' };
        } else {
            try {
                const ai = await runWithFallback('grocery note', async ({ model, maxRetries }) => {
                    const { output } = await generateText({
                        model,
                        maxRetries,
                        output: Output.object({ schema: noteSchema, name: 'grocery_note' }),
                        system: `A cook in an Indian home typed a short note about kitchen stock, in Hindi, Odia, English or a mix (Hinglish).
For each grocery or kitchen supply item mentioned:
- source: the words of the note it came from.
- catalog_id: the id from the catalogue below if it is the same item, otherwise "".
- name_en: its plain English name (at most 4 words, first letter capital).
- name_hi: its name in Hindi (Devanagari). name_or: its name in Odia (Odia script).
- category: one of ${CATEGORIES.join(', ')}.
- interval_days: how often a household should check how much is left (1 to 30).
- level: "empty" if it has run out (khatam, finished, nahi hai), "quarter" if only a little is left (thoda, kam), "half" if about half (aadha), "full" if full, otherwise "none".
Ignore anything that is not a grocery or kitchen supply. At most ${G.MAX_ITEMS_PER_NOTE} items.
Catalogue (id: name):
${catalogList(catalog)}`,
                        prompt: `Note parts:\n- ${unmatched.join('\n- ')}`,
                        temperature: 0.1,
                        providerOptions: generationProviderOptions,
                    });
                    return output.items;
                });
                for (const a of ai.slice(0, G.MAX_ITEMS_PER_NOTE)) {
                    const level = G.isStockLevel(a.level) ? a.level : null;
                    const known = catalog.items.get(a.catalog_id);
                    if (known) {
                        found.push(fromCatalog(known, level, cleanText(a.source, G.MAX_NOTE_LENGTH)));
                        continue;
                    }
                    const en = cleanText(a.name_en, MAX_NAME);
                    if (!en) continue;
                    found.push({
                        itemId: customId(en),
                        en,
                        hi: cleanText(a.name_hi, MAX_NAME),
                        or: cleanText(a.name_or, MAX_NAME),
                        category: isCategory(a.category) ? a.category : 'other',
                        intervalDays: G.clampInterval(a.interval_days),
                        level,
                        isNew: true,
                        source: cleanText(a.source, G.MAX_NOTE_LENGTH),
                    });
                }
            } catch (err) {
                console.error('[grocery] note parsing failed:', err);
                if (found.length === 0) return { ok: false, error: 'ai-unavailable' };
            }
        }
    }

    const unique = new Map<string, NoteItem>();
    found.forEach(item => { if (!unique.has(item.itemId)) unique.set(item.itemId, item); });
    return { ok: true, data: [...unique.values()].slice(0, G.MAX_ITEMS_PER_NOTE) };
}

/** Save the items the cook confirmed from a note: add them and record any level given. */
export async function addNoteItems(user: User, items: unknown, now: Date = new Date()): Promise<GroceryResult> {
    if (!validUser(user) || !Array.isArray(items) || items.length === 0 || items.length > G.MAX_ITEMS_PER_NOTE) {
        return { ok: false, error: 'invalid' };
    }
    const fs = adminFirestore();
    if (!(await canCheckStock(fs, user))) return { ok: false, error: 'forbidden' };
    const [settings, catalog] = await Promise.all([readSettings(fs, user.householdId), loadCatalog(fs)]);
    const today = localTime(now).date;
    const nowMs = now.getTime();

    // Validate everything before writing anything.
    const clean: { rec: PantryRecord; level: G.StockLevel | null }[] = [];
    for (const raw of items) {
        if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid' };
        const r = raw as Record<string, unknown>;
        const level = r.level === null || r.level === undefined ? null : G.isStockLevel(r.level) ? r.level : undefined;
        if (level === undefined || !isSafeDocId(r.itemId)) return { ok: false, error: 'invalid' };
        const known = catalog.items.get(r.itemId);
        if (known) {
            clean.push({ rec: recordFromCatalog(known, today), level });
            continue;
        }
        const en = cleanText(r.en, MAX_NAME);
        if (!r.itemId.startsWith('custom-') || r.itemId !== customId(en) || !isCategory(r.category)) return { ok: false, error: 'invalid' };
        const rec = recordFromCatalog({
            id: r.itemId,
            en,
            hi: cleanText(r.hi, MAX_NAME),
            or: cleanText(r.or, MAX_NAME),
            category: r.category,
            intervalDays: G.clampInterval(Number(r.intervalDays) || 7),
            aliases: [],
            tracking: 'level',
        }, today);
        clean.push({ rec, level });
    }

    const refs = clean.map(c => fs.doc(`${pantryPath(user.householdId)}/${c.rec.id}`));
    const emptyNames: string[] = [];
    const levelChanges: { itemId: string; name: string; from: string; to: string }[] = [];
    try {
        await fs.runTransaction(async tx => {
            levelChanges.length = 0;
            const snaps = await tx.getAll(...refs);
            snaps.forEach((snap, i) => {
                const { level } = clean[i];
                let rec = snap.exists ? readPantry(clean[i].rec.id, snap.data()!, today) : clean[i].rec;
                let change: G.IntervalChange | null = null;
                if (level) {
                    levelChanges.push({ itemId: rec.id, name: rec.en, from: rec.state.level, to: level });
                    const applied = G.applyReport(rec.state, level, today, settings.learning);
                    change = applied.change;
                    rec = {
                        ...rec,
                        state: applied.state,
                        levelAtMs: nowMs,
                        reportedByName: actorName(user) || null,
                        reportedByRole: user.role,
                        lastChange: change ? { ...change, date: today } : rec.lastChange,
                        urgent: level === 'full' || level === 'half' ? null : rec.urgent,
                    };
                    if (level === 'empty') emptyNames.push(rec.en);
                }
                tx.set(refs[i], { ...toDoc({ ...rec, active: true, virtual: false }, nowMs), ...(snap.exists ? {} : { createdAtMs: nowMs, addedBy: user.uid }) }, { merge: true });
                tx.set(refs[i].collection('events').doc(), { type: snap.exists ? 'report' : 'add', level, by: user.uid, at: nowMs, date: today, change, hid: user.householdId });
            });
        });
    } catch (err) {
        console.error('[grocery] addNoteItems failed:', err);
        return { ok: false, error: 'failed' };
    }
    await notifyOutOfStock(fs, user, emptyNames, nowMs);
    queueLevelChanges(user.householdId, levelChanges);
    return { ok: true };
}

/* ─── Owner: settings and intervals ──────────────────────────────────── */

/**
 * The owner's grocery settings. `includeCatalog` adds the shared default
 * catalogue, which only global admins may see (Global admin → Settings uses
 * getCatalogRows instead; the house Admin page never asks for it).
 */
export async function getGroceryAdminView(user: User, includeCatalog: boolean, now: Date = new Date()): Promise<GroceryAdminView | null> {
    if (!validUser(user) || user.role !== 'user') return null;
    const fs = adminFirestore();
    const today = localTime(now).date;
    const [settings, pantrySnap, catalog] = await Promise.all([
        readSettings(fs, user.householdId),
        fs.collection(pantryPath(user.householdId)).get(),
        includeCatalog ? getCatalogRows() : Promise.resolve(null),
    ]);
    const items = pantrySnap.docs
        .map(d => readPantry(d.id, d.data(), today))
        .map(rec => ({ ...toRow(rec), lastChange: rec.lastChange }))
        .sort(byCategoryThenName);
    const view: GroceryAdminView = { today, settings, items };
    if (catalog) view.catalog = catalog;
    return view;
}

/** The default grocery catalogue with app-admin edits applied. Callers authorize first. */
export async function getCatalogRows(): Promise<CatalogRow[]> {
    const catalog = await loadCatalog(adminFirestore(), true);
    const all = new Map<string, CatalogRow>();
    for (const item of DEFAULT_CATALOG) all.set(item.id, { ...item, overridden: false, hidden: false });
    for (const [id, o] of catalog.overrides) {
        const item = catalog.items.get(id) ?? all.get(id);
        if (item) all.set(id, { ...item, overridden: true, hidden: o.hidden });
    }
    return [...all.values()].sort((a, b) => categoryOrder(a.category) - categoryOrder(b.category) || a.en.localeCompare(b.en));
}

export async function updateGrocerySettings(user: User, input: unknown): Promise<GroceryResult> {
    if (!validUser(user) || user.role !== 'user' || !input || typeof input !== 'object') return { ok: false, error: 'invalid' };
    await adminFirestore().doc(settingsPath(user.householdId)).set({ ...G.cleanSettings(input), updatedAtMs: Date.now() });
    return { ok: true };
}

/** Owner sets an item's interval (pinned), or hands it back to learning (days = null). */
export async function setItemInterval(user: User, itemId: unknown, days: unknown, now: Date = new Date()): Promise<GroceryResult> {
    if (!validUser(user) || user.role !== 'user' || !isSafeDocId(itemId)) return { ok: false, error: 'invalid' };
    if (days !== null && (typeof days !== 'number' || !Number.isFinite(days))) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    const today = localTime(now).date;
    const ref = fs.doc(`${pantryPath(user.householdId)}/${itemId}`);
    try {
        await fs.runTransaction(async tx => {
            const snap = await tx.get(ref);
            if (!snap.exists) throw new GroceryNotFound();
            const rec = readPantry(itemId, snap.data()!, today);
            const state = days === null
                ? { ...rec.state, intervalSource: (rec.lastChange ? 'learned' : 'default') as G.IntervalSource }
                : G.applyPinnedInterval(rec.state, days, today);
            tx.set(ref, toDoc({ ...rec, state }, now.getTime()), { merge: true });
            tx.set(ref.collection('events').doc(), { type: days === null ? 'unpin' : 'pin', intervalDays: state.intervalDays, by: user.uid, at: now.getTime(), date: today });
        });
        return { ok: true };
    } catch (err) {
        if (err instanceof GroceryNotFound) return { ok: false, error: 'not-found' };
        console.error('[grocery] setItemInterval failed:', err);
        return { ok: false, error: 'failed' };
    }
}

/* ─── App admin: the default catalogue ───────────────────────────────── */

/** Save (or add) a catalogue item. The caller must already be verified as an app admin. */
export async function saveCatalogItem(input: unknown): Promise<GroceryResult> {
    if (!input || typeof input !== 'object') return { ok: false, error: 'invalid' };
    const r = input as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(id) || !isCategory(r.category)) return { ok: false, error: 'invalid' };
    const item = readCatalogItem(id, { ...r, aliases: Array.isArray(r.aliases) ? r.aliases : [] });
    if (!item) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    await fs.doc(`${CATALOG_COLLECTION}/${id}`).set({ ...item, hidden: false, updatedAtMs: Date.now() });
    catalogCache = null;
    return { ok: true };
}

/** Hide a catalogue item from every household, show it again, or reset a built-in item to its default. */
export async function changeCatalogItem(id: unknown, action: unknown): Promise<GroceryResult> {
    if (!isSafeDocId(id) || (action !== 'hide' && action !== 'show' && action !== 'reset')) return { ok: false, error: 'invalid' };
    const fs = adminFirestore();
    const ref = fs.doc(`${CATALOG_COLLECTION}/${id}`);
    if (action === 'reset') await ref.delete();
    else {
        const builtIn = DEFAULT_CATALOG.find(i => i.id === id);
        const snap = await ref.get();
        if (!snap.exists && !builtIn) return { ok: false, error: 'not-found' };
        await ref.set({ ...(snap.exists ? {} : builtIn), hidden: action === 'hide', updatedAtMs: Date.now() }, { merge: true });
    }
    catalogCache = null;
    return { ok: true };
}
