/**
 * The analysis summary: one object holding everything the analysis screen
 * draws and the AI may read, with numbers rounded the way the screen shows
 * them. The screen calculates nothing.
 *
 * `values` flattens every number shown into a stable key (avg.protein_g,
 * days.complete, ...). The AI cites keys as evidence, and the insight check
 * accepts a number in its text only when it matches a value. A key is only
 * present when its figure reached its minimum data, so citing a key proves
 * the figure is on screen. `confidence` holds the confidence behind each
 * nutrient-based key.
 *
 * Rounding: kcal to the nearest 10, grams and milligrams to whole numbers,
 * micrograms to one decimal, percentages to whole numbers. Sums stay
 * unrounded until here.
 *
 * Type-only imports, so `node --test` can load this file directly
 * (tests/analysis.test.mjs). The server passes in the computed results.
 */

import type { Comparison, Confidence, Coverage, Nutrient, PeriodResult, SeriesPoint, Slot } from './nutrition';
import type { Exclusions, Range } from './period';
import type { NotedGroup, QualityResult, ScorePart } from './foodGroups';
import type { ProfileField, Targets } from './targets';

/** MACROS in nutrition.ts: these modules don't import each other at runtime. */
const MACRO_KEYS = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;
export type MacroKey = (typeof MACRO_KEYS)[number];
const SLOT_KEYS: readonly Slot[] = ['breakfast', 'lunch', 'dinner', 'snack'];

export interface Minimum {
    average: number;
    highLow: number;
    weekPart: number;
    comparison: number;
    insights: number;
    mealTimes: number;
}

export interface TargetView {
    value: number;
    source: 'typed' | 'worked_out';
    kind: 'aim' | 'limit';
    approximate: boolean;
}

export interface NutrientView {
    key: Nutrient;
    /** Micronutrients and sugar: reviewed AI estimates per master-menu dish. */
    estimated: boolean;
    /** At least one eaten meal has this value. */
    tracked: boolean;
    /** Daily average, rounded; null below the minimum. */
    average: number | null;
    /** Days with a known total: the average's denominator. */
    days: number;
    /** All known intake in the period, rounded. Never compared with a target. */
    total: number | null;
    confidence: Confidence | null;
    coverage: { known: number; eaten: number };
    /** Null without one: no target for this nutrient, a missing input, under 18, or someone else's analysis. */
    target: TargetView | null;
    /** Profile fields that would give a target. */
    needs: ProfileField[];
    /** average − target, and average as a percentage of the target. */
    difference: number | null;
    percent: number | null;
    previous: {
        average: number | null;
        days: number;
        /** Against today's target, so the percentages line up. */
        percent: number | null;
        change: number | null;
        comparable: boolean;
    };
}

export interface SeriesView {
    date: string;
    value: number | null;
    status: SeriesPoint['status'];
}

export interface WeekView {
    week: string;
    value: number | null;
    days: number;
}

export interface DayValueView {
    date: string;
    value: number;
}

export interface Split {
    protein: number;
    carbs: number;
    fat: number;
}

export interface PatternsView {
    /** Eaten at least twice, most eaten first (up to 5). */
    topDishes: { name: string; count: number }[];
    /** Eaten once (up to 5). */
    rareDishes: string[];
    /** Dishes eaten more than once. */
    repeatedDishes: number;
    distinctDishes: number;
    eatenWithDish: number;
    /** Different dishes ÷ eaten meals, as a percentage. */
    variety: number | null;
    snacks: { name: string; count: number }[];
    breakfastSkip: { skipped: number; total: number; percent: number | null };
    skipRate: { skipped: number; total: number; percent: number | null };
    weekdayWeekend: {
        enough: boolean;
        weekday: { kcal: number | null; protein_g: number | null; days: number };
        weekend: { kcal: number | null; protein_g: number | null; days: number };
    };
    mealTimes: Partial<Record<Slot, { median: string; count: number }>>;
}

export interface QualityView {
    /** Whole number out of 100; null when no meal could be scored. */
    score: number | null;
    scored: number;
    eaten: number;
    unknown: number;
    parts: Record<ScorePart, { meals: number; percent: number | null }>;
    noted: Record<NotedGroup, number>;
    lowest: { name: string; score: number; count: number }[];
    confidence: Confidence;
}

