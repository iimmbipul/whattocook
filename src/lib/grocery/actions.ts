'use server';

/**
 * Grocery server actions. Each one is a public endpoint: the acting user and
 * household always come from the verified session, and every argument is
 * validated in src/lib/server/grocery.ts. Reads go through GET /api/grocery
 * and /api/grocery/admin so they load alongside the page's own data.
 */

import { getSessionUser } from '../server/currentUser';
import { authorizeAppAdmin } from '../server/guards';
import { recordAdminAction } from '../server/audit';
import {
    addItem,
    addNoteItems,
    changeCatalogItem,
    getCatalogRows,
    markItem,
    parseGroceryNote,
    reportShort,
    reportStock,
    restockItems,
    saveCatalogItem,
    setItemInterval,
    setItemTracking,
    updateGrocerySettings,
} from '../server/grocery';
import type { CatalogRow, GroceryResult, MarkedItem, NoteItem } from './types';

const noSession = { ok: false, error: 'auth' } as const;

/** Global admin: the default grocery catalogue every household starts from (null if not allowed). */
export async function getGroceryCatalog(): Promise<CatalogRow[] | null> {
    if (!(await authorizeAppAdmin('getGroceryCatalog'))) return null;
    return getCatalogRows();
}

/**
 * Sent with a report so it is safe: `opId` is one id per tap (a retry is saved
 * once), `levelAtMs` is the item's level time as the screen showed it (a
 * stale answer is refused with 'changed' instead of overwriting a newer one).
 */
export interface ReportOptions {
    opId?: string;
    levelAtMs?: number | null;
}

/** Anyone in the household: mark an item Out of stock ('empty') or Full ('full'). */
export async function markGroceryItem(itemId: string, level: string, options?: ReportOptions): Promise<GroceryResult<MarkedItem>> {
    const user = await getSessionUser();
    return user ? markItem(user, itemId, level, new Date(), options) : noSession;
}

/** Anyone in the household: add an item that isn't listed yet, with its status. */
export async function addGroceryItem(name: string, level: string): Promise<GroceryResult<MarkedItem>> {
    const user = await getSessionUser();
    return user ? addItem(user, name, level) : noSession;
}

/** Cook: how much of an item is left (full, half, quarter, empty). */
export async function reportGroceryLevel(itemId: string, level: string, options?: ReportOptions): Promise<GroceryResult<{ levelAtMs: number | null }>> {
    const user = await getSessionUser();
    return user ? reportStock(user, itemId, level, new Date(), options) : noSession;
}

/** Cook, or an owner with no cook: an item is out or not enough for a meal, maybe needed urgently. */
export async function reportGroceryShort(input: {
    itemId: string;
    level: 'empty' | 'quarter';
    date: string;
    slot: 'breakfast' | 'lunch' | 'dinner';
    urgent: boolean;
    opId?: string;
}): Promise<GroceryResult<MarkedItem>> {
    const user = await getSessionUser();
    return user ? reportShort(user, input) : noSession;
}

/** Members: Bought. Cook: Groceries arrived. */
export async function markGroceriesRestocked(itemIds: string[], options?: { opId?: string }): Promise<GroceryResult> {
    const user = await getSessionUser();
    return user ? restockItems(user, itemIds, new Date(), options) : noSession;
}

/** Cook or owner: stop asking about an item (or start again). */
export async function setGroceryTracking(itemId: string, active: boolean): Promise<GroceryResult> {
    const user = await getSessionUser();
    return user ? setItemTracking(user, itemId, active) : noSession;
}

/** Cook: understand a typed note; nothing is saved until confirmed. */
export async function understandGroceryNote(text: string): Promise<GroceryResult<NoteItem[]>> {
    const user = await getSessionUser();
    return user ? parseGroceryNote(user, text) : noSession;
}

/** Cook: save the items confirmed from a note. */
export async function saveGroceryNoteItems(items: NoteItem[]): Promise<GroceryResult> {
    const user = await getSessionUser();
    return user ? addNoteItems(user, items) : noSession;
}

/** Owner: look-ahead days, daily limit, learning on or off. */
export async function saveGrocerySettings(settings: {
    lookAheadDays: number;
    dailyCheckCap: number;
    learning: boolean;
    mealTimes: { breakfast: string; lunch: string; dinner: string };
}): Promise<GroceryResult> {
    const user = await getSessionUser();
    return user ? updateGrocerySettings(user, settings) : noSession;
}

/** Owner: pin an item's check interval in days, or pass null to let it learn again. */
export async function setGroceryInterval(itemId: string, days: number | null): Promise<GroceryResult> {
    const user = await getSessionUser();
    return user ? setItemInterval(user, itemId, days) : noSession;
}

/** App admin: add or edit a default catalogue item. */
export async function saveGroceryCatalogItem(item: {
    id: string;
    en: string;
    hi: string;
    or: string;
    category: string;
    intervalDays: number;
    aliases: string[];
}): Promise<GroceryResult> {
    const admin = await authorizeAppAdmin('saveGroceryCatalogItem');
    if (!admin) return { ok: false, error: 'forbidden' };
    const result = await saveCatalogItem(item);
    if (result.ok) await recordAdminAction(admin, 'catalog.save', { type: 'catalog', id: typeof item?.id === 'string' && item.id ? item.id.slice(0, 80) : null, label: typeof item?.en === 'string' ? item.en.slice(0, 80) : null });
    return result;
}

/** App admin: hide, show or reset a catalogue item. */
export async function changeGroceryCatalogItem(id: string, action: 'hide' | 'show' | 'reset'): Promise<GroceryResult> {
    const admin = await authorizeAppAdmin('changeGroceryCatalogItem');
    if (!admin) return { ok: false, error: 'forbidden' };
    const result = await changeCatalogItem(id, action);
    if (result.ok) await recordAdminAction(admin, 'catalog.change', { type: 'catalog', id: typeof id === 'string' ? id.slice(0, 80) : null }, { note: String(action).slice(0, 10) });
    return result;
}
