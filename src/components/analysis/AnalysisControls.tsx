'use client';

import { useState } from 'react';
import { Plus, RefreshCw, X } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import { shortDate } from '@/lib/ratings/client';
import { MAX_LEFT_OUT_DATES, MAX_PERIOD_DAYS, PERIOD_PRESETS, WEEKDAYS, addDays, daysBetween, isIsoDate } from '@/lib/analysis/period';
import type { AnalysisRequest } from '@/lib/analysis/types';
import { intlLocale } from './format';

export type Preset = (typeof PERIOD_PRESETS)[number];

/** The period and left-out days as the controls hold them. */
export interface Choice {
    preset: Preset | 'custom';
    from: string;
    to: string;
    weekdays: number[];
    dates: string[];
}

export const DEFAULT_CHOICE: Choice = { preset: 30, from: '', to: '', weekdays: [], dates: [] };

export function requestOf(choice: Choice): AnalysisRequest {
    const base = { weekdays: choice.weekdays, dates: choice.dates };
    return choice.preset === 'custom' ? { ...base, from: choice.from, to: choice.to } : { ...base, days: choice.preset };
}

/** A remembered request back into the controls; anything unreadable falls back to the default. */
export function choiceOf(request: AnalysisRequest | null): Choice {
    if (!request) return DEFAULT_CHOICE;
    const weekdays = Array.isArray(request.weekdays) ? request.weekdays.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    const dates = Array.isArray(request.dates) ? request.dates.filter(isIsoDate).slice(0, MAX_LEFT_OUT_DATES) : [];
    if (isIsoDate(request.from) && isIsoDate(request.to)) return { preset: 'custom', from: request.from, to: request.to, weekdays, dates };
    const preset = (PERIOD_PRESETS as readonly number[]).includes(request.days ?? -1) ? (request.days as Preset) : DEFAULT_CHOICE.preset;
    return { preset, from: '', to: '', weekdays, dates };
}

export const sameChoice = (a: Choice, b: Choice) => JSON.stringify(requestOf(a)) === JSON.stringify(requestOf(b));

/** Why a custom period can't be used, or null. */
export function customProblem(choice: Choice, today: string): 'dates' | 'order' | 'future' | 'long' | null {
    if (choice.preset !== 'custom') return null;
    if (!isIsoDate(choice.from) || !isIsoDate(choice.to)) return 'dates';
    if (choice.from > choice.to) return 'order';
    if (choice.to > addDays(today, -1)) return 'future';
    if (daysBetween(choice.from, choice.to) > MAX_PERIOD_DAYS) return 'long';
    return null;
}

/** Short weekday names, Sunday first, in the app language. */
function weekdayNames(locale: string): string[] {
    const format = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short', timeZone: 'UTC' });
    // 2026-11-01 is a Sunday.
    return WEEKDAYS.map(d => format.format(new Date(Date.UTC(2026, 10, 1 + d))));
}

/**
 * Period chips (7 to 90 days, or Custom), the "Leave out" weekdays and
 * dates, and "Update analysis", so trying choices doesn't recompute each
 * time.
 */
