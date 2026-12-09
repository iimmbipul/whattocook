'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Beef, CalendarRange, Flame, History, LayoutList, Leaf, PieChart, Repeat, Salad } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Card, EmptyState, Section } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/cn';
import { plural, shortDate } from '@/lib/ratings/client';
import { NOTED_GROUPS, SCORE_PARTS, SCORE_PART_KEYS } from '@/lib/analysis/foodGroups';
import type { FoodSummary, MacroKey, NutrientView } from '@/lib/analysis/summary';
import type { Nutrient } from '@/lib/analysis/nutrition';
import type { AnalysisRequest } from '@/lib/analysis/types';
import DailyChart from './DailyChart';
import InsightsSection from './InsightsSection';
import { BarRows, SplitBar } from './Bars';
import { formatChange, formatNumber, formatNutrient, formatPercent } from './format';

type T = (key: string, vars?: Record<string, string | number>) => string;

const MACROS: MacroKey[] = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'];
const ESTIMATED: Nutrient[] = ['sugar_g', 'sodium_mg'];
const MICROS: Nutrient[] = ['iron_mg', 'calcium_mg', 'potassium_mg', 'magnesium_mg', 'vitamin_b12_mcg', 'vitamin_d_mcg', 'vitamin_c_mg', 'folate_mcg', 'zinc_mg'];
const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const COLOR = {
    kcal: 'var(--color-series-chef)',
    protein: 'var(--color-series-dish)',
    carbs: 'var(--color-series-chef)',
    fat: 'var(--color-accent)',
    fiber: 'var(--color-accent)',
};

/** "9 Nov to 8 Dec". */
export const rangeText = (range: { from: string; to: string }, t: T, locale: string) =>
    range.from === range.to ? shortDate(range.from, locale) : t('analysis.rangeText', { from: shortDate(range.from, locale), to: shortDate(range.to, locale) });

/**
 * Everything the analysis screen shows for one summary: the coverage strip,
 * the five summary cards and the numbered sections. It calculates nothing:
 * every number comes from the summary, rounded the way the AI sees it.
 */
export default function AnalysisView({ summary, request, self }: { summary: FoodSummary; request: AnalysisRequest; self: boolean }) {
    const { t } = useLocale();
    const days = summary.coverage.days;
    return (
        <div className="space-y-4">
            <CoverageStrip summary={summary} self={self} />
            {days.eligible === 0 ? (
                <Card>
                    <EmptyState
                        icon={<CalendarRange size={22} />}
                        title={t(days.beforeJoin > 0 && days.excluded === 0 ? 'analysis.empty.beforeJoin' : days.excluded > 0 && days.beforeJoin === 0 ? 'analysis.empty.allLeftOut' : 'analysis.empty.nothing')}
                        body={t('analysis.empty.body')}
                    />
                </Card>
            ) : (
                <>
                    <SummaryCards summary={summary} self={self} />
                    <OverviewSection summary={summary} />
                    <ProteinSection summary={summary} />
                    <CaloriesSection summary={summary} />
                    <MacroSection summary={summary} />
                    <FiberMicroSection summary={summary} />
                    <QualitySection summary={summary} />
                    <PatternsSection summary={summary} />
                    <ComparisonSection summary={summary} />
                    {self && summary.targets !== 'hidden' && <InsightsSection summary={summary} request={request} />}
                </>
            )}
            <p className="px-1 text-xs text-ink-subtle">{t('analysis.footer')}</p>
        </div>
    );
}

function ConfidenceBadge({ confidence }: { confidence: 'medium' | 'low' | null }) {
    const { t } = useLocale();
    if (!confidence) return null;
    return <Badge tone={confidence === 'low' ? 'warning' : 'neutral'}>{t(`analysis.confidence.${confidence}`)}</Badge>;
}

// ---------------------------------------------------------------------------
// Coverage strip
// ---------------------------------------------------------------------------

