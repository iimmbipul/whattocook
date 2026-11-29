/**
 * Platform (global admin) rules and analytics. Pure functions with no imports,
 * so they can be unit-tested with `node --test` and shared by server and client.
 *
 * Vocabulary
 * - A **sign-in** is a real authentication (Google or cook PIN). Renewing or
 *   restoring the session cookie is not a sign-in.
 * - A **visit** (shown as a "session") is a stretch of use: it starts when the
 *   app is opened (or right after a sign-in) and ends after VISIT_IDLE_TIMEOUT_MS
 *   without a heartbeat, or at sign-out. Its length is measured from heartbeats,
 *   so it is accurate to about one heartbeat interval.
 * - **Engagement** (highly active … dormant) comes from activity. It is separate
 *   from **account status** (active / suspended), which an admin sets.
 */

// ─── Devices ────────────────────────────────────────────────────────────────

export type DeviceType = 'mobile' | 'tablet' | 'desktop' | 'unknown';

export interface DeviceInfo {
    type: DeviceType;
    browser: string;
    os: string;
}

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
    [/Instagram/i, 'Instagram app'],
    [/FBAN|FBAV|FB_IAB/, 'Facebook app'],
    [/LinkedInApp/i, 'LinkedIn app'],
    [/EdgA?\/|EdgiOS\//, 'Edge'],
    [/OPR\/|Opera/, 'Opera'],
    [/SamsungBrowser\//, 'Samsung Internet'],
    [/CriOS\//, 'Chrome'],
    [/FxiOS\/|Firefox\//, 'Firefox'],
    [/; wv\)/, 'Android WebView'],
    [/Chrome\/|Chromium\//, 'Chrome'],
    [/Version\/[\d.]+.*Safari\//, 'Safari'],
    [/(iPhone|iPad|iPod).*AppleWebKit(?!.*Safari)/, 'iOS web app'],
];

/**
 * Coarse device, browser and OS from a User-Agent string, for usage reports.
 * Only these three labels are kept; the raw string is never stored.
 */
export function parseUserAgent(userAgent: string | null | undefined, mobileHint?: string | null): DeviceInfo {
    const ua = typeof userAgent === 'string' ? userAgent.slice(0, 512) : '';
    if (!ua) return { type: 'unknown', browser: 'Unknown', os: 'Unknown' };

    let os = 'Unknown';
    if (/iPhone|iPod/.test(ua)) os = 'iOS';
    else if (/iPad/.test(ua)) os = 'iPadOS';
    else if (/Android/.test(ua)) os = 'Android';
    else if (/Windows NT/.test(ua)) os = 'Windows';
    else if (/CrOS/.test(ua)) os = 'ChromeOS';
    else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
    else if (/Linux/.test(ua)) os = 'Linux';

    let type: DeviceType = 'desktop';
    if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) type = 'tablet';
    else if (/iPhone|iPod|Mobile|Android/.test(ua) || mobileHint === '?1') type = 'mobile';

    const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? 'Other';
    return { type, browser, os };
}

// ─── Visits (sessions) ──────────────────────────────────────────────────────

/** A visit ends after this long without a heartbeat. */
export const VISIT_IDLE_TIMEOUT_MS = 30 * 60_000;
/** The browser sends a heartbeat this often while the app is visible. */
export const HEARTBEAT_INTERVAL_MS = 3 * 60_000;
/** Heartbeats closer together than this don't write anything. */
export const HEARTBEAT_MIN_WRITE_MS = 60_000;
/** Someone counts as "online now" if their last heartbeat is this recent. */
export const ONLINE_WINDOW_MS = 5 * 60_000;
/** Visits, sign-in events and audit entries older than this are deleted. */
export const RETENTION_DAYS = 180;

export interface VisitState {
    uid: string;
    startedAt: number;
    lastSeenAt: number;
    endedAt?: number | null;
}

/**
 * What a heartbeat does with the visit in the browser's visit cookie:
 * - `extend`: same visit, record the time;
 * - `skip`: same visit, too soon to write again;
 * - `new`: start a new visit (none, someone else's, ended, or idle too long).
 */
export function visitDecision(visit: VisitState | null, uid: string, now: number): 'extend' | 'skip' | 'new' {
    if (!visit || visit.uid !== uid || visit.endedAt) return 'new';
    const idle = now - visit.lastSeenAt;
    if (idle < 0) return 'skip';
    if (idle > VISIT_IDLE_TIMEOUT_MS) return 'new';
    return idle < HEARTBEAT_MIN_WRITE_MS ? 'skip' : 'extend';
}

/** Length of a visit in whole seconds (ended visits stop at endedAt). */
export function visitDurationSec(visit: { startedAt: number; lastSeenAt: number; endedAt?: number | null }): number {
    const end = visit.endedAt ?? visit.lastSeenAt;
    return Math.max(0, Math.round((end - visit.startedAt) / 1000));
}

/** Whether a visit is still going: not ended, and a heartbeat within the idle timeout. */
export function visitOpen(visit: { lastSeenAt: number; endedAt?: number | null }, now: number): boolean {
    return !visit.endedAt && now - visit.lastSeenAt <= VISIT_IDLE_TIMEOUT_MS;
}

// ─── Account status ─────────────────────────────────────────────────────────

export type AccountStatus = 'active' | 'suspended';

export function cleanStatus(value: unknown): AccountStatus {
    return value === 'suspended' ? 'suspended' : 'active';
}

/** Why an account may not be used, or null. A suspended household blocks everyone in it. */
export function accessBlock(opts: { userStatus?: unknown; houseStatus?: unknown }): 'user_suspended' | 'house_suspended' | null {
    if (cleanStatus(opts.userStatus) === 'suspended') return 'user_suspended';
    if (cleanStatus(opts.houseStatus) === 'suspended') return 'house_suspended';
    return null;
}

// ─── Engagement ─────────────────────────────────────────────────────────────

export type Engagement = 'highly_active' | 'active' | 'occasional' | 'inactive' | 'dormant' | 'no_data';

export interface EngagementThresholds {
    /** Active on at least this many of the last 30 days → highly active. */
    highlyActiveDays: number;
    /** Active on at least this many of the last 30 days → active (fewer, but some → occasional). */
    activeDays: number;
    /** No activity for this many days → dormant (between 30 days and this → inactive). */
    dormantAfterDays: number;
}

export const DEFAULT_THRESHOLDS: EngagementThresholds = { highlyActiveDays: 12, activeDays: 4, dormantAfterDays: 90 };

/** Validated thresholds: whole numbers, highly active > active ≥ 1, dormant after 31–365 days. */
export function cleanThresholds(input: unknown): EngagementThresholds | null {
    if (!input || typeof input !== 'object') return null;
    const v = input as Record<string, unknown>;
    const int = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) ? x : Number.NaN);
    const highly = int(v.highlyActiveDays);
    const active = int(v.activeDays);
    const dormant = int(v.dormantAfterDays);
    if (!(active >= 1 && active <= 29 && highly > active && highly <= 30 && dormant >= 31 && dormant <= 365)) return null;
    return { highlyActiveDays: highly, activeDays: active, dormantAfterDays: dormant };
}

export const DAY_MS = 86_400_000;

/**
 * Engagement from the last activity and the number of distinct days with
 * activity in the last 30 days. `no_data` means nothing has been recorded
 * (for example, not used since tracking started) — it is not the same as dormant.
 */
export function classifyEngagement(
    stats: { lastActiveAt: number | null; activeDays30: number },
    now: number,
    thresholds: EngagementThresholds = DEFAULT_THRESHOLDS,
): Engagement {
    if (!stats.lastActiveAt) return 'no_data';
    const idleDays = (now - stats.lastActiveAt) / DAY_MS;
    if (idleDays > thresholds.dormantAfterDays) return 'dormant';
    if (idleDays > 30) return 'inactive';
    if (stats.activeDays30 >= thresholds.highlyActiveDays) return 'highly_active';
    if (stats.activeDays30 >= thresholds.activeDays) return 'active';
    return 'occasional';
}

export const ENGAGEMENT_ORDER: Engagement[] = ['highly_active', 'active', 'occasional', 'inactive', 'dormant', 'no_data'];

// ─── Dates and ranges ───────────────────────────────────────────────────────

export type RangePreset = 'today' | '7d' | '30d' | '90d' | 'custom';

export interface RangeInput {
    preset: RangePreset;
    /** YYYY-MM-DD, for `custom`. */
    from?: string;
    to?: string;
    /** The browser's `Date#getTimezoneOffset()` (IST is -330), so days match the reader's calendar. */
    tzOffsetMin?: number;
}

export interface ResolvedRange {
    start: number;
    end: number;
    days: number;
    tzOffsetMin: number;
    preset: RangePreset;
}

export function cleanTzOffset(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 840 ? value : 0;
}

/** Start of the local day containing `ms`, for a browser offset (minutes, as getTimezoneOffset). */
export function startOfLocalDay(ms: number, tzOffsetMin: number): number {
    const shifted = ms - tzOffsetMin * 60_000;
    return shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) + tzOffsetMin * 60_000;
}