export interface FoodSummary {
    range: Range;
    previousRange: Range;
    exclusions: Exclusions;
    minimum: Minimum;
    /** shown: the person's own targets; under18: intake only; hidden: someone else's analysis. */
    targets: 'shown' | 'under18' | 'hidden';
    coverage: Coverage & { basis: { fromPlan: number; corrected: number; skipped: number; unknown: number } };
    nutrients: Record<Nutrient, NutrientView>;
    series: Record<MacroKey, SeriesView[]>;
    weekly: Record<MacroKey, WeekView[]>;
    byMeal: Record<Slot, Partial<Record<MacroKey, { value: number; meals: number }>>>;
    contributors: Partial<Record<Nutrient, { name: string; value: number; percent: number }[]>>;
    highLow: Partial<Record<MacroKey, { highest: DayValueView[]; lowest: DayValueView[] }>>;
    proteinConsistency: { reached: number; days: number; percent: number } | null;
    proteinRich: { count: number; meals: number; threshold: number; perWeek: number | null };
    macroSplit: { days: number; actual: Split; target: Split | null } | null;
    patterns: PatternsView;
    comparison: { nothingEarlier: boolean; variety: { current: number | null; previous: number | null }; skipRate: { current: number | null; previous: number | null } };
    quality: QualityView | null;
    /** AI insights need `minimum.insights` days with a known calorie total. */
    insights: { ready: boolean; days: number; needed: number };
    values: Record<string, number>;
    confidence: Record<string, Confidence>;
}

/** A nutrient amount the way the screen shows it. */
export function roundNutrient(n: string, value: number): number {
    if (n === 'kcal') return Math.round(value / 10) * 10 || 0;
    if (n.endsWith('_mcg')) return Math.round(value * 10) / 10 || 0;
    return Math.round(value) || 0;
}

const percentOf = (part: number, whole: number) => Math.round((part / whole) * 100) || 0;
const ratioPercent = (r: { skipped: number; total: number }) => (r.total ? percentOf(r.skipped, r.total) : null);
const isMacro = (n: string): n is MacroKey => (MACRO_KEYS as readonly string[]).includes(n);

function lowest(list: (Confidence | null)[]): Confidence | null {
    if (list.some(c => c === null)) return null;
    return list.includes('low') ? 'low' : 'medium';
}

export interface SummaryInput {
    range: Range;
    previousRange: Range;
    exclusions: Exclusions;
    current: PeriodResult;
    previous: PeriodResult;
    comparison: Comparison;
    /** The person's targets; null for someone else's analysis. */
    targets: Targets | null;
    proteinConsistency: { reached: number; days: number } | null;
    quality: QualityResult | null;
    minimum: Minimum;
}

