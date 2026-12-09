'use client';

import { useEffect, useMemo, useState } from 'react';
import { Ban, Check, ChevronRight, CircleHelp, ClipboardList, Clock, Contrast, Cookie, Info, Plus, RotateCcw, Shuffle, X, type LucideIcon } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Card, EmptyState } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, TextInput } from '@/components/ui/Field';
import { Segmented } from '@/components/ui/Segmented';
import { Skeleton, Spinner } from '@/components/ui/Spinner';
import { cn } from '@/lib/cn';
import { addSnack, correctMeal, removeSnack } from '@/lib/consumption/actions';
import { loadFoodLog, loadSnackChoices } from '@/lib/consumption/client';
import { MAX_SNACKS_PER_DAY, answersFor, chipState, type ChipState, type CorrectionAnswer, type SnackSource } from '@/lib/consumption/logic';
import type { FoodLogMeal, FoodLogSnack, FoodLogWeek, SnackChoices } from '@/lib/consumption/types';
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
type Adding = { date: string; dayLabel: string };

/**
 * "What I ate" in My Plates: today and the 14 days before it, one card per
 * day with a row for each meal, plus any snacks and extras. A meal shows
 * "From plan" or "Skipping" until the person corrects it; corrections,
 * snacks and meal times are optional and change only how the food analysis
 * counts the day.
 */