/** YYYY-MM-DD of the local day containing `ms`. */
export function localDayKey(ms: number, tzOffsetMin: number): string {
    return new Date(ms - tzOffsetMin * 60_000).toISOString().slice(0, 10);
}

const MAX_RANGE_DAYS = 366;

/**
 * Today / last 7, 30 or 90 days (including today), or a custom range of whole
 * local days (at most a year, ending no later than today). Invalid custom
 * ranges fall back to the last 30 days.
 */
export function resolveRange(input: RangeInput | null | undefined, now: number): ResolvedRange {
    const tz = cleanTzOffset(input?.tzOffsetMin);
    const today = startOfLocalDay(now, tz);
    const lastDays = (n: number, preset: RangePreset): ResolvedRange =>
        ({ start: today - (n - 1) * DAY_MS, end: now, days: n, tzOffsetMin: tz, preset });
    switch (input?.preset) {
        case 'today': return lastDays(1, 'today');
        case '7d': return lastDays(7, '7d');
        case '90d': return lastDays(90, '90d');
        case 'custom': {
            const parse = (s: unknown) => {
                if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
                const ms = Date.parse(`${s}T00:00:00Z`);
                return Number.isFinite(ms) ? ms + tz * 60_000 : null;
            };
            const from = parse(input.from);
            const to = parse(input.to);
            if (from === null || to === null || from > to || to > today) return lastDays(30, '30d');
            const days = Math.round((to - from) / DAY_MS) + 1;
            if (days > MAX_RANGE_DAYS) return lastDays(30, '30d');
            return { start: from, end: Math.min(now, to + DAY_MS - 1), days, tzOffsetMin: tz, preset: 'custom' };
        }
        default: return lastDays(30, '30d');
    }
}

