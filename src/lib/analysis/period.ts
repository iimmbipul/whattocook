/**
 * Analysis periods and left-out days (food analysis P1).
 *
 * "Last N days" is the N days ending yesterday: today joins once it's over.
 * A custom period runs up to 90 days and ends yesterday at the latest. The
 * previous period is the same number of days just before, with the same
 * left-out weekdays; left-out dates apply wherever they fall.
 *
 * Dates are India-time YYYY-MM-DD strings; the server decides what today is.
 *
 * Pure functions with no imports, so `node --test` can load this file
 * directly (tests/analysis.test.mjs).
 */

export const PERIOD_PRESETS = [7, 14, 30, 60, 90] as const;
export const MAX_PERIOD_DAYS = 90;
export const MAX_LEFT_OUT_DATES = 60;
/** Bumped whenever the calculation changes, so results worked out by older code are never served. */
export const ANALYSIS_VERSION = 1;

/** 0 = Sunday … 6 = Saturday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

export interface Range {
    from: string;
    to: string;
    /** Number of calendar days, both ends included. */
    days: number;
}

export interface Exclusions {
    weekdays: Weekday[];
    dates: string[];
}

/** Why a day does or doesn't count. */
export type DayStatus = 'eligible' | 'excluded' | 'before_join';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function isIsoDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(`${value}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Calendar arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function addDays(date: string, days: number): string {
    const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
    return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, both included (0 when `to` is before `from`). */
export function daysBetween(from: string, to: string): number {
    const diff = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
    return diff < 0 ? 0 : diff + 1;
}

export const weekdayOf = (date: string): Weekday => new Date(`${date}T00:00:00Z`).getUTCDay() as Weekday;

/** Every date of the range, oldest first. */
export function datesOf(range: Range): string[] {
    return Array.from({ length: range.days }, (_, i) => addDays(range.from, i));
}

/**
 * The period asked for, checked against `today`: either `days` (one of the
 * presets) for the days ending yesterday, or `from` and `to` for a custom
 * range. Null when anything is off: a range in the future or including
 * today, a reversed range, or one longer than 90 days.
 */
export function analysisRange(input: unknown, today: string): Range | null {
    if (!isObject(input) || !isIsoDate(today)) return null;
    const yesterday = addDays(today, -1);
    const { days, from, to } = input;
    if (from === undefined && to === undefined) {
        if (typeof days !== 'number' || !(PERIOD_PRESETS as readonly number[]).includes(days)) return null;
        return { from: addDays(today, -days), to: yesterday, days };
    }
    if (!isIsoDate(from) || !isIsoDate(to) || from > to || to > yesterday) return null;
    const length = daysBetween(from, to);
    return length >= 1 && length <= MAX_PERIOD_DAYS ? { from, to, days: length } : null;
}

/** The same number of days just before. */
export function previousRange(range: Range): Range {
    return { from: addDays(range.from, -range.days), to: addDays(range.from, -1), days: range.days };
}

/** Left-out weekdays and dates from whatever was sent: unknown values are dropped, duplicates merged. */
export function parseExclusions(input: unknown): Exclusions {
    const raw = isObject(input) ? input : {};
    const weekdays = Array.isArray(raw.weekdays)
        ? [...new Set(raw.weekdays.filter((d): d is Weekday => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))].sort()
        : [];
    const dates = Array.isArray(raw.dates)
        ? [...new Set(raw.dates.filter(isIsoDate))].sort().slice(0, MAX_LEFT_OUT_DATES)
        : [];
    return { weekdays, dates };
}

/**
 * How a day counts: left out (a left-out weekday or date) first, then before
 * the person joined, otherwise eligible. Accounts without a join date count
 * every day.
 */
export function dayStatus(date: string, exclusions: Exclusions, joined?: string | null): DayStatus {
    if (exclusions.weekdays.includes(weekdayOf(date)) || exclusions.dates.includes(date)) return 'excluded';
    if (joined && date < joined) return 'before_join';
    return 'eligible';
}

/**
 * What a saved result depends on, as one canonical string (the server
 * hashes it). The person's `version` changes with every correction, skip,
 * snack and profile edit; `masterVersion` changes when master-menu values
 * are filled in. Nothing else goes in, so nothing else can split the cache.
 */
export function analysisKeySource({
    range,
    exclusions,
    version,
    masterVersion,
    analysisVersion = ANALYSIS_VERSION,
}: {
    range: Range;
    exclusions: Exclusions;
    version: number;
    masterVersion: string;
    analysisVersion?: number;
}): string {
    return JSON.stringify([
        analysisVersion,
        range.from,
        range.to,
        [...exclusions.weekdays].sort(),
        [...exclusions.dates].sort(),
        version,
        masterVersion,
    ]);
}
