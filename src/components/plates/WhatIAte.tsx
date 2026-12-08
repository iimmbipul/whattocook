'use client';

import { useEffect, useState } from 'react';
import { Ban, Check, ChevronRight, CircleHelp, ClipboardList, Contrast, Info, RotateCcw, Shuffle, type LucideIcon } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Card, EmptyState } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Skeleton, Spinner } from '@/components/ui/Spinner';
import { cn } from '@/lib/cn';
import { correctMeal } from '@/lib/consumption/actions';
import { loadFoodLog } from '@/lib/consumption/client';
import { answersFor, chipState, type ChipState, type CorrectionAnswer } from '@/lib/consumption/logic';
import type { FoodLogMeal, FoodLogWeek } from '@/lib/consumption/types';
import { mealDayLabel } from '@/lib/ratings/client';

const CHIP: Record<ChipState, { icon: LucideIcon; tone: string }> = {
    from_plan: { icon: ClipboardList, tone: 'bg-surface-muted text-ink-muted' },
    skipping: { icon: Ban, tone: 'bg-surface-muted text-ink-muted' },
    not_set: { icon: CircleHelp, tone: 'bg-surface-muted text-ink-muted' },
    ate: { icon: Check, tone: 'bg-success-soft text-success' },
    half: { icon: Contrast, tone: 'bg-accent-soft text-accent-strong' },
    skipped: { icon: Ban, tone: 'bg-warning-soft text-warning' },
    elsewhere: { icon: Shuffle, tone: 'bg-accent-soft text-accent-strong' },
};

const ANSWER_ICON: Record<CorrectionAnswer, LucideIcon> = { ate: Check, half: Contrast, skipped: Ban, elsewhere: Shuffle };

type Editing = { date: string; dayLabel: string; meal: FoodLogMeal };

/**
 * "What I ate" in My Plates: today and the 14 days before it, one card per
 * day with a row for each meal. A meal shows "From plan" or "Skipping" until
 * the person corrects it; corrections are optional and change only how the
 * food analysis counts the meal.
 */
export default function WhatIAte() {
    const { t, locale } = useLocale();
    const [week, setWeek] = useState<FoodLogWeek | null | undefined>(undefined);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [saving, setSaving] = useState<CorrectionAnswer | 'clear' | null>(null);
    const [saveFailed, setSaveFailed] = useState(false);
    const [announcement, setAnnouncement] = useState('');

    useEffect(() => {
        let alive = true;
        loadFoodLog().then(data => {
            if (alive) setWeek(data);
        });
        return () => {
            alive = false;
        };
    }, []);

    const retry = () => {
        setWeek(undefined);
        loadFoodLog().then(setWeek);
    };

    const stateLabel = (state: ChipState) => t(`whatIAte.state.${state}`);

    async function save(answer: CorrectionAnswer | null) {
        if (!editing || saving) return;
        const { date, meal } = editing;
        setSaving(answer ?? 'clear');
        setSaveFailed(false);
        const result = await correctMeal({ date, slot: meal.slot, answer }).catch(() => null);
        setSaving(null);
        if (!result?.ok) {
            setSaveFailed(true);
            return;
        }
        const correction = result.correction;
        setWeek(current => current && {
            ...current,
            days: current.days.map(day => day.date !== date ? day : {
                ...day,
                meals: day.meals.map(m => (m.slot === meal.slot ? { ...m, correction } : m)),
            }),
        });
        const state = chipState({ planned: meal.dish, skipping: meal.skipping, correction });
        setAnnouncement(t('whatIAte.saved', { meal: t(`mealCard.${meal.slot}`), state: stateLabel(state) }));
        setEditing(null);
    }

    if (week === undefined) {
        return (
            <div className="space-y-4" aria-busy="true" aria-label={t('common.loading')}>
                <Skeleton className="h-16 rounded-2xl" />
                {[0, 1].map(i => (
                    <div key={i}>
                        <Skeleton className="mb-2 h-4 w-24" />
                        <Skeleton className="h-44 rounded-2xl" />
                    </div>
                ))}
            </div>
        );
    }

    if (week === null) {
        return (
            <Card>
                <EmptyState
                    icon={<Info size={22} />}
                    title={t('whatIAte.loadError')}
                    action={<Button variant="secondary" size="sm" onClick={retry}>{t('common.retry')}</Button>}
                />
            </Card>
        );
    }

    return (
        <div className="space-y-5">
            <p className="flex gap-2.5 rounded-2xl bg-surface-muted px-4 py-3 text-sm text-ink-muted">
                <Info size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{t('whatIAte.intro')}</span>
            </p>
            <p className="sr-only" aria-live="polite">{announcement}</p>

            {week.days.length === 0 && (
                <Card><EmptyState icon={<ClipboardList size={22} />} title={t('whatIAte.empty')} /></Card>
            )}

            {week.days.map(day => {
                const dayLabel = mealDayLabel(day.date, week.today, t, locale);
                return (
                    <section key={day.date} aria-label={dayLabel}>
                        <h2 className="mb-2 text-sm font-semibold text-ink">{dayLabel}</h2>
                        <Card className="divide-y divide-line overflow-hidden">
                            {day.meals.map(meal => {
                                const state = chipState({ planned: meal.dish, skipping: meal.skipping, correction: meal.correction });
                                const { icon: Icon, tone } = CHIP[state];
                                return (
                                    <button
                                        key={meal.slot}
                                        type="button"
                                        aria-haspopup="dialog"
                                        onClick={() => {
                                            setSaveFailed(false);
                                            setEditing({ date: day.date, dayLabel, meal });
                                        }}
                                        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-none"
                                    >
                                        <span className="min-w-0 flex-1">
                                            <span className="block text-xs font-semibold uppercase tracking-wider text-accent-strong">
                                                {t(`mealCard.${meal.slot}`)}
                                            </span>
                                            <span className={cn('block truncate text-[15px] font-medium', meal.dish ? 'text-ink' : 'text-ink-subtle')}>
                                                {meal.dish?.name ?? t('whatIAte.nothingPlanned')}
                                            </span>
                                        </span>
                                        <span className={cn('inline-flex h-7 max-w-[45%] shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-semibold', tone)}>
                                            <Icon size={13} className="shrink-0" aria-hidden="true" />
                                            <span className="truncate">{stateLabel(state)}</span>
                                        </span>
                                        <ChevronRight size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
                                    </button>
                                );
                            })}
                        </Card>
                    </section>
                );
            })}

            {editing && (
                <CorrectionDialog
                    editing={editing}
                    saving={saving}
                    failed={saveFailed}
                    onSave={save}
                    onClose={() => setEditing(null)}
                />
            )}
        </div>
    );
}