export interface Bucket {
    key: string;
    start: number;
    end: number;
}

/** Day buckets for ranges up to 31 days, week buckets (7-day steps from the start) beyond. */
export function bucketsFor(range: ResolvedRange): Bucket[] {
    const step = range.days <= 31 ? 1 : 7;
    const buckets: Bucket[] = [];
    for (let start = range.start; start <= range.end; start += step * DAY_MS) {
        const end = Math.min(range.end, start + step * DAY_MS - 1);
        buckets.push({ key: localDayKey(start, range.tzOffsetMin), start, end });
    }
    return buckets;
}

function bucketIndex(buckets: Bucket[], ms: number): number {
    for (let i = 0; i < buckets.length; i++) {
        if (ms >= buckets[i].start && ms <= buckets[i].end) return i;
    }
    return -1;
}

/** How many timestamps fall in each bucket. */
export function countSeries(times: number[], buckets: Bucket[]): number[] {
    const counts = buckets.map(() => 0);
    for (const t of times) {
        const i = bucketIndex(buckets, t);
        if (i >= 0) counts[i]++;
    }
    return counts;
}

/** Running total: how many timestamps are at or before the end of each bucket. */
export function cumulativeSeries(times: number[], buckets: Bucket[]): number[] {
    const sorted = [...times].sort((a, b) => a - b);
    let i = 0;
    return buckets.map(b => {
        while (i < sorted.length && sorted[i] <= b.end) i++;
        return i;
    });
}

// ─── Visit analytics ────────────────────────────────────────────────────────

export interface VisitRecord {
    id: string;
    uid: string;
    householdId: string;
    role: string;
    startedAt: number;
    lastSeenAt: number;
    endedAt?: number | null;
    endReason?: string | null;
    startedWithLogin?: boolean;
    method?: string | null;
    device: DeviceInfo;
}

/** A visit counts for a period if it was in use during it. */
export function visitOverlaps(v: VisitRecord, start: number, end: number): boolean {
    const last = v.endedAt ?? v.lastSeenAt;
    return v.startedAt <= end && last >= start;
}

export function uniqueUsers(visits: VisitRecord[], start: number, end: number): Set<string> {
    const users = new Set<string>();
    for (const v of visits) if (visitOverlaps(v, start, end)) users.add(v.uid);
    return users;
}

