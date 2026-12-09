import { roundNutrient } from '@/lib/analysis/summary';

const INTL: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', or: 'or-IN' };
export const intlLocale = (locale: string) => INTL[locale] ?? 'en-IN';

export type Unit = 'kcal' | 'g' | 'mg' | 'mcg';

/** The unit in a nutrient key: kcal, protein_g, iron_mg, vitamin_b12_mcg. */
export function unitOf(key: string): Unit {
    if (key === 'kcal') return 'kcal';
    if (key.endsWith('_mcg')) return 'mcg';
    if (key.endsWith('_mg')) return 'mg';
    return 'g';
}

/** A number with Indian digit grouping (1,23,456). */
export function formatNumber(value: number, locale: string, digits = 0): string {
    return new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: digits, numberingSystem: 'latn' }).format(value);
}

/** A nutrient amount as the screen shows it: "1,510 kcal", "42 g", "2.4 mcg". */
export function formatNutrient(key: string, value: number, locale: string, withUnit = true): string {
    const n = formatNumber(roundNutrient(key, value), locale, unitOf(key) === 'mcg' ? 1 : 0);
    return withUnit ? `${n} ${unitOf(key)}` : n;
}

/** A signed change: "+120 kcal", "−8 g". */
export function formatChange(key: string, value: number, locale: string): string {
    const n = formatNutrient(key, Math.abs(value), locale);
    return value > 0 ? `+${n}` : value < 0 ? `−${n}` : n;
}

export const formatPercent = (value: number, locale: string) => `${formatNumber(value, locale)}%`;