function CorrectionDialog({
    editing,
    saving,
    failed,
    onSave,
    onClose,
}: {
    editing: Editing;
    saving: CorrectionAnswer | 'clear' | null;
    failed: boolean;
    onSave: (answer: CorrectionAnswer | null) => void;
    onClose: () => void;
}) {
    const { t } = useLocale();
    const { meal, dayLabel } = editing;
    const current = meal.correction;
    const plain = chipState({ planned: meal.dish, skipping: meal.skipping, correction: null });

    const option = (key: CorrectionAnswer | 'clear', Icon: LucideIcon, title: string, hint: string, selected: boolean, onClick: () => void) => (
        <button
            key={key}
            type="button"
            aria-pressed={key === 'clear' ? undefined : selected}
            disabled={saving !== null}
            onClick={onClick}
            className={cn(
                'flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors disabled:opacity-60',
                selected ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-muted',
            )}
        >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-muted" aria-hidden="true">
                <Icon size={18} />
            </span>
            <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">{title}</span>
                <span className="block text-sm text-ink-muted">{hint}</span>
            </span>
            {saving === key ? (
                <Spinner size={18} className="text-accent-strong" />
            ) : selected ? (
                <Check size={18} className="shrink-0 text-accent-strong" aria-hidden="true" />
            ) : null}
        </button>
    );

    return (
        <Dialog
            open
            onClose={onClose}
            dismissible={saving === null}
            size="sm"
            closeLabel={t('common.close')}
            title={`${t(`mealCard.${meal.slot}`)} · ${dayLabel}`}
            description={meal.dish ? meal.dish.name : t('whatIAte.nothingPlanned')}
        >
            <div role="group" aria-label={t('whatIAte.optionsLabel')} className="space-y-2">
                {answersFor(meal.dish).map(answer =>
                    option(answer, ANSWER_ICON[answer], t(`whatIAte.state.${answer}`), t(`whatIAte.hint.${answer}`), current === answer, () => onSave(answer)),
                )}
                {current && option('clear', RotateCcw, t('whatIAte.clear'), t('whatIAte.clearHint', { state: t(`whatIAte.state.${plain}`) }), false, () => onSave(null))}
            </div>
            {failed && <p role="alert" className="mt-3 text-sm font-medium text-danger">{t('whatIAte.saveError')}</p>}
        </Dialog>
    );
}
