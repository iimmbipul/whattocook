'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { PackageX } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { useLocale } from '@/context/LocaleContext';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Alert } from '@/components/ui/Field';
import { Segmented } from '@/components/ui/Segmented';
import { reportGroceryShort } from '@/lib/grocery/actions';
import { itemName, newOpId, refreshGroceryView } from '@/lib/grocery/client';
import type { MealSlot, StockLevel } from '@/lib/grocery/logic';
import type { MealItems, MealNeedRow } from '@/lib/grocery/types';
import LevelPicker from './LevelPicker';
import { useGroceryView } from './useGroceryView';
import { useLevelReports } from './useLevelReports';

/**
 * Groceries on one of today's meal cards, for whoever reports stock (the
 * cook, or an owner with no cook):
 * - "Before dinner": meal items an earlier meal may have used up, and new
 *   needs from a menu change, one tap each. It never hides the menu.
 * - "Something missing?": say an item of this dish is out or not enough, and
 *   maybe needed urgently, so the household knows which meal is at risk.
 */
export default function MealGroceryStrip({ date, slot }: { date: string; slot: MealSlot }) {
    const { user } = useAuth();
    const { t, locale } = useLocale();
    const view = useGroceryView(user?.uid);
    const reports = useLevelReports(user?.uid ?? '');
    const [missingOpen, setMissingOpen] = useState(false);
    const headingId = useId();
    // Answered rows stay (with a tick) until the card is left, so they don't vanish mid-tap.
    const [answered, setAnswered] = useState<Record<string, MealNeedRow>>({});

    if (!user || !view || !view.canCheck || date !== view.today) return null;
    const meal = view.meals.find(m => m.date === date && m.slot === slot);
    const current = view.beforeMeal.filter(r => r.meal.date === date && r.meal.slot === slot);
    const currentIds = new Set(current.map(r => r.itemId));
    const kept = Object.values(answered).filter(r => !currentIds.has(r.itemId) && reports.done[r.itemId]);
    // The server's order for one meal: meal items first, then by id.
    const rows = [...current, ...kept].sort((a, b) =>
        Number(a.tracking !== 'meals') - Number(b.tracking !== 'meals') || a.itemId.localeCompare(b.itemId));
    const pick = (row: MealNeedRow, level: StockLevel) => {
        setAnswered(a => ({ ...a, [row.itemId]: row }));
        void reports.pick(row, level);
    };

    if (rows.length === 0 && !meal) return null;

    return (
        <div className="mt-3 space-y-3">
            {rows.length > 0 && (
                <section aria-labelledby={headingId} className="rounded-xl border border-line bg-surface-muted p-3">
                    <h3 id={headingId} className="text-sm font-semibold text-ink">{t(`grocery.beforeMeal.${slot}`)}</h3>
                    <p className="text-xs text-ink-muted">{t('grocery.beforeMeal.help')}</p>
                    <ul className="mt-3 space-y-3">
                        {rows.map(row => {
                            const name = itemName(row, locale);
                            const picked = reports.done[row.itemId];
                            return (
                                <li key={row.itemId} className="space-y-1.5">
                                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                                        <p className="text-[15px] font-semibold text-ink">
                                            {name}
                                            {locale !== 'en' && <span className="ml-1.5 text-sm font-normal text-ink-muted">{row.en}</span>}
                                        </p>
                                        {picked && <span className="text-xs font-semibold text-success">✓ {t(`grocery.level.${picked}`)}</span>}
                                    </div>
                                    <LevelPicker value={picked ?? null} onChange={level => pick(row, level)} label={name} disabled={reports.saving === row.itemId} />
                                </li>
                            );
                        })}
                    </ul>
                    {reports.notice && <Alert tone={reports.notice.tone} className="mt-3">{reports.notice.text}</Alert>}
                </section>
            )}

            {meal && (
                <>
                    <Button
                        size="sm"
                        variant="ghost"
                        leadingIcon={<PackageX size={16} aria-hidden="true" />}
                        onClick={() => setMissingOpen(true)}
                        aria-haspopup="dialog"
                    >
                        {t('grocery.missing.button')}
                    </Button>
                    {missingOpen && <MissingDialog uid={user.uid} meal={meal} onClose={() => setMissingOpen(false)} />}
                </>
            )}
        </div>
    );
}