export default function WhatIAte() {
    const { t, locale } = useLocale();
    const [week, setWeek] = useState<FoodLogWeek | null | undefined>(undefined);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [adding, setAdding] = useState<Adding | null>(null);
    const [saving, setSaving] = useState<CorrectionAnswer | 'clear' | null>(null);
    const [saveFailed, setSaveFailed] = useState(false);
    const [removing, setRemoving] = useState<string | null>(null);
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
    const setSnacks = (date: string, snacks: FoodLogSnack[]) =>
        setWeek(current => current && { ...current, days: current.days.map(day => (day.date === date ? { ...day, snacks } : day)) });

    async function save(answer: CorrectionAnswer | null, time: string) {
        if (!editing || saving) return;
        const { date, meal } = editing;
        setSaving(answer ?? 'clear');
        setSaveFailed(false);
        const result = await correctMeal({ date, slot: meal.slot, answer, time: time || null }).catch(() => null);
        setSaving(null);
        if (!result?.ok) {
            setSaveFailed(true);
            return;
        }
        const { correction } = result;
        setWeek(current => current && {
            ...current,
            days: current.days.map(day => day.date !== date ? day : {
                ...day,
                meals: day.meals.map(m => (m.slot === meal.slot ? { ...m, correction, time: result.time } : m)),
            }),
        });
        const state = chipState({ planned: meal.dish, skipping: meal.skipping, correction });
        setAnnouncement(t('whatIAte.saved', { meal: t(`mealCard.${meal.slot}`), state: stateLabel(state) }));
        setEditing(null);
    }

    async function remove(date: string, snack: FoodLogSnack) {
        if (removing) return;
        setRemoving(snack.id);
        const result = await removeSnack({ date, id: snack.id }).catch(() => null);
        setRemoving(null);
        if (result?.ok) {
            setSnacks(date, result.snacks);
            setAnnouncement(t('whatIAte.snack.removed', { name: snack.name || t('whatIAte.snack.other') }));
        } else setAnnouncement(t('whatIAte.saveError'));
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
                const full = day.snacks.length >= MAX_SNACKS_PER_DAY;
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
                                                {meal.time && <span className="ml-1.5 font-medium normal-case tracking-normal text-ink-muted">· {meal.time}</span>}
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
                            {day.snacks.map(snack => (
                                <div key={snack.id} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                                    <Cookie size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-[15px] text-ink">{snack.name || t('whatIAte.snack.other')}</span>
                                        <span className="block text-xs text-ink-muted">
                                            {[
                                                snack.portion === 0.5 ? t('whatIAte.snack.half') : null,
                                                snack.source === 'other' ? t('whatIAte.snack.unknownValues') : snack.kcal ? `${snack.kcal} kcal` : null,
                                                snack.time,
                                            ].filter(Boolean).join(' · ')}
                                        </span>
                                    </span>
                                    <IconButton
                                        label={t('whatIAte.snack.remove', { name: snack.name || t('whatIAte.snack.other') })}
                                        size="sm"
                                        variant="ghost"
                                        disabled={removing !== null}
                                        onClick={() => remove(day.date, snack)}
                                    >
                                        {removing === snack.id ? <Spinner size={16} /> : <X size={16} />}
                                    </IconButton>
                                </div>
                            ))}
                            <button
                                type="button"
                                aria-haspopup="dialog"
                                disabled={full}
                                onClick={() => setAdding({ date: day.date, dayLabel })}
                                className="flex min-h-12 w-full items-center gap-2 px-4 py-2.5 text-left text-sm font-semibold text-accent-strong transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:text-ink-subtle"
                            >
                                <Plus size={16} aria-hidden="true" />
                                {full ? t('whatIAte.snack.full', { max: MAX_SNACKS_PER_DAY }) : t('whatIAte.snack.add')}
                            </button>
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
            {adding && (
                <SnackDialog
                    adding={adding}
                    onAdded={(snacks, name) => {
                        setSnacks(adding.date, snacks);
                        setAnnouncement(t('whatIAte.snack.added', { name }));
                        setAdding(null);
                    }}
                    onClose={() => setAdding(null)}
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
    onSave: (answer: CorrectionAnswer | null, time: string) => void;
    onClose: () => void;
}) {
    const { t } = useLocale();
    const { meal, dayLabel } = editing;
    const current = meal.correction;
    const plain = chipState({ planned: meal.dish, skipping: meal.skipping, correction: null });
    const [time, setTime] = useState(meal.time ?? '');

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
            <div className="mb-4">
                <Field label={t('whatIAte.time.label')} hint={t('whatIAte.time.hint')}>
                    <TextInput type="time" value={time} onChange={e => setTime(e.target.value)} className="w-40" />
                </Field>
            </div>
            <div role="group" aria-label={t('whatIAte.optionsLabel')} className="space-y-2">
                {answersFor(meal.dish).map(answer =>
                    option(answer, ANSWER_ICON[answer], t(`whatIAte.state.${answer}`), t(`whatIAte.hint.${answer}`), current === answer, () => onSave(answer, answer === 'skipped' ? '' : time)),
                )}
                {current && option('clear', RotateCcw, t('whatIAte.clear'), t('whatIAte.clearHint', { state: t(`whatIAte.state.${plain}`) }), false, () => onSave(null, ''))}
            </div>
            {failed && <p role="alert" className="mt-3 text-sm font-medium text-danger">{t('whatIAte.saveError')}</p>}
        </Dialog>
    );
}

/** The reviewed snack list and recent menu dishes, loaded once per page. */
let choicesPromise: Promise<SnackChoices | null> | null = null;
const snackChoices = () => {
    choicesPromise ??= loadSnackChoices().then(c => {
        if (!c) choicesPromise = null;
        return c;
    });
    return choicesPromise;
};

type Pick = { source: 'catalog'; id: string; name: string } | { source: 'menu'; name: string };

/** "Add a snack or extra": from the reviewed list, a dish from the menu, or something else (values unknown). */
function SnackDialog({ adding, onAdded, onClose }: { adding: Adding; onAdded: (snacks: FoodLogSnack[], name: string) => void; onClose: () => void }) {
    const { t } = useLocale();
    const [choices, setChoices] = useState<SnackChoices | null | undefined>(undefined);
    const [source, setSource] = useState<SnackSource>('catalog');
    const [query, setQuery] = useState('');
    const [pick, setPick] = useState<Pick | null>(null);
    const [otherName, setOtherName] = useState('');
    const [portion, setPortion] = useState<'1' | '0.5'>('1');
    const [time, setTime] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let alive = true;
        snackChoices().then(c => {
            if (!alive) return;
            setChoices(c);
            if (c && c.catalog.length === 0) setSource(c.menu.length ? 'menu' : 'other');
        });
        return () => {
            alive = false;
        };
    }, []);

    const list = useMemo(() => {
        if (!choices) return [];
        const q = query.trim().toLowerCase();
        const items: (Pick & { kcal?: number; serving?: string })[] =
            source === 'catalog'
                ? choices.catalog.map(c => ({ source: 'catalog', id: c.id, name: c.name, kcal: c.kcal, serving: c.serving }))
                : choices.menu.map(m => ({ source: 'menu', name: m.name, kcal: m.kcal }));
        return (q ? items.filter(i => i.name.toLowerCase().includes(q)) : items).slice(0, 40);
    }, [choices, source, query]);

    const add = async () => {
        if (busy) return;
        const input =
            source === 'other'
                ? { date: adding.date, source, name: otherName.trim() || undefined }
                : pick
                  ? pick.source === 'catalog'
                      ? { date: adding.date, source: pick.source, catalogId: pick.id }
                      : { date: adding.date, source: pick.source, name: pick.name }
                  : null;
        if (!input) return;
        setBusy(true);
        setError('');
        const result = await addSnack({ ...input, portion: portion === '0.5' ? 0.5 : 1, time: time || null }).catch(() => null);
        setBusy(false);
        if (result?.ok) onAdded(result.snacks, source === 'other' ? otherName.trim() || t('whatIAte.snack.other') : pick?.name ?? '');
        else setError(t(result && !result.ok && result.error === 'full' ? 'whatIAte.snack.fullError' : 'whatIAte.saveError'));
    };

    const canAdd = source === 'other' || pick !== null;

    return (
        <Dialog
            open
            onClose={onClose}
            dismissible={!busy}
            size="sm"
            closeLabel={t('common.close')}
            title={t('whatIAte.snack.title')}
            description={adding.dayLabel}
            footer={
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
                    <Button onClick={add} disabled={!canAdd} loading={busy}>{t('whatIAte.snack.addButton')}</Button>
                </div>
            }
        >
            <div className="space-y-4">
                <Segmented<SnackSource>
                    label={t('whatIAte.snack.sourceLabel')}
                    value={source}
                    size="sm"
                    onChange={s => {
                        setSource(s);
                        setPick(null);
                        setQuery('');
                    }}
                    options={[
                        { value: 'catalog', label: t('whatIAte.snack.source.catalog') },
                        { value: 'menu', label: t('whatIAte.snack.source.menu') },
                        { value: 'other', label: t('whatIAte.snack.source.other') },
                    ]}
                />

                {source === 'other' ? (
                    <Field label={t('whatIAte.snack.nameLabel')} hint={t('whatIAte.snack.otherHint')}>
                        <TextInput value={otherName} maxLength={60} onChange={e => setOtherName(e.target.value)} placeholder={t('whatIAte.snack.namePlaceholder')} />
                    </Field>
                ) : choices === undefined ? (
                    <div className="space-y-2" aria-busy="true">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-10 w-full" />
                    </div>
                ) : choices === null ? (
                    <p className="text-sm text-danger">{t('whatIAte.snack.loadError')}</p>
                ) : (
                    <div>
                        <TextInput
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder={t('whatIAte.snack.search')}
                            aria-label={t('whatIAte.snack.search')}
                            className="h-10"
                        />
                        {list.length === 0 ? (
                            <p className="mt-3 text-sm text-ink-muted">{t(source === 'catalog' ? 'whatIAte.snack.noneCatalog' : 'whatIAte.snack.noneMenu')}</p>
                        ) : (
                            <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto" role="list">
                                {list.map(item => {
                                    const selected = !!pick && pick.name === item.name && pick.source === item.source;
                                    return (
                                        <li key={`${item.source}-${'id' in item ? item.id : item.name}`}>
                                            <button
                                                type="button"
                                                aria-pressed={selected}
                                                onClick={() => setPick(item.source === 'catalog' ? { source: 'catalog', id: (item as { id: string }).id, name: item.name } : { source: 'menu', name: item.name })}
                                                className={cn(
                                                    'flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors',
                                                    selected ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-surface-muted',
                                                )}
                                            >
                                                <span className="min-w-0 truncate text-ink">{item.name}</span>
                                                <span className="shrink-0 text-xs text-ink-muted">
                                                    {[item.serving, item.kcal ? `${item.kcal} kcal` : null].filter(Boolean).join(' · ')}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                )}

                <div className="flex flex-wrap items-end gap-4">
                    {source !== 'other' && (
                        <div>
                            <p className="mb-1.5 text-sm font-medium text-ink">{t('whatIAte.snack.portion')}</p>
                            <Segmented<'1' | '0.5'>
                                label={t('whatIAte.snack.portion')}
                                value={portion}
                                size="sm"
                                onChange={setPortion}
                                options={[
                                    { value: '1', label: t('whatIAte.snack.full1') },
                                    { value: '0.5', label: t('whatIAte.snack.half') },
                                ]}
                            />
                        </div>
                    )}
                    <Field label={<span className="inline-flex items-center gap-1"><Clock size={14} aria-hidden="true" /> {t('whatIAte.time.short')}</span>}>
                        <TextInput type="time" value={time} onChange={e => setTime(e.target.value)} className="h-9 w-36" />
                    </Field>
                </div>
                {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
            </div>
        </Dialog>
    );
}
