import 'server-only';

import { createHash } from 'node:crypto';
import type { MealItem } from '@/types/meal';
import { isMonthlyDayId, mergeDays } from '../mealDays';
import { isPlannedMeal } from '../mealSlots';
import { cleanNames, deriveBaseDiet, type DishFacts, type FoodRules } from '../swaps/rules';
import type { SwapSlot } from '../swaps/prompts';
import { USERS_COLLECTION } from './currentUser';
import { adminFirestore } from './firebaseAdmin';
import { isFullDateId } from './guards';
import { findMeals } from './mealLookup';

const SLOTS: readonly SwapSlot[] = ['breakfast', 'lunch', 'dinner'];
const TEMPLATES_COLLECTION = 'menu_templates';
const CACHE_COLLECTION = 'swap_cache';
const CACHE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

type Day = { id: string } & Partial<Record<SwapSlot, unknown>>;

function plannedItems(days: Iterable<Day>): MealItem[] {
    const items: MealItem[] = [];
    for (const day of days) {
        for (const slot of SLOTS) {
            if (isPlannedMeal(day[slot])) items.push(day[slot] as MealItem);
        }
    }
    return items;
}

const facts = (item: MealItem): DishFacts => ({ name: item.item_name, ingredients: item.ingredients });

/**
 * The household's food rules until owners can set them: from the plan
 * (Vegan) or from its own days. A household with no days of its own eats the
 * master menu, so that is read instead.
 */
async function rulesFrom(hid: string, ownDays: Day[], templateDays: () => Promise<Day[]>): Promise<FoodRules> {
    const fs = adminFirestore();
    const owner = await fs.doc(`${USERS_COLLECTION}/${hid}`).get();
    const dietCategory = owner.exists ? owner.data()?.dietCategory : null;
    const days = ownDays.length > 0 ? ownDays : await templateDays();
    return { diet: deriveBaseDiet(dietCategory, plannedItems(days).map(facts)) };
}

async function readDays(path: string): Promise<Day[]> {
    const snap = await adminFirestore().collection(path).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }) as Day);
}

export async function loadFoodRules(hid: string): Promise<FoodRules> {
    const own = await readDays(`households/${hid}/meals`);
    return rulesFrom(hid, own, () => readDays(TEMPLATES_COLLECTION));
}

export interface SwapContext {
    rules: FoodRules;
    /** The household's dish names per slot, over its days and the master menu. */
    menu: Record<SwapSlot, string[]>;
    /** Dishes planned for this date and the six days after it. */
    week: string[];
    /** The dish being replaced, when the date resolves to one. */
    current: MealItem | null;
}

function addDays(date: string, n: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export async function loadSwapContext(hid: string, mealId: string, slot: SwapSlot): Promise<SwapContext> {
    const dates = isFullDateId(mealId) ? Array.from({ length: 7 }, (_, i) => addDays(mealId, i)) : [];
    const [own, templates, week] = await Promise.all([
        readDays(`households/${hid}/meals`),
        readDays(TEMPLATES_COLLECTION),
        dates.length > 0 ? findMeals(adminFirestore(), hid, dates) : Promise.resolve(new Map()),
    ]);
    const rules = await rulesFrom(hid, own, async () => templates);

    // Same order the dialog used to read it in: by day, household days over the master menu.
    const merged = [...mergeDays(templates, own).values()].sort((a, b) => a.id.localeCompare(b.id));
    const monthly = merged.filter(d => isMonthlyDayId(d.id) || isFullDateId(d.id));
    const menu = Object.fromEntries(
        SLOTS.map(s => [s, cleanNames(monthly.filter(d => isPlannedMeal(d[s])).map(d => (d[s] as MealItem).item_name), 40)]),
    ) as Record<SwapSlot, string[]>;

    const weekDays = [...week.values()].filter(Boolean) as unknown as Day[];
    const current = dates.length > 0 ? (week.get(mealId)?.[slot] as MealItem | undefined) : undefined;
    return {
        rules,
        menu,
        week: plannedItems(weekDays).map(i => i.item_name),
        current: current && isPlannedMeal(current) ? current : null,
    };
}

// ---------------------------------------------------------------------------
// Cache of checked AI answers, server-only (Firestore rules keep it closed).
// ---------------------------------------------------------------------------

export function swapCacheId(parts: readonly unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
}

export async function readSwapCache(id: string): Promise<unknown[] | null> {
    try {
        const snap = await adminFirestore().doc(`${CACHE_COLLECTION}/${id}`).get();
        if (!snap.exists) return null;
        const data = snap.data() ?? {};
        const expires = typeof data.expires_at?.toMillis === 'function' ? data.expires_at.toMillis() : 0;
        if (expires <= Date.now() || !Array.isArray(data.suggestions)) return null;
        return data.suggestions;
    } catch (error) {
        console.warn('[swaps] cache read failed:', error);
        return null;
    }
}

export async function writeSwapCache(id: string, meta: Record<string, unknown>, suggestions: readonly unknown[]): Promise<void> {
    try {
        const now = Date.now();
        await adminFirestore().doc(`${CACHE_COLLECTION}/${id}`).set({
            ...meta,
            suggestions,
            created_at: new Date(now),
            expires_at: new Date(now + CACHE_DAYS * DAY_MS),
        });
    } catch (error) {
        console.warn('[swaps] cache write failed:', error);
    }
}