function MissingDialog({ uid, meal, onClose }: { uid: string; meal: MealItems; onClose: () => void }) {
    const { t, locale } = useLocale();
    const [itemId, setItemId] = useState<string | null>(null);
    const [level, setLevel] = useState<'empty' | 'quarter'>('empty');
    const [urgent, setUrgent] = useState(true);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
    // One id per report: a retried request is saved once.
    const opId = useRef(newOpId());
    const groupId = useId();
    const chosen = meal.items.find(i => i.itemId === itemId) ?? null;

    const save = async () => {
        if (!chosen) {
            setMessage({ tone: 'error', text: t('grocery.missing.pick') });
            return;
        }
        const name = itemName(chosen, locale);
        setSaving(true);
        setMessage(null);
        const result = await reportGroceryShort({ itemId: chosen.itemId, level, date: meal.date, slot: meal.slot, urgent, opId: opId.current }).catch(() => null);
        setSaving(false);
        if (result?.ok) {
            opId.current = newOpId();
            setItemId(null);
            setMessage({ tone: 'success', text: t('grocery.missing.saved', { name }) });
            void refreshGroceryView(uid);
        } else {
            setMessage({ tone: 'error', text: t('grocery.missing.failed', { name }) });
        }
    };

    return (
        <Dialog
            open
            onClose={onClose}
            title={t('grocery.missing.title', { dish: meal.dish })}
            closeLabel={t('common.close')}
            footer={(
                <div className="flex justify-end gap-2">
                    <Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>
                    <Button onClick={save} loading={saving} disabled={meal.items.length === 0}>{t('grocery.missing.save')}</Button>
                </div>
            )}
        >
            {meal.items.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('grocery.missing.noItems')}</p>
            ) : (
                <div className="space-y-5">
                    <fieldset>
                        <legend id={groupId} className="mb-2 text-sm font-semibold text-ink">{t('grocery.missing.which')}</legend>
                        <div className="flex flex-wrap gap-2">
                            {meal.items.map(item => {
                                const active = item.itemId === itemId;
                                return (
                                    <label
                                        key={item.itemId}
                                        className={cn(
                                            'inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2',
                                            active ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line bg-surface text-ink hover:border-line-strong',
                                        )}
                                    >
                                        <input
                                            type="radio"
                                            name={groupId}
                                            value={item.itemId}
                                            checked={active}
                                            onChange={() => setItemId(item.itemId)}
                                            className="sr-only"
                                        />
                                        {itemName(item, locale)}
                                    </label>
                                );
                            })}
                        </div>
                    </fieldset>

                    <div>
                        <p className="mb-2 text-sm font-semibold text-ink">{t('grocery.missing.how')}</p>
                        <Segmented
                            label={t('grocery.missing.how')}
                            value={level}
                            onChange={setLevel}
                            options={[
                                { value: 'empty', label: t('grocery.missing.none') },
                                { value: 'quarter', label: t('grocery.missing.notEnough') },
                            ]}
                        />
                    </div>

                    <label className="flex cursor-pointer items-start gap-3">
                        <input
                            type="checkbox"
                            checked={urgent}
                            onChange={e => setUrgent(e.target.checked)}
                            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-accent)]"
                        />
                        <span>
                            <span className="block text-sm font-semibold text-ink">{t('grocery.missing.urgent')}</span>
                            <span className="block text-xs text-ink-muted">{t('grocery.missing.urgentHelp')}</span>
                        </span>
                    </label>
                </div>
            )}

            <p className="mt-5 text-xs text-ink-muted">
                {t('grocery.missing.other')}{' '}
                <Link href="/pantry" className="font-semibold text-accent-strong underline-offset-2 hover:underline">{t('grocery.missing.otherLink')}</Link>
            </p>

            {message && <Alert tone={message.tone} className="mt-3">{message.text}</Alert>}
        </Dialog>
    );
}