export function buildSummary(input: SummaryInput): FoodSummary {
    const { range, previousRange, exclusions, current, comparison, targets, minimum } = input;
    const values: Record<string, number> = {};
    const confidence: Record<string, Confidence> = {};
    const put = (key: string, value: number | null | undefined, conf?: Confidence | null) => {
        if (value === null || value === undefined || !Number.isFinite(value)) return;
        values[key] = value;
        if (conf) confidence[key] = conf;
    };

    const view: FoodSummary['targets'] = targets === null ? 'hidden' : targets.under18 ? 'under18' : 'shown';
    const cov = current.coverage;

    // Coverage
    put('period.days', range.days);
    put('days.selected', cov.days.selected);
    put('days.excluded', cov.days.excluded);
    put('days.before_join', cov.days.beforeJoin);
    put('days.eligible', cov.days.eligible);
    put('days.complete', cov.days.complete);
    put('days.incomplete', cov.days.incomplete);
    put('days.all_skipped', cov.days.allSkipped);
    const basis = {
        fromPlan: cov.meals.fromPlan,
        corrected: cov.meals.ate + cov.meals.half + cov.meals.elsewhere,
        skipped: cov.meals.skipped,
        unknown: cov.meals.unknown,
    };
    put('meals.total', cov.meals.total);
    put('meals.from_plan', basis.fromPlan);
    put('meals.corrected', basis.corrected);
    put('meals.skipped', basis.skipped);
    put('meals.unknown', basis.unknown);
    put('meals.ate', cov.meals.ate);
    put('meals.half', cov.meals.half);
    put('meals.elsewhere', cov.meals.elsewhere);
    put('snacks.count', cov.snacks.count);

    // Nutrients
    const nutrients = {} as Record<Nutrient, NutrientView>;
    for (const n of Object.keys(current.averages) as Nutrient[]) {
        const avg = current.averages[n];
        const conf = current.confidence[n];
        const coverage = cov.nutrients[n];
        const tracked = coverage.known > 0;
        const average = avg.enough && avg.value !== null ? roundNutrient(n, avg.value) : null;
        const t = targets && !targets.under18 && n in targets.byKey ? targets.byKey[n as keyof Targets['byKey']] : null;
        const target: TargetView | null =
            t && t.value !== null && t.source !== 'missing'
                ? { value: t.value, source: t.source, kind: t.kind, approximate: t.approximate }
                : null;
        const c = comparison.averages[n];
        const comparable = c.enough && c.current.value !== null && c.previous.value !== null;
        const prevAverage = comparable ? roundNutrient(n, c.previous.value as number) : null;
        const total = current.totals[n];
        nutrients[n] = {
            key: n,
            estimated: !isMacro(n),
            tracked,
            average,
            days: avg.days,
            total: total === undefined ? null : roundNutrient(n, total),
            confidence: conf,
            coverage,
            target,
            needs: t && t.source === 'missing' ? t.needs : [],
            difference: average !== null && target ? roundNutrient(n, (avg.value as number) - target.value) : null,
            percent: average !== null && target ? percentOf(avg.value as number, target.value) : null,
            previous: {
                average: prevAverage,
                days: c.previous.days,
                percent: comparable && target ? percentOf(c.previous.value as number, target.value) : null,
                change: comparable && c.change !== null ? roundNutrient(n, c.change) : null,
                comparable,
            },
        };
        const row = nutrients[n];
        put(`avg_days.${n}`, avg.days);
        put(`known.${n}`, coverage.known);
        put(`avg.${n}`, row.average, conf);
        put(`target.${n}`, target?.value);
        put(`diff.${n}`, row.difference, conf);
        put(`pct.${n}`, row.percent, conf);
        put(`total.${n}`, row.total, conf);
        put(`prev.avg.${n}`, row.previous.average, conf);
        put(`prev.pct.${n}`, row.previous.percent, conf);
        put(`change.${n}`, row.previous.change, conf);
    }
    put('eaten.meals', cov.nutrients.kcal.eaten);

    // Charts and splits (macros)
    const series = {} as FoodSummary['series'];
    const weekly = {} as FoodSummary['weekly'];
    const highLow: FoodSummary['highLow'] = {};
    for (const n of MACRO_KEYS) {
        const conf = current.confidence[n];
        series[n] = current.daily[n].map(p => ({ date: p.date, value: p.value === null ? null : roundNutrient(n, p.value), status: p.status }));
        weekly[n] = current.weekly[n].map(w => ({ week: w.week, value: w.value === null ? null : roundNutrient(n, w.value), days: w.days }));
        weekly[n].forEach((w, i) => w.days > 0 && put(`week.${n}.${i + 1}`, w.value, conf));
        const hl = current.highLow[n];
        if (hl) {
            const round = (list: { date: string; value: number }[]) => list.map(d => ({ date: d.date, value: roundNutrient(n, d.value) }));
            highLow[n] = { highest: round(hl.highest), lowest: round(hl.lowest) };
            highLow[n]!.highest.forEach((d, i) => put(`high.${n}.${i + 1}`, d.value, conf));
            highLow[n]!.lowest.forEach((d, i) => put(`low.${n}.${i + 1}`, d.value, conf));
        }
    }

    const byMeal = {} as FoodSummary['byMeal'];
    for (const slot of SLOT_KEYS) {
        byMeal[slot] = {};
        for (const n of MACRO_KEYS) {
            const m = current.mealAverages[slot][n];
            if (!m) continue;
            byMeal[slot][n] = { value: roundNutrient(n, m.value), meals: m.meals };
            put(`meal.${slot}.${n}`, byMeal[slot][n]!.value, current.confidence[n]);
            put(`meal_count.${slot}.${n}`, m.meals);
        }
    }

    const contributors: FoodSummary['contributors'] = {};
    for (const n of Object.keys(current.contributors) as Nutrient[]) {
        const list = current.contributors[n];
        if (!list?.length) continue;
        contributors[n] = list.map(c => ({ name: c.name, value: roundNutrient(n, c.total), percent: percentOf(c.share, 1) }));
        contributors[n]!.forEach((c, i) => {
            put(`top.${n}.${i + 1}`, c.value, current.confidence[n]);
            put(`top_pct.${n}.${i + 1}`, c.percent, current.confidence[n]);
        });
    }

    // Protein
    const proteinTarget = nutrients.protein_g.target?.value ?? null;
    const pc = proteinTarget && input.proteinConsistency && input.proteinConsistency.days >= minimum.average ? input.proteinConsistency : null;
    const proteinConsistency = pc ? { ...pc, percent: percentOf(pc.reached, pc.days) } : null;
    if (proteinConsistency) {
        const conf = current.confidence.protein_g;
        put('consistency.protein_pct', proteinConsistency.percent, conf);
        put('consistency.protein_reached', proteinConsistency.reached, conf);
        put('consistency.protein_days', proteinConsistency.days, conf);
    }
    const rich = current.patterns.proteinRich;
    const perWeek = cov.days.eligible >= 7 && rich.meals > 0 ? Math.round(((rich.count * 7) / cov.days.eligible) * 10) / 10 : null;
    const proteinRich = { count: rich.count, meals: rich.meals, threshold: rich.threshold, perWeek };
    if (rich.meals > 0) {
        put('protein_rich.count', rich.count, current.confidence.protein_g);
        put('protein_rich.meals', rich.meals);
        put('protein_rich.threshold', rich.threshold);
        put('protein_rich.per_week', perWeek, current.confidence.protein_g);
    }

    // Macro split
    let macroSplit: FoodSummary['macroSplit'] = null;
    if (current.macroSplit) {
        const s = current.macroSplit;
        const actual = { protein: percentOf(s.protein, 1), carbs: percentOf(s.carbs, 1), fat: percentOf(s.fat, 1) };
        const tp = nutrients.protein_g.target?.value;
        const tc = nutrients.carbs_g.target?.value;
        const tf = nutrients.fat_g.target?.value;
        let target: Split | null = null;
        if (tp && tc && tf) {
            const energy = tp * 4 + tc * 4 + tf * 9;
            target = { protein: percentOf(tp * 4, energy), carbs: percentOf(tc * 4, energy), fat: percentOf(tf * 9, energy) };
        }
        macroSplit = { days: s.days, actual, target };
        const conf = lowest([current.confidence.protein_g, current.confidence.carbs_g, current.confidence.fat_g]);
        put('split.days', s.days);
        put('split.protein_pct', actual.protein, conf);
        put('split.carbs_pct', actual.carbs, conf);
        put('split.fat_pct', actual.fat, conf);
        if (target) {
            put('split_target.protein_pct', target.protein);
            put('split_target.carbs_pct', target.carbs);
            put('split_target.fat_pct', target.fat);
        }
    }

    // Patterns
    const p = current.patterns;
    const wd = p.weekdayWeekend;
    const part = (a: { kcal: { value: number | null; days: number }; protein_g: { value: number | null; days: number } }) => ({
        kcal: wd.enough && a.kcal.value !== null ? roundNutrient('kcal', a.kcal.value) : null,
        protein_g: wd.enough && a.protein_g.value !== null && a.protein_g.days >= minimum.weekPart ? roundNutrient('protein_g', a.protein_g.value) : null,
        days: a.kcal.days,
    });
    const patterns: PatternsView = {
        topDishes: p.dishes.filter(d => d.count >= 2).slice(0, 5),
        rareDishes: p.dishes.filter(d => d.count === 1).slice(0, 5).map(d => d.name),
        repeatedDishes: p.dishes.filter(d => d.count >= 2).length,
        distinctDishes: p.distinctDishes,
        eatenWithDish: p.eatenWithDish,
        variety: p.variety === null ? null : percentOf(p.variety, 1),
        snacks: p.snacks.slice(0, 5),
        breakfastSkip: { ...p.breakfastSkip, percent: ratioPercent(p.breakfastSkip) },
        skipRate: { ...p.skipRate, percent: ratioPercent(p.skipRate) },
        weekdayWeekend: { enough: wd.enough, weekday: part(wd.weekday), weekend: part(wd.weekend) },
        mealTimes: p.mealTimes,
    };
    patterns.topDishes.forEach((d, i) => put(`dish.${i + 1}.count`, d.count));
    patterns.snacks.forEach((d, i) => put(`snack.${i + 1}.count`, d.count));
    put('variety.pct', patterns.variety);
    put('variety.dishes', patterns.distinctDishes);
    put('variety.meals', patterns.eatenWithDish);
    put('variety.repeated', patterns.repeatedDishes);
    put('breakfast_skip.pct', patterns.breakfastSkip.percent);
    put('breakfast_skip.skipped', patterns.breakfastSkip.skipped);
    put('breakfast_skip.total', patterns.breakfastSkip.total);
    put('skip_rate.pct', patterns.skipRate.percent);
    if (wd.enough) {
        put('weekday.kcal', patterns.weekdayWeekend.weekday.kcal, current.confidence.kcal);
        put('weekend.kcal', patterns.weekdayWeekend.weekend.kcal, current.confidence.kcal);
        put('weekday.protein_g', patterns.weekdayWeekend.weekday.protein_g, current.confidence.protein_g);
        put('weekend.protein_g', patterns.weekdayWeekend.weekend.protein_g, current.confidence.protein_g);
        put('weekday.days', patterns.weekdayWeekend.weekday.days);
        put('weekend.days', patterns.weekdayWeekend.weekend.days);
    }

    // Comparison
    const cmp = {
        nothingEarlier: comparison.nothingEarlier,
        variety: {
            current: comparison.variety.current === null ? null : percentOf(comparison.variety.current, 1),
            previous: comparison.variety.previous === null ? null : percentOf(comparison.variety.previous, 1),
        },
        skipRate: {
            current: comparison.skipRate.current === null ? null : percentOf(comparison.skipRate.current, 1),
            previous: comparison.skipRate.previous === null ? null : percentOf(comparison.skipRate.previous, 1),
        },
    };
    if (!cmp.nothingEarlier) {
        put('prev.variety.pct', cmp.variety.previous);
        put('prev.skip_rate.pct', cmp.skipRate.previous);
        put('prev.days.eligible', input.previous.coverage.days.eligible);
    }

    // Food quality
    let quality: QualityView | null = null;
    if (input.quality && input.quality.eaten > 0) {
        const q = input.quality;
        const conf: Confidence = q.scored >= 7 && q.scored / q.eaten >= 0.7 ? 'medium' : 'low';
        const parts = Object.fromEntries(
            (Object.keys(q.parts) as ScorePart[]).map(k => [k, { meals: q.parts[k], percent: q.scored ? percentOf(q.parts[k], q.scored) : null }]),
        ) as QualityView['parts'];
        quality = {
            score: q.score === null ? null : Math.round(q.score),
            scored: q.scored,
            eaten: q.eaten,
            unknown: q.unknown,
            parts,
            noted: q.noted,
            lowest: q.lowest.map(d => ({ ...d, score: Math.round(d.score) })),
            confidence: conf,
        };
        put('quality.score', quality.score, conf);
        put('quality.scored', q.scored);
        put('quality.eaten', q.eaten);
        put('quality.unknown', q.unknown);
        for (const k of Object.keys(parts) as ScorePart[]) {
            put(`quality.${k}`, parts[k].meals, conf);
            put(`quality.${k}_pct`, parts[k].percent, conf);
        }
        for (const k of Object.keys(q.noted) as NotedGroup[]) put(`quality.noted.${k}`, q.noted[k]);
        quality.lowest.forEach((d, i) => put(`quality.lowest.${i + 1}`, d.score, conf));
    }

    return {
        range,
        previousRange,
        exclusions,
        minimum,
        targets: view,
        coverage: { ...cov, basis },
        nutrients,
        series,
        weekly,
        byMeal,
        contributors,
        highLow,
        proteinConsistency,
        proteinRich,
        macroSplit,
        patterns,
        comparison: cmp,
        quality,
        insights: { ready: nutrients.kcal.days >= minimum.insights, days: nutrients.kcal.days, needed: minimum.insights },
        values,
        confidence,
    };
}