/** Daily, weekly and monthly active users (the last 1, 7 and 30 local days, including today). */
export function activeUserCounts(visits: VisitRecord[], now: number, tzOffsetMin: number): { dau: number; wau: number; mau: number } {
    const today = startOfLocalDay(now, tzOffsetMin);
    return {
        dau: uniqueUsers(visits, today, now).size,
        wau: uniqueUsers(visits, today - 6 * DAY_MS, now).size,
        mau: uniqueUsers(visits, today - 29 * DAY_MS, now).size,
    };
}

/** Distinct local days each user was active on within [start, end]. */
export function activeDaysByUser(visits: VisitRecord[], start: number, end: number, tzOffsetMin: number): Map<string, number> {
    const days = new Map<string, Set<string>>();
    for (const v of visits) {
        if (!visitOverlaps(v, start, end)) continue;
        const set = days.get(v.uid) ?? new Set<string>();
        const from = Math.max(v.startedAt, start);
        const to = Math.min(v.endedAt ?? v.lastSeenAt, end);
        for (let d = startOfLocalDay(from, tzOffsetMin); d <= to; d += DAY_MS) set.add(localDayKey(d, tzOffsetMin));
        days.set(v.uid, set);
    }
    return new Map([...days].map(([uid, set]) => [uid, set.size]));
}

/** Per bucket: visits started, and distinct users active. */
export function visitSeries(visits: VisitRecord[], buckets: Bucket[]): { sessions: number[]; users: number[] } {
    return {
        sessions: countSeries(visits.map(v => v.startedAt), buckets),
        users: buckets.map(b => uniqueUsers(visits, b.start, b.end).size),
    };
}

/**
 * Of the people active in the 7 days before the last 7, how many came back in
 * the last 7 days.
 */
export function weeklyRetention(visits: VisitRecord[], now: number, tzOffsetMin: number): { previous: number; returned: number; rate: number | null } {
    const today = startOfLocalDay(now, tzOffsetMin);
    const thisWeek = uniqueUsers(visits, today - 6 * DAY_MS, now);
    const lastWeek = uniqueUsers(visits, today - 13 * DAY_MS, today - 6 * DAY_MS - 1);
    let returned = 0;
    for (const uid of lastWeek) if (thisWeek.has(uid)) returned++;
    return { previous: lastWeek.size, returned, rate: lastWeek.size ? returned / lastWeek.size : null };
}

/** Active users in the range split by whether their first recorded activity was inside it. */
export function newVsReturning(
    visits: VisitRecord[],
    firstSeen: Map<string, number>,
    start: number,
    end: number,
): { newUsers: number; returning: number } {
    let newUsers = 0;
    let returning = 0;
    for (const uid of uniqueUsers(visits, start, end)) {
        const first = firstSeen.get(uid);
        if (first !== undefined && first >= start) newUsers++;
        else returning++;
    }
    return { newUsers, returning };
}

