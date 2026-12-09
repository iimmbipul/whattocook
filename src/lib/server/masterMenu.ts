import 'server-only';

import { masterIndex, type MasterIndex } from '../consumption/logic';
import { masterValuesIndex, type MasterValues } from '../analysis/nutrition';
import { adminFirestore } from './firebaseAdmin';

/*
 * The master menu's dish values (menu_templates), read at most every ten
 * minutes per server instance. Plan snapshots use them to fill dishes with
 * no protein, carbs, fat or fiber (decision 3); the food analysis fills any
 * value a saved dish lacks, including the reviewed micronutrient estimates
 * (decision 5), and keys saved results by their fingerprint; meal cards show
 * them for dishes that have none of their own.
 */

const TEMPLATES_COLLECTION = 'menu_templates';
const MASTER_TTL_MS = 10 * 60 * 1000;

type Fs = ReturnType<typeof adminFirestore>;

export interface MasterMenu {
    /** Protein, carbs, fat and fiber by dish name, as plan snapshots copy them. */
    macros: MasterIndex;
    /** Every value and the ingredients by dish name, with a fingerprint. */
    values: MasterValues;
}

let cache: { at: number; menu: Promise<MasterMenu> } | null = null;

export function masterMenu(fs: Fs = adminFirestore()): Promise<MasterMenu> {
    if (cache && Date.now() - cache.at < MASTER_TTL_MS) return cache.menu;
    const menu = fs
        .collection(TEMPLATES_COLLECTION)
        .get()
        .then(snap => {
            const days = snap.docs.sort((a, b) => a.id.localeCompare(b.id)).map(d => d.data());
            return { macros: masterIndex(days), values: masterValuesIndex(days) };
        });
    const entry = { at: Date.now(), menu };
    cache = entry;
    menu.catch(() => {
        if (cache === entry) cache = null;
    });
    return menu;
}

/** Master-menu protein, carbs, fat and fiber by dish name (plan snapshots). */
export const masterNutrition = (fs: Fs = adminFirestore()): Promise<MasterIndex> => masterMenu(fs).then(m => m.macros);
