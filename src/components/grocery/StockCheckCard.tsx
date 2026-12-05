'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardCheck } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Field';
import { groceryDayLabel, itemName } from '@/lib/grocery/client';
import type { GroceryRow, GroceryView } from '@/lib/grocery/types';
import LevelPicker from './LevelPicker';
import { useLevelReports } from './useLevelReports';

/** Remembers, for the day, that the stock check was started (`uid|date`). */
const STARTED_KEY = 'wtc_stock_check_started';

function startedToday(uid: string, today: string): boolean {
    try { return localStorage.getItem(STARTED_KEY) === `${uid}|${today}`; } catch { return false; }
}

/**
 * The daily stock check: a short list (menu needs + items due), one tap per
 * item. The list is fixed when the card opens, so rows don't jump while it is
 * worked through; other screens refresh after each tap.
 *
 * With `startWithButton` (an owner with no cook) it first shows one line
 * with a Start button, so Today opens on the meals; once started it stays
 * open for the rest of the day.
 */
export default function StockCheckCard({ uid, view, startWithButton = false }: { uid: string; view: GroceryView; startWithButton?: boolean }) {
    const { t, locale } = useLocale();
    const [rows] = useState<GroceryRow[]>(() => view.checks);
    const { done, saving, notice, pick } = useLevelReports(uid);
    const [open, setOpen] = useState(() => !startWithButton || startedToday(uid, view.today));
    const heading = useRef<HTMLHeadingElement>(null);
    const justStarted = useRef(false);
    useEffect(() => {
        // The Start button is gone: keep keyboard and screen reader users in the card.
        if (open && justStarted.current) heading.current?.focus();
    }, [open]);

    if (rows.length === 0) return null;

    if (!open) {
        const start = () => {
            try { localStorage.setItem(STARTED_KEY, `${uid}|${view.today}`); } catch { /* storage unavailable */ }
            justStarted.current = true;
            setOpen(true);
        };
        return (
            <Card className="mb-5 flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-strong" aria-hidden="true">
                    <ClipboardCheck size={18} />
                </span>
                <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-ink">{t('grocery.check.title')}</h2>
                    <p className="text-sm text-ink-muted">{t('grocery.check.prompt', { count: rows.length })}</p>
                </div>
                <Button variant="soft" onClick={start} className="shrink-0">{t('grocery.check.start')}</Button>
            </Card>
        );
    }

    const doneCount = rows.filter(r => done[r.itemId]).length;
    const allDone = doneCount === rows.length;

    return (
        <Card className="mb-5 p-4 sm:p-5">
            <div className="mb-3 flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-strong" aria-hidden="true">
                    {allDone ? <CheckCircle2 size={18} /> : <ClipboardCheck size={18} />}
                </span>
                <div className="min-w-0">
                    <h2 ref={heading} tabIndex={-1} className="text-base font-semibold text-ink outline-none">{t('grocery.check.title')}</h2>
                    <p className="text-sm text-ink-muted" aria-live="polite">
                        {allDone ? t('grocery.check.allDone') : t('grocery.check.progress', { done: doneCount, total: rows.length })}
                    </p>
                </div>
            </div>

            <ul className="space-y-4">
                {rows.map(row => {
                    const picked = done[row.itemId];
                    const name = itemName(row, locale);
                    return (
                        <li key={row.itemId} className="space-y-2">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                                <p className="text-[15px] font-semibold text-ink">
                                    {name}
                                    {locale !== 'en' && <span className="ml-1.5 text-sm font-normal text-ink-muted">{row.en}</span>}
                                </p>
                                {picked && <span className="text-xs font-semibold text-success">✓ {t(`grocery.level.${picked}`)}</span>}
                            </div>
                            {row.neededOn && (
                                <p className="text-xs text-ink-muted">
                                    {t('grocery.neededFor', { day: groceryDayLabel(row.neededOn, view.today, t, locale), dishes: row.dishes.join(', ') })}
                                </p>
                            )}
                            <LevelPicker value={picked ?? null} onChange={level => pick(row, level)} label={name} disabled={saving === row.itemId} />
                        </li>
                    );
                })}
            </ul>

            {notice && <Alert tone={notice.tone === 'error' ? 'error' : 'info'} className="mt-3">{notice.text}</Alert>}
        </Card>
    );
}
