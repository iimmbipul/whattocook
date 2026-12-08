'use client';

import { localTime } from '../ratings/logic';
import type { FoodLogWeek } from './types';

/** The "What I ate" list, or null when it couldn't be loaded. */
export async function loadFoodLog(): Promise<FoodLogWeek | null> {
    try {
        const res = await fetch('/api/food-log', { credentials: 'same-origin', cache: 'no-store' });
        return res.ok ? ((await res.json()) as FoodLogWeek) : null;
    } catch {
        return null;
    }
}

const SNAPSHOT_MARK_KEY = 'wtc_plan_snapshots';

/**
 * Once a day per device and household (India-time day): ask the server to
 * save the past days that have no plan snapshot yet. Fire and forget; a
 * failed request is tried again on the next app open.
 */
export function savePlanSnapshotsDaily(householdId: string): void {
    let mark: string;
    try {
        mark = `${householdId}|${localTime(new Date()).date}`;
        if (localStorage.getItem(SNAPSHOT_MARK_KEY) === mark) return;
    } catch {
        return; // Storage blocked: skip rather than send on every visit.
    }
    fetch('/api/food-log/snapshots', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
        .then(res => {
            if (res.ok) localStorage.setItem(SNAPSHOT_MARK_KEY, mark);
        })
        .catch(() => {});
}