export function median(values: number[]): number | null {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export function average(values: number[]): number | null {
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}

/** Count by a label, largest first. */
export function tally<T>(items: T[], label: (item: T) => string): Array<{ label: string; count: number }> {
    const counts = new Map<string, number>();
    for (const item of items) {
        const key = label(item);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([l, count]) => ({ label: l, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// ─── Lists: search, filter, sort, paginate ──────────────────────────────────

export interface Page<T> {
    items: T[];
    page: number;
    pageSize: number;
    total: number;
    pages: number;
}

export function paginate<T>(items: T[], page: unknown, pageSize: unknown, maxPageSize = 100): Page<T> {
    const size = typeof pageSize === 'number' && Number.isInteger(pageSize) ? Math.min(maxPageSize, Math.max(1, pageSize)) : 20;
    const pages = Math.max(1, Math.ceil(items.length / size));
    const p = typeof page === 'number' && Number.isInteger(page) ? Math.min(pages, Math.max(1, page)) : 1;
    return { items: items.slice((p - 1) * size, p * size), page: p, pageSize: size, total: items.length, pages };
}

/** Case-insensitive match of every word in `query` against any of the fields. */
export function matchesQuery(query: unknown, fields: Array<string | null | undefined>): boolean {
    if (typeof query !== 'string' || !query.trim()) return true;
    const hay = fields.filter(Boolean).join(' ').toLowerCase();
    return query.toLowerCase().trim().split(/\s+/).slice(0, 8).every(word => hay.includes(word));
}

export type LastLoginFilter = 'any' | 'today' | '7d' | '30d' | 'over30' | 'over90' | 'never';

export function matchesLastLogin(filter: unknown, lastLoginAt: number | null, now: number, tzOffsetMin: number): boolean {
    const today = startOfLocalDay(now, tzOffsetMin);
    switch (filter) {
        case 'today': return !!lastLoginAt && lastLoginAt >= today;
        case '7d': return !!lastLoginAt && lastLoginAt >= today - 6 * DAY_MS;
        case '30d': return !!lastLoginAt && lastLoginAt >= today - 29 * DAY_MS;
        case 'over30': return !lastLoginAt || lastLoginAt < now - 30 * DAY_MS;
        case 'over90': return !lastLoginAt || lastLoginAt < now - 90 * DAY_MS;
        case 'never': return !lastLoginAt;
        default: return true;
    }
}

/** Compare for sorting: numbers (nulls last), then strings. */
export function compareValues(a: number | string | null | undefined, b: number | string | null | undefined, dir: 'asc' | 'desc'): number {
    const sign = dir === 'asc' ? 1 : -1;
    const aMissing = a === null || a === undefined || a === '';
    const bMissing = b === null || b === undefined || b === '';
    if (aMissing || bMissing) return aMissing === bMissing ? 0 : aMissing ? 1 : -1;
    if (typeof a === 'number' && typeof b === 'number') return (a - b) * sign;
    return String(a).localeCompare(String(b)) * sign;
}

// ─── CSV ────────────────────────────────────────────────────────────────────

/**
 * RFC 4180 CSV. Cells that a spreadsheet would run as a formula (starting with
 * = + - @ or a tab/return) are prefixed with an apostrophe.
 */
export function toCsv(rows: Array<Array<string | number | boolean | null | undefined>>): string {
    const cell = (value: string | number | boolean | null | undefined) => {
        if (value === null || value === undefined) return '';
        let s = String(value);
        if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ─── Audit ──────────────────────────────────────────────────────────────────

const SECRET_KEY = /pass|pin|token|secret|key|hash|auth|cookie|credential/i;

/**
 * The listed fields of a before/after pair, for the audit log. Fields whose
 * name looks secret are never copied, even if listed.
 */
export function auditChange(
    before: Record<string, unknown> | null | undefined,
    after: Record<string, unknown> | null | undefined,
    fields: string[],
): { before: Record<string, unknown>; after: Record<string, unknown> } {
    const pick = (source: Record<string, unknown> | null | undefined) => {
        const out: Record<string, unknown> = {};
        for (const f of fields) {
            if (SECRET_KEY.test(f) || !source || source[f] === undefined) continue;
            const v = source[f];
            out[f] = typeof v === 'string' ? v.slice(0, 300) : v;
        }
        return out;
    };
    return { before: pick(before), after: pick(after) };
}

/** A short reason typed by the admin: trimmed, single line, 3–300 characters. */
export function cleanReason(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const s = value.replace(/\s+/g, ' ').trim();
    return s.length >= 3 && s.length <= 300 ? s : null;
}

export function cleanEmail(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const s = value.trim().toLowerCase();
    return s.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

// ─── Announcements ──────────────────────────────────────────────────────────

export interface Announcement {
    id: string;
    text: string;
    tone: 'info' | 'warning';
    /** ms; hidden after this. */
    expiresAt: number | null;
}

export function cleanAnnouncement(input: unknown, now: number): Omit<Announcement, 'id'> | null {
    if (!input || typeof input !== 'object') return null;
    const v = input as Record<string, unknown>;
    if (typeof v.text !== 'string') return null;
    const text = v.text.replace(/\s+/g, ' ').trim();
    if (text.length < 3 || text.length > 280) return null;
    const tone = v.tone === 'warning' ? 'warning' : 'info';
    let expiresAt: number | null = null;
    if (v.expiresAt !== null && v.expiresAt !== undefined) {
        if (typeof v.expiresAt !== 'number' || !Number.isFinite(v.expiresAt) || v.expiresAt <= now || v.expiresAt > now + 366 * DAY_MS) return null;
        expiresAt = Math.round(v.expiresAt);
    }
    return { text, tone, expiresAt };
}

export function announcementLive(a: Announcement | null | undefined, now: number): boolean {
    return !!a && !!a.text && (a.expiresAt === null || a.expiresAt > now);
}