function CoverageStrip({ summary, self }: { summary: FoodSummary; self: boolean }) {
    const { t, locale } = useLocale();
    const c = summary.coverage;
    const parts = [
        plural(t, 'analysis.coverage.days', c.days.selected),
        c.days.excluded ? t('analysis.coverage.leftOut', { count: c.days.excluded }) : null,
        c.days.beforeJoin ? t('analysis.coverage.beforeJoin', { count: c.days.beforeJoin }) : null,
        t('analysis.coverage.counted', { count: c.days.eligible }),
        plural(t, 'analysis.coverage.fromPlan', c.basis.fromPlan),
        c.basis.corrected ? t('analysis.coverage.corrected', { count: c.basis.corrected }) : null,
        c.basis.skipped ? t('analysis.coverage.skipped', { count: c.basis.skipped }) : null,
        c.basis.unknown ? t('analysis.coverage.unknown', { count: c.basis.unknown }) : null,
        c.snacks.count ? plural(t, 'analysis.coverage.snacks', c.snacks.count) : null,
    ].filter(Boolean);
    const rows: Nutrient[] = [...MACROS, ...ESTIMATED, ...MICROS];
    return (
        <Card className="p-4">
            <p className="text-sm font-semibold text-ink">{parts.join(' · ')}</p>
            <p className="mt-1 text-xs text-ink-muted">
                {t('analysis.coverage.note')}{' '}
                {self && (
                    <Link href="/my-plates?tab=eaten" className="font-semibold text-accent-strong underline-offset-2 hover:underline">
                        {t('analysis.coverage.correctLink')}
                    </Link>
                )}
            </p>
            <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-xs font-semibold text-accent-strong">{t('analysis.coverage.byNutrient')}</summary>
                <table className="mt-2 w-full text-left text-xs">
                    <thead className="text-ink-muted">
                        <tr>
                            <th className="py-1 font-medium">{t('analysis.table.nutrient')}</th>
                            <th className="py-1 text-right font-medium">{t('analysis.coverage.mealsWithValues')}</th>
                            <th className="py-1 text-right font-medium">{t('analysis.coverage.daysWithTotal')}</th>
                        </tr>
                    </thead>
                    <tbody className="tabular-nums text-ink">
                        {rows.map(n => {
                            const v = summary.nutrients[n];
                            return (
                                <tr key={n} className="border-t border-line">
                                    <td className="py-1">{t(`analysis.nutrient.${n}`)}</td>
                                    <td className="py-1 text-right">
                                        {t('analysis.ofCount', { part: formatNumber(v.coverage.known, locale), whole: formatNumber(v.coverage.eaten, locale) })}
                                    </td>
                                    <td className="py-1 text-right">{formatNumber(v.days, locale)}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </details>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Summary cards
// ---------------------------------------------------------------------------

/** "Add your weight to see a target", linking to the profile; nothing for someone else's or an under-18 analysis. */
function TargetNote({ view, summary, self }: { view: NutrientView; summary: FoodSummary; self: boolean }) {
    const { t, locale } = useLocale();
    if (view.target) {
        const label = view.target.kind === 'limit' ? 'analysis.card.limit' : view.target.source === 'typed' ? 'analysis.card.yourTarget' : 'analysis.card.target';
        return (
            <p className="text-xs text-ink-muted">
                {t(label, { value: formatNutrient(view.key, view.target.value, locale) })}
                {view.target.approximate && ` · ${t('analysis.card.approximate')}`}
                {view.percent !== null && (
                    <>
                        {' · '}
                        <span className="font-semibold text-ink">{t('analysis.card.percentOfTarget', { percent: view.percent })}</span>
                    </>
                )}
            </p>
        );
    }
    if (!self || summary.targets !== 'shown') return null;
    return (
        <p className="text-xs text-ink-muted">
            <Link href="/profile" className="font-semibold text-accent-strong underline-offset-2 hover:underline">
                {view.needs.length
                    ? t('analysis.card.addDetails', { fields: view.needs.map(f => t(`foodProfile.field.${f}`)).join(', ') })
                    : t('analysis.card.addTarget')}
            </Link>
        </p>
    );
}

function ChangeNote({ view, summary }: { view: NutrientView; summary: FoodSummary }) {
    const { t, locale } = useLocale();
    if (view.average === null) return null;
    if (view.previous.comparable && view.previous.change !== null) {
        return (
            <p className="text-xs text-ink-muted">
                {t('analysis.card.change', { change: formatChange(view.key, view.previous.change, locale), days: summary.range.days })}
            </p>
        );
    }
    return <p className="text-xs text-ink-subtle">{t(summary.comparison.nothingEarlier ? 'analysis.card.nothingEarlier' : 'analysis.card.notEnoughEarlier')}</p>;
}

function SummaryCards({ summary, self }: { summary: FoodSummary; self: boolean }) {
    const { t, locale } = useLocale();
    return (
        <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
            {MACROS.map(n => {
                const view = summary.nutrients[n];
                return (
                    <Card key={n} className="space-y-1.5 p-4">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold text-ink">{t(`analysis.nutrient.${n}`)}</h3>
                            <ConfidenceBadge confidence={view.confidence} />
                        </div>
                        {view.average !== null ? (
                            <>
                                <p className="text-2xl font-bold tabular-nums text-ink">
                                    {formatNutrient(n, view.average, locale)}
                                    <span className="ml-1 text-sm font-medium text-ink-muted">{t('analysis.card.perDay')}</span>
                                </p>
                                <p className="text-xs text-ink-muted">{plural(t, 'analysis.card.overDays', view.days)}</p>
                            </>
                        ) : (
                            <p className="text-sm text-ink-muted">
                                {view.tracked || view.days > 0
                                    ? t('analysis.card.notEnough', { days: view.days, needed: summary.minimum.average })
                                    : t('analysis.card.noValues')}
                            </p>
                        )}
                        <TargetNote view={view} summary={summary} self={self} />
                        <ChangeNote view={view} summary={summary} />
                    </Card>
                );
            })}
        </div>
    );
}

// ---------------------------------------------------------------------------
// 1. Nutrition overview
// ---------------------------------------------------------------------------

function NutrientTable({ summary, keys }: { summary: FoodSummary; keys: Nutrient[] }) {
    const { t, locale } = useLocale();
    const showTargets = summary.targets === 'shown';
    return (
        <div className="-mx-1 overflow-x-auto px-1">
            <table className="w-full min-w-[460px] text-left text-sm">
                <thead className="text-xs text-ink-muted">
                    <tr>
                        <th className="py-1.5 font-medium">{t('analysis.table.nutrient')}</th>
                        <th className="py-1.5 text-right font-medium">{t('analysis.table.average')}</th>
                        {showTargets && <th className="py-1.5 text-right font-medium">{t('analysis.table.target')}</th>}
                        {showTargets && <th className="py-1.5 text-right font-medium">{t('analysis.table.difference')}</th>}
                        {showTargets && <th className="py-1.5 text-right font-medium">%</th>}
                        <th className="py-1.5 text-right font-medium">{t('analysis.table.days')}</th>
                    </tr>
                </thead>
                <tbody className="tabular-nums text-ink">
                    {keys.map(n => {
                        const v = summary.nutrients[n];
                        const dash = <span className="text-ink-subtle">–</span>;
                        return (
                            <tr key={n} className="border-t border-line">
                                <td className="py-1.5">
                                    {t(`analysis.nutrient.${n}`)}
                                    {v.estimated && <span className="ml-1.5 text-[11px] text-ink-subtle">{t('analysis.estimate')}</span>}
                                </td>
                                <td className="py-1.5 text-right">
                                    {!v.tracked ? <span className="text-xs text-ink-subtle">{t('analysis.notTracked')}</span> : v.average !== null ? formatNutrient(n, v.average, locale) : dash}
                                </td>
                                {showTargets && (
                                    <td className="py-1.5 text-right">
                                        {v.target ? (
                                            <>
                                                {v.target.kind === 'limit' && <span className="mr-1 text-[11px] text-ink-subtle">{t('analysis.table.max')}</span>}
                                                {formatNutrient(n, v.target.value, locale)}
                                            </>
                                        ) : (
                                            dash
                                        )}
                                    </td>
                                )}
                                {showTargets && <td className="py-1.5 text-right">{v.difference !== null ? formatChange(n, v.difference, locale) : dash}</td>}
                                {showTargets && <td className="py-1.5 text-right">{v.percent !== null ? formatPercent(v.percent, locale) : dash}</td>}
                                <td className="py-1.5 text-right">{formatNumber(v.days, locale)}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

function OverviewSection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const totals = MACROS.filter(n => summary.nutrients[n].total !== null);
    return (
        <Section icon={<LayoutList size={18} />} title={t('analysis.section.overview.title')} description={t('analysis.section.overview.description')}>
            <NutrientTable summary={summary} keys={[...MACROS, ...ESTIMATED]} />
            {totals.length > 0 && (
                <p className="mt-3 text-xs text-ink-muted">
                    {t('analysis.section.overview.totals', { days: summary.coverage.days.eligible })}{' '}
                    {totals.map(n => `${t(`analysis.nutrient.${n}`)} ${formatNutrient(n, summary.nutrients[n].total as number, locale)}`).join(' · ')}
                </p>
            )}
            {summary.targets === 'under18' && <p className="mt-2 text-xs text-ink-muted">{t('analysis.under18')}</p>}
        </Section>
    );
}

// ---------------------------------------------------------------------------
// Shared pieces for the nutrient sections
// ---------------------------------------------------------------------------

function ByMeal({ summary, n, color }: { summary: FoodSummary; n: MacroKey; color: string }) {
    const { t, locale } = useLocale();
    const rows = SLOTS.map(slot => {
        const m = summary.byMeal[slot][n];
        return {
            key: slot,
            label: t(`analysis.slot.${slot}`),
            value: m?.value ?? null,
            display: m ? t('analysis.perMeal', { value: formatNutrient(n, m.value, locale), meals: m.meals }) : '–',
        };
    }).filter(r => r.key !== 'snack' || r.value !== null);
    if (rows.every(r => r.value === null)) return null;
    return (
        <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">{t('analysis.byMeal')}</h3>
            <BarRows rows={rows} color={color} />
        </div>
    );
}

function Contributors({ summary, n, color, title }: { summary: FoodSummary; n: Nutrient; color: string; title?: string }) {
    const { t, locale } = useLocale();
    const list = summary.contributors[n];
    if (!list?.length) return null;
    return (
        <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">{title ?? t('analysis.topDishes')}</h3>
            <BarRows
                color={color}
                max={100}
                rows={list.map((c, i) => ({
                    key: `${i}-${c.name}`,
                    label: c.name,
                    value: c.percent,
                    display: t('analysis.contribution', { value: formatNutrient(n, c.value, locale), percent: c.percent }),
                }))}
            />
        </div>
    );
}

function HighLow({ summary, n }: { summary: FoodSummary; n: MacroKey }) {
    const { t, locale } = useLocale();
    const hl = summary.highLow[n];
    if (!hl) return <p className="text-xs text-ink-subtle">{t('analysis.highLowNeeds', { needed: summary.minimum.highLow })}</p>;
    const list = (items: { date: string; value: number }[]) =>
        items.map(d => `${shortDate(d.date, locale)} ${formatNutrient(n, d.value, locale)}`).join(' · ');
    return (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
                <dt className="text-xs font-medium text-ink-muted">{t('analysis.highest')}</dt>
                <dd className="tabular-nums text-ink">{list(hl.highest)}</dd>
            </div>
            <div>
                <dt className="text-xs font-medium text-ink-muted">{t('analysis.lowest')}</dt>
                <dd className="tabular-nums text-ink">{list(hl.lowest)}</dd>
            </div>
        </dl>
    );
}

function Chart({ summary, n, color }: { summary: FoodSummary; n: MacroKey; color: string }) {
    const { t } = useLocale();
    const view = summary.nutrients[n];
    if (!view.tracked) return <p className="text-sm text-ink-muted">{t('analysis.card.noValues')}</p>;
    return (
        <DailyChart
            points={summary.series[n]}
            nutrient={n}
            target={view.target?.value ?? null}
            color={color}
            label={t(`analysis.nutrient.${n}`)}
            ariaLabel={t('analysis.chart.aria', { nutrient: t(`analysis.nutrient.${n}`) })}
        />
    );
}

// ---------------------------------------------------------------------------
// 2. Protein, 3. Calories
// ---------------------------------------------------------------------------

function ProteinSection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const pc = summary.proteinConsistency;
    const rich = summary.proteinRich;
    return (
        <Section icon={<Beef size={18} />} title={t('analysis.section.protein.title')} description={t('analysis.section.protein.description')}>
            <div className="space-y-5">
                <Chart summary={summary} n="protein_g" color={COLOR.protein} />
                <ul className="space-y-1 text-sm text-ink">
                    {pc && <li>{t('analysis.section.protein.consistency', { reached: pc.reached, days: pc.days, percent: pc.percent })}</li>}
                    {rich.meals > 0 && (
                        <li>
                            {t('analysis.section.protein.rich', { count: rich.count, meals: rich.meals, threshold: formatNumber(rich.threshold, locale) })}
                            {rich.perWeek !== null && ` ${t('analysis.section.protein.perWeek', { perWeek: formatNumber(rich.perWeek, locale, 1) })}`}
                        </li>
                    )}
                </ul>
                <ByMeal summary={summary} n="protein_g" color={COLOR.protein} />
                <Contributors summary={summary} n="protein_g" color={COLOR.protein} />
                <HighLow summary={summary} n="protein_g" />
            </div>
        </Section>
    );
}

function CaloriesSection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const weeks = summary.weekly.kcal.filter(w => w.days > 0);
    return (
        <Section icon={<Flame size={18} />} title={t('analysis.section.calories.title')} description={t('analysis.section.calories.description')}>
            <div className="space-y-5">
                <Chart summary={summary} n="kcal" color={COLOR.kcal} />
                <ByMeal summary={summary} n="kcal" color={COLOR.kcal} />
                <Contributors summary={summary} n="kcal" color={COLOR.kcal} />
                {weeks.length > 1 && (
                    <div>
                        <h3 className="mb-2 text-sm font-semibold text-ink">{t('analysis.section.calories.weekly')}</h3>
                        <BarRows
                            color={COLOR.kcal}
                            rows={weeks.map(w => ({
                                key: w.week,
                                label: t('analysis.weekOf', { date: shortDate(w.week, locale) }),
                                value: w.value,
                                display: w.value === null ? '–' : `${formatNutrient('kcal', w.value, locale)} · ${plural(t, 'analysis.card.overDays', w.days)}`,
                            }))}
                        />
                    </div>
                )}
                <HighLow summary={summary} n="kcal" />
            </div>
        </Section>
    );
}

// ---------------------------------------------------------------------------
// 4. Macro distribution
// ---------------------------------------------------------------------------

function MacroSection({ summary }: { summary: FoodSummary }) {
    const { t } = useLocale();
    const split = summary.macroSplit;
    const parts = (s: { protein: number; carbs: number; fat: number }) => [
        { key: 'protein', label: t('analysis.nutrient.protein_g'), percent: s.protein, color: COLOR.protein },
        { key: 'carbs', label: t('analysis.nutrient.carbs_g'), percent: s.carbs, color: COLOR.carbs },
        { key: 'fat', label: t('analysis.nutrient.fat_g'), percent: s.fat, color: COLOR.fat },
    ];
    return (
        <Section icon={<PieChart size={18} />} title={t('analysis.section.macros.title')} description={t('analysis.section.macros.description')}>
            {!split ? (
                <p className="text-sm text-ink-muted">{t('analysis.section.macros.notEnough', { needed: summary.minimum.average })}</p>
            ) : (
                <div className="space-y-4">
                    <SplitBar label={plural(t, 'analysis.section.macros.actual', split.days)} parts={parts(split.actual)} />
                    {split.target && <SplitBar label={t('analysis.section.macros.target')} parts={parts(split.target)} />}
                    <div className="grid gap-5 sm:grid-cols-2">
                        <Contributors summary={summary} n="carbs_g" color={COLOR.carbs} title={t('analysis.section.macros.topCarbs')} />
                        <Contributors summary={summary} n="fat_g" color={COLOR.fat} title={t('analysis.section.macros.topFat')} />
                    </div>
                </div>
            )}
        </Section>
    );
}

// ---------------------------------------------------------------------------
// 5. Fiber and micronutrients
// ---------------------------------------------------------------------------

function FiberMicroSection({ summary }: { summary: FoodSummary }) {
    const { t } = useLocale();
    const tracked = MICROS.some(n => summary.nutrients[n].tracked);
    return (
        <Section icon={<Leaf size={18} />} title={t('analysis.section.fiber.title')} description={t('analysis.section.fiber.description')}>
            <div className="space-y-5">
                <Chart summary={summary} n="fiber_g" color={COLOR.fiber} />
                <Contributors summary={summary} n="fiber_g" color={COLOR.fiber} />
                <div>
                    <h3 className="text-sm font-semibold text-ink">{t('analysis.section.fiber.micros')}</h3>
                    <p className="mb-2 mt-0.5 text-xs text-ink-muted">{t(tracked ? 'analysis.section.fiber.estimates' : 'analysis.section.fiber.notTracked')}</p>
                    {tracked && <NutrientTable summary={summary} keys={MICROS} />}
                </div>
            </div>
        </Section>
    );
}

// ---------------------------------------------------------------------------
// 6. Food quality
// ---------------------------------------------------------------------------

function QualitySection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const q = summary.quality;
    const p = summary.patterns;
    return (
        <Section icon={<Salad size={18} />} title={t('analysis.section.quality.title')} description={t('analysis.section.quality.description')}>
            {!q || q.score === null ? (
                <p className="text-sm text-ink-muted">{t('analysis.section.quality.none')}</p>
            ) : (
                <div className="space-y-5">
                    <div className="flex flex-wrap items-end gap-3">
                        <p className="text-4xl font-bold tabular-nums text-ink">
                            {formatNumber(q.score, locale)}
                            <span className="text-lg font-semibold text-ink-muted">/100</span>
                        </p>
                        <div className="pb-1 text-xs text-ink-muted">
                            <p>{t('analysis.section.quality.scored', { scored: q.scored, eaten: q.eaten })}</p>
                            <ConfidenceBadge confidence={q.confidence} />
                        </div>
                    </div>
                    <BarRows
                        max={100}
                        rows={SCORE_PART_KEYS.map(k => ({
                            key: k,
                            label: t(`analysis.section.quality.part.${k}`),
                            value: q.parts[k].percent,
                            display: t('analysis.section.quality.partMeals', { meals: q.parts[k].meals, scored: q.scored }),
                        }))}
                    />
                    <p className="text-sm text-ink">
                        {NOTED_GROUPS.filter(g => g !== 'salty')
                            .map(g => t(`analysis.section.quality.noted.${g}`, { count: q.noted[g] }))
                            .join(' · ')}
                    </p>
                    {q.lowest.length > 0 && (
                        <div>
                            <h3 className="mb-1 text-sm font-semibold text-ink">{t('analysis.section.quality.lowest')}</h3>
                            <ul className="space-y-0.5 text-sm text-ink">
                                {q.lowest.map(d => (
                                    <li key={d.name} className="flex justify-between gap-3">
                                        <span className="truncate">{d.name}</span>
                                        <span className="shrink-0 tabular-nums text-ink-muted">
                                            {formatNumber(d.score, locale)}/100 · {plural(t, 'analysis.times', d.count)}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {p.variety !== null && (
                        <p className="text-sm text-ink">
                            {t('analysis.section.quality.variety', { distinct: p.distinctDishes, meals: p.eatenWithDish, percent: p.variety, repeated: p.repeatedDishes })}
                        </p>
                    )}
                    <details className="text-sm">
                        <summary className="cursor-pointer font-semibold text-accent-strong">{t('analysis.section.quality.how')}</summary>
                        <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-muted">
                            {SCORE_PART_KEYS.map(k => (
                                <li key={k}>{t(`analysis.section.quality.rule.${k}`, { points: SCORE_PARTS[k] })}</li>
                            ))}
                            <li>{t('analysis.section.quality.rule.notes')}</li>
                        </ul>
                    </details>
                </div>
            )}
        </Section>
    );
}

// ---------------------------------------------------------------------------
// 7. Eating patterns
// ---------------------------------------------------------------------------

function PatternsSection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const p = summary.patterns;
    const ww = p.weekdayWeekend;
    const times = SLOTS.filter(s => p.mealTimes[s]);
    const item = (label: string, children: ReactNode) => (
        <div>
            <dt className="text-xs font-medium text-ink-muted">{label}</dt>
            <dd className="mt-0.5 text-sm text-ink">{children}</dd>
        </div>
    );
    const amount = (n: 'kcal' | 'protein_g', v: number | null) => (v === null ? '–' : formatNutrient(n, v, locale));
    return (
        <Section icon={<Repeat size={18} />} title={t('analysis.section.patterns.title')} description={t('analysis.section.patterns.description')}>
            <dl className="grid gap-4 sm:grid-cols-2">
                {item(
                    t('analysis.section.patterns.mostEaten'),
                    p.topDishes.length ? p.topDishes.map(d => `${d.name} × ${d.count}`).join(' · ') : t('analysis.section.patterns.noRepeats'),
                )}
                {p.rareDishes.length > 0 && item(t('analysis.section.patterns.rare'), p.rareDishes.join(' · '))}
                {p.variety !== null &&
                    item(
                        t('analysis.section.patterns.variety'),
                        t('analysis.section.patterns.varietyText', { distinct: p.distinctDishes, meals: p.eatenWithDish, percent: p.variety, repeated: p.repeatedDishes }),
                    )}
                {p.breakfastSkip.total > 0 &&
                    item(
                        t('analysis.section.patterns.breakfast'),
                        t('analysis.section.patterns.breakfastText', { skipped: p.breakfastSkip.skipped, total: p.breakfastSkip.total, percent: p.breakfastSkip.percent ?? 0 }),
                    )}
                {p.skipRate.total > 0 &&
                    item(
                        t('analysis.section.patterns.skipped'),
                        t('analysis.section.patterns.skippedText', { skipped: p.skipRate.skipped, total: p.skipRate.total, percent: p.skipRate.percent ?? 0 }),
                    )}
                {item(
                    t('analysis.section.patterns.weekdayWeekend'),
                    ww.enough ? (
                        <span className="tabular-nums">
                            {t('analysis.section.patterns.weekdays', { kcal: amount('kcal', ww.weekday.kcal), protein: amount('protein_g', ww.weekday.protein_g), days: ww.weekday.days })}
                            <br />
                            {t('analysis.section.patterns.weekends', { kcal: amount('kcal', ww.weekend.kcal), protein: amount('protein_g', ww.weekend.protein_g), days: ww.weekend.days })}
                        </span>
                    ) : (
                        <span className="text-ink-muted">{t('analysis.section.patterns.weekNeeds', { needed: summary.minimum.weekPart })}</span>
                    ),
                )}
                {p.snacks.length > 0 && item(t('analysis.section.patterns.snacks'), p.snacks.map(s => `${s.name} × ${s.count}`).join(' · '))}
                {times.length > 0 &&
                    item(
                        t('analysis.section.patterns.times'),
                        times.map(s => t('analysis.section.patterns.time', { meal: t(`analysis.slot.${s}`), time: p.mealTimes[s]!.median, count: p.mealTimes[s]!.count })).join(' · '),
                    )}
            </dl>
        </Section>
    );
}

// ---------------------------------------------------------------------------
// 8. Historical comparison
// ---------------------------------------------------------------------------

function ComparisonSection({ summary }: { summary: FoodSummary }) {
    const { t, locale } = useLocale();
    const cmp = summary.comparison;
    const dash = <span className="text-ink-subtle">–</span>;
    const showTargets = summary.targets === 'shown';
    return (
        <Section
            icon={<History size={18} />}
            title={t('analysis.section.comparison.title')}
            description={t('analysis.section.comparison.description', { range: rangeText(summary.previousRange, t, locale) })}
        >
            {cmp.nothingEarlier ? (
                <p className="text-sm text-ink-muted">{t('analysis.card.nothingEarlier')}</p>
            ) : (
                <div className="space-y-4">
                    <div className="-mx-1 overflow-x-auto px-1">
                        <table className="w-full min-w-[420px] text-left text-sm">
                            <thead className="text-xs text-ink-muted">
                                <tr>
                                    <th className="py-1.5 font-medium">{t('analysis.table.nutrient')}</th>
                                    <th className="py-1.5 text-right font-medium">{t('analysis.section.comparison.before')}</th>
                                    <th className="py-1.5 text-right font-medium">{t('analysis.section.comparison.now')}</th>
                                    <th className="py-1.5 text-right font-medium">{t('analysis.section.comparison.change')}</th>
                                    {showTargets && <th className="py-1.5 text-right font-medium">{t('analysis.section.comparison.ofTarget')}</th>}
                                </tr>
                            </thead>
                            <tbody className="tabular-nums text-ink">
                                {MACROS.map(n => {
                                    const v = summary.nutrients[n];
                                    const comparable = v.previous.comparable;
                                    return (
                                        <tr key={n} className="border-t border-line">
                                            <td className="py-1.5">{t(`analysis.nutrient.${n}`)}</td>
                                            <td className="py-1.5 text-right">{comparable && v.previous.average !== null ? formatNutrient(n, v.previous.average, locale) : dash}</td>
                                            <td className="py-1.5 text-right">{v.average !== null ? formatNutrient(n, v.average, locale) : dash}</td>
                                            <td className={cn('py-1.5 text-right', !comparable && 'text-ink-subtle')}>
                                                {comparable && v.previous.change !== null ? formatChange(n, v.previous.change, locale) : '–'}
                                            </td>
                                            {showTargets && (
                                                <td className="py-1.5 text-right">
                                                    {v.previous.percent !== null && v.percent !== null
                                                        ? `${formatPercent(v.previous.percent, locale)} → ${formatPercent(v.percent, locale)}`
                                                        : dash}
                                                </td>
                                            )}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <ul className="space-y-1 text-sm text-ink">
                        {cmp.variety.current !== null && cmp.variety.previous !== null && (
                            <li>{t('analysis.section.comparison.variety', { before: cmp.variety.previous, now: cmp.variety.current })}</li>
                        )}
                        {cmp.skipRate.current !== null && cmp.skipRate.previous !== null && (
                            <li>{t('analysis.section.comparison.skipRate', { before: cmp.skipRate.previous, now: cmp.skipRate.current })}</li>
                        )}
                    </ul>
                    <p className="text-xs text-ink-subtle">{t('analysis.section.comparison.note', { needed: summary.minimum.comparison })}</p>
                </div>
            )}
        </Section>
    );
}
