'use client';

import { useId } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { cn } from '@/lib/cn';

/** "17" from "2026-03-17" (or a template ID like "07"). */
const dayOfMonth = (mealId: string) => String(parseInt(mealId.split('-').pop() ?? mealId, 10) || mealId);

interface MealScopeFieldProps {
    mealId: string;
    everyMonth: boolean;
    onChange: (everyMonth: boolean) => void;
    /** Adding a dish to an empty slot, rather than changing one. */
    isAdd?: boolean;
    disabled?: boolean;
}

/** "This day only" or "This day every month", for editing and swapping a dish. */
export default function MealScopeField({ mealId, everyMonth, onChange, isAdd = false, disabled = false }: MealScopeFieldProps) {
    const { t } = useLocale();
    const name = useId();

    return (
        <fieldset disabled={disabled}>
            <legend className="mb-2 text-sm font-semibold text-ink">{t(isAdd ? 'editMeal.scopeTitleAdd' : 'editMeal.scopeTitle')}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
                {([
                    { all: false, title: t('editMeal.scopeThisDay'), hint: t(isAdd ? 'editMeal.scopeThisDayAddHint' : 'editMeal.scopeThisDayHint', { date: mealId }) },
                    { all: true, title: t('editMeal.scopeEveryMonth'), hint: t('editMeal.scopeEveryMonthAddHint', { day: dayOfMonth(mealId) }) },
                ]).map(opt => (
                    <label
                        key={String(opt.all)}
                        className={cn(
                            'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors',
                            everyMonth === opt.all ? 'border-accent bg-accent-soft/50' : 'border-line hover:bg-surface-muted',
                        )}
                    >
                        <input
                            type="radio"
                            name={name}
                            checked={everyMonth === opt.all}
                            onChange={() => onChange(opt.all)}
                            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-accent)]"
                        />
                        <span>
                            <span className="block text-sm font-semibold text-ink">{opt.title}</span>
                            <span className="text-xs text-ink-muted">{opt.hint}</span>
                        </span>
                    </label>
                ))}
            </div>
        </fieldset>
    );
}
