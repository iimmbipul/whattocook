'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { DIET_PLANS, type DietPlanId } from '@/lib/dietPlans';
import { MEAL_SLOTS, type MealSlot } from '@/lib/mealSlots';
import { cn } from '@/lib/cn';
import { Skeleton } from '@/components/ui/Spinner';
import Thali from './Thali';

type SampleMeal = { name: string; names: Record<string, string> };
type Sample = Record<MealSlot, SampleMeal> | null;

// Samples already loaded on this visit, so going back and forth doesn't refetch.
const samples = new Map<string, Sample>();

/** One day of the plan, or undefined while it loads. Null: nothing to show (never an error on screen). */
function usePlanSample(plan: DietPlanId): Sample | undefined {
    const [, refresh] = useState(0);
    useEffect(() => {
        if (samples.has(plan)) return;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort('timeout'), 8000);
        let left = false;
        fetch(`/api/onboarding/plan?plan=${encodeURIComponent(plan)}&day=${new Date().getDate()}`, { signal: controller.signal })
            .then(r => (r.ok ? r.json() as Promise<{ day: Sample }> : Promise.reject(new Error(String(r.status)))))
            .then(data => { samples.set(plan, data.day); })
            .catch(() => { if (!left) samples.set(plan, null); })
            .finally(() => { clearTimeout(timer); if (!left) refresh(n => n + 1); });
        return () => { left = true; clearTimeout(timer); controller.abort('left'); };
    }, [plan]);
    return samples.get(plan);
}

const SHORT = '(max-height: 639px)';
const onShort = (changed: () => void) => {
    const query = window.matchMedia(SHORT);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
};

/** A small phone (or an open keyboard): too little height for the sample beside the button. */
export function useShortScreen(): boolean {
    return useSyncExternalStore(onShort, () => window.matchMedia(SHORT).matches, () => false);
}

/** What a day on the chosen plan looks like, with the plan's own dishes. */
export function PlanSample({ plan }: { plan: DietPlanId }) {
    const { t, locale } = useLocale();
    const day = usePlanSample(plan);
    return (
        <div className="mb-3" aria-live="polite">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-accent-strong">{t('onboarding.planSample')}</p>
            {day === undefined ? (
                <div className="space-y-1.5" aria-hidden="true">{[0, 1, 2].map(i => <Skeleton key={i} className="h-4 w-4/5" />)}</div>
            ) : day === null ? (
                <p className="text-sm text-ink-muted">{t('onboarding.planSampleNone')}</p>
            ) : (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
                    {MEAL_SLOTS.map(slot => (
                        <div key={slot} className="contents">
                            <dt className="text-ink-muted">{t(`mealCard.${slot}`)}</dt>
                            <dd className="truncate font-semibold text-ink">{day[slot].names[locale] ?? day[slot].name}</dd>
                        </div>
                    ))}
                </dl>
            )}
        </div>
    );
}

/** The six 30-day plans as plates; a radio group, so arrow keys move between them. */
export default function PlanPicker({ value, onChange }: { value: DietPlanId; onChange: (plan: DietPlanId) => void }) {
    const { t } = useLocale();
    return (
        <fieldset>
            <legend className="sr-only">{t('onboarding.planTitle')}</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {DIET_PLANS.map(plan => {
                    const selected = plan.id === value;
                    return (
                        <label
                            key={plan.id}
                            className={cn(
                                'relative flex cursor-pointer flex-col items-center rounded-2xl border p-3 pb-3.5 text-center transition-[border-color,background-color,box-shadow] duration-200',
                                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
                                selected ? 'border-accent bg-accent-soft/60 shadow-raised' : 'border-line bg-surface hover:border-line-strong hover:bg-surface-muted/60',
                            )}
                        >
                            <input
                                type="radio"
                                name="diet-plan"
                                value={plan.id}
                                checked={selected}
                                onChange={() => onChange(plan.id)}
                                className="sr-only scroll-mb-64 scroll-mt-24"
                                aria-describedby={`plan-${plan.key}`}
                            />
                            <span
                                className={cn(
                                    'absolute right-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-full transition-all duration-200',
                                    selected ? 'scale-100 bg-accent text-white' : 'scale-75 opacity-0',
                                )}
                                aria-hidden="true"
                            >
                                <Check size={15} strokeWidth={3} />
                            </span>
                            <Thali plan={plan.id} className={cn('w-[104px] transition-transform duration-300', selected && 'scale-105')} />
                            <span className="mt-2 text-[15px] font-semibold leading-tight text-ink">{t(`onboarding.plans.${plan.key}.name`)}</span>
                            <span id={`plan-${plan.key}`} className="mt-1 text-[13px] leading-snug text-ink-muted">{t(`onboarding.plans.${plan.key}.desc`)}</span>
                        </label>
                    );
                })}
            </div>
        </fieldset>
    );
}
