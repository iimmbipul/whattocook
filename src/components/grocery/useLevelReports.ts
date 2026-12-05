'use client';

import { useRef, useState } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { reportGroceryLevel } from '@/lib/grocery/actions';
import { findRow, itemName, newOpId, refreshGroceryView } from '@/lib/grocery/client';
import { isStockLevel, type StockLevel } from '@/lib/grocery/logic';
import type { GroceryRow } from '@/lib/grocery/types';

/**
 * One-tap level answers for the stock check and the before-meal rows. Each tap
 * carries its own operation id and the level time the screen showed, so a
 * retry is saved once and a stale answer can't overwrite someone's newer one.
 * When that happens, the newer answer is shown instead (and a second tap
 * still saves, as a deliberate correction).
 */
export function useLevelReports(uid: string) {
    const { t, locale } = useLocale();
    const [done, setDone] = useState<Record<string, StockLevel>>({});
    const [saving, setSaving] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
    // Level times saved or seen since the screen loaded (after our own answer,
    // or a refusal), so the next tap is compared with them, not the old row.
    const seen = useRef<Record<string, number | null>>({});

    const pick = async (row: GroceryRow, level: StockLevel) => {
        const name = itemName(row, locale);
        const previous = done[row.itemId];
        const undo = () => setDone(d => {
            const next = { ...d };
            if (previous) next[row.itemId] = previous;
            else delete next[row.itemId];
            return next;
        });
        setDone(d => ({ ...d, [row.itemId]: level }));
        setSaving(row.itemId);
        setNotice(null);
        const levelAtMs = row.itemId in seen.current ? seen.current[row.itemId] : row.levelAtMs;
        const result = await reportGroceryLevel(row.itemId, level, { opId: newOpId(), levelAtMs }).catch(() => null);
        if (result?.ok) {
            seen.current[row.itemId] = result.data.levelAtMs;
            void refreshGroceryView(uid);
        } else if (result?.error === 'changed') {
            undo();
            const fresh = await refreshGroceryView(uid);
            const latest = fresh ? findRow(fresh, row.itemId) : undefined;
            if (latest) seen.current[row.itemId] = latest.levelAtMs;
            if (fresh && latest && latest.lastCheckedDate === fresh.today && isStockLevel(latest.level)) {
                const theirs = latest.level;
                setDone(d => ({ ...d, [row.itemId]: theirs }));
                setNotice({
                    tone: 'info',
                    text: t('grocery.changedBy', { who: latest.reportedByName || t('grocery.someone'), name, level: t(`grocery.level.${theirs}`) }),
                });
            } else {
                setNotice({ tone: 'error', text: t('grocery.changed', { name }) });
            }
        } else {
            undo();
            setNotice({ tone: 'error', text: t('grocery.check.failed', { name }) });
        }
        setSaving(null);
    };

    return { done, saving, notice, pick };
}