export default function AnalysisControls({
    draft,
    onChange,
    onApply,
    changed,
    today,
    busy,
}: {
    draft: Choice;
    onChange: (next: Choice) => void;
    onApply: () => void;
    /** The draft differs from what's shown. */
    changed: boolean;
    today: string;
    busy: boolean;
}) {
    const { t, locale } = useLocale();
    const [newDate, setNewDate] = useState('');
    const yesterday = addDays(today, -1);
    const problem = customProblem(draft, today);
    const names = weekdayNames(locale);

    const toggleWeekday = (d: number) =>
        onChange({ ...draft, weekdays: draft.weekdays.includes(d) ? draft.weekdays.filter(x => x !== d) : [...draft.weekdays, d].sort() });
    const addDate = () => {
        if (!isIsoDate(newDate) || newDate > yesterday || draft.dates.includes(newDate) || draft.dates.length >= MAX_LEFT_OUT_DATES) return;
        onChange({ ...draft, dates: [...draft.dates, newDate].sort() });
        setNewDate('');
    };

    return (
        <Card className="mb-4 space-y-4 p-4 sm:p-5">
            <div>
                <p className="mb-2 text-sm font-semibold text-ink" id="analysis-period">{t('analysis.controls.period')}</p>
                <div role="group" aria-labelledby="analysis-period" className="flex flex-wrap gap-2">
                    {[...PERIOD_PRESETS, 'custom' as const].map(p => {
                        const active = draft.preset === p;
                        return (
                            <button
                                key={p}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                    onChange(
                                        p === 'custom'
                                            ? { ...draft, preset: p, from: draft.from || addDays(today, -30), to: draft.to || yesterday }
                                            : { ...draft, preset: p },
                                    )
                                }
                                className={cn(
                                    'h-9 rounded-full border px-3.5 text-sm font-semibold transition-colors',
                                    active ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink-muted hover:text-ink',
                                )}
                            >
                                {p === 'custom' ? t('analysis.controls.custom') : t('analysis.controls.days', { count: p })}
                            </button>
                        );
                    })}
                </div>
                {draft.preset === 'custom' && (
                    <div className="mt-3 grid grid-cols-2 gap-3 sm:max-w-md">
                        <label className="space-y-1 text-sm">
                            <span className="block font-medium text-ink">{t('analysis.controls.from')}</span>
                            <TextInput type="date" value={draft.from} max={yesterday} onChange={e => onChange({ ...draft, from: e.target.value })} aria-invalid={problem ? true : undefined} />
                        </label>
                        <label className="space-y-1 text-sm">
                            <span className="block font-medium text-ink">{t('analysis.controls.to')}</span>
                            <TextInput type="date" value={draft.to} max={yesterday} onChange={e => onChange({ ...draft, to: e.target.value })} aria-invalid={problem ? true : undefined} />
                        </label>
                        {problem && (
                            <p className="col-span-2 text-xs font-medium text-danger" role="alert">
                                {t(`analysis.controls.problem.${problem}`, { max: MAX_PERIOD_DAYS })}
                            </p>
                        )}
                    </div>
                )}
            </div>

            <div>
                <p className="text-sm font-semibold text-ink" id="analysis-leave-out">{t('analysis.controls.leaveOut')}</p>
                <p className="mb-2 mt-0.5 text-xs text-ink-muted">{t('analysis.controls.leaveOutHint')}</p>
                <div role="group" aria-labelledby="analysis-leave-out" className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map(d => {
                        const on = draft.weekdays.includes(d);
                        return (
                            <button
                                key={d}
                                type="button"
                                aria-pressed={on}
                                onClick={() => toggleWeekday(d)}
                                className={cn(
                                    'h-9 min-w-11 rounded-lg border px-2 text-sm font-medium transition-colors',
                                    on ? 'border-warning/40 bg-warning-soft text-warning line-through' : 'border-line bg-surface text-ink-muted hover:text-ink',
                                )}
                            >
                                {names[d]}
                            </button>
                        );
                    })}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <TextInput
                        type="date"
                        value={newDate}
                        max={yesterday}
                        onChange={e => setNewDate(e.target.value)}
                        aria-label={t('analysis.controls.dateToLeaveOut')}
                        className="h-9 w-auto"
                    />
                    <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={<Plus size={15} aria-hidden="true" />}
                        onClick={addDate}
                        disabled={!isIsoDate(newDate) || newDate > yesterday || draft.dates.length >= MAX_LEFT_OUT_DATES}
                    >
                        {t('analysis.controls.addDate')}
                    </Button>
                </div>
                {draft.dates.length > 0 && (
                    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={t('analysis.controls.leftOutDates')}>
                        {draft.dates.map(date => (
                            <li key={date}>
                                <button
                                    type="button"
                                    onClick={() => onChange({ ...draft, dates: draft.dates.filter(x => x !== date) })}
                                    className="inline-flex h-8 items-center gap-1 rounded-full border border-line bg-surface-muted pl-3 pr-2 text-xs font-medium text-ink"
                                    aria-label={t('analysis.controls.removeDate', { date: shortDate(date, locale) })}
                                >
                                    {shortDate(date, locale)} <X size={13} aria-hidden="true" />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <Button
                onClick={onApply}
                disabled={!changed || !!problem}
                loading={busy}
                loadingText={t('analysis.controls.updating')}
                leadingIcon={<RefreshCw size={15} aria-hidden="true" />}
            >
                {t('analysis.controls.update')}
            </Button>
        </Card>
    );
}
