import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DAY_MS,
    DEFAULT_THRESHOLDS,
    HEARTBEAT_MIN_WRITE_MS,
    VISIT_IDLE_TIMEOUT_MS,
    accessBlock,
    activeDaysByUser,
    activeUserCounts,
    announcementLive,
    auditChange,
    bucketsFor,
    classifyEngagement,
    cleanAnnouncement,
    cleanEmail,
    cleanReason,
    cleanThresholds,
    compareValues,
    countSeries,
    cumulativeSeries,
    localDayKey,
    matchesLastLogin,
    matchesQuery,
    median,
    newVsReturning,
    paginate,
    parseUserAgent,
    resolveRange,
    startOfLocalDay,
    tally,
    toCsv,
    visitDecision,
    visitDurationSec,
    visitOpen,
    weeklyRetention,
} from '../src/lib/platform/logic.ts';

const IST = -330; // Date#getTimezoneOffset() in India
// 2026-11-28 15:00 IST
const NOW = Date.parse('2026-11-28T09:30:00Z');

const visit = (uid, startedAt, lastSeenAt, extra = {}) => ({
    id: `${uid}-${startedAt}`, uid, householdId: extra.householdId ?? 'h1', role: 'member', startedAt, lastSeenAt,
    device: { type: 'mobile', browser: 'Chrome', os: 'Android' }, ...extra,
});

test('user agents become a coarse device, browser and OS', () => {
    assert.deepEqual(
        parseUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'),
        { type: 'mobile', browser: 'Chrome', os: 'Android' },
    );
    assert.deepEqual(
        parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'),
        { type: 'mobile', browser: 'Safari', os: 'iOS' },
    );
    assert.deepEqual(
        parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'),
        { type: 'desktop', browser: 'Edge', os: 'Windows' },
    );
    assert.equal(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148').browser, 'iOS web app');
    assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36').type, 'tablet');
    assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 14; wv) [FB_IAB/FB4A;FBAV/487.0]').browser, 'Facebook app');
    assert.deepEqual(parseUserAgent(''), { type: 'unknown', browser: 'Unknown', os: 'Unknown' });
    assert.equal(parseUserAgent('curl/8.0', '?1').type, 'mobile');
});

test('heartbeats extend a visit, skip writes when too soon, and start a new one after idling', () => {
    const v = { uid: 'u1', startedAt: NOW - 10 * 60_000, lastSeenAt: NOW - 5 * 60_000, endedAt: null };
    assert.equal(visitDecision(v, 'u1', NOW), 'extend');
    assert.equal(visitDecision({ ...v, lastSeenAt: NOW - HEARTBEAT_MIN_WRITE_MS + 1000 }, 'u1', NOW), 'skip');
    assert.equal(visitDecision({ ...v, lastSeenAt: NOW - VISIT_IDLE_TIMEOUT_MS - 1 }, 'u1', NOW), 'new');
    assert.equal(visitDecision({ ...v, endedAt: NOW - 1000 }, 'u1', NOW), 'new');
    // Someone else's visit cookie (shared device) never extends.
    assert.equal(visitDecision(v, 'u2', NOW), 'new');
    assert.equal(visitDecision(null, 'u1', NOW), 'new');
    assert.equal(visitDurationSec({ startedAt: NOW - 90_000, lastSeenAt: NOW }), 90);
    assert.equal(visitDurationSec({ startedAt: NOW - 90_000, lastSeenAt: NOW, endedAt: NOW - 30_000 }), 60);
    assert.equal(visitOpen({ lastSeenAt: NOW - 60_000, endedAt: null }, NOW), true);
    assert.equal(visitOpen({ lastSeenAt: NOW - VISIT_IDLE_TIMEOUT_MS - 1, endedAt: null }, NOW), false);
});

test('a suspended person or household blocks access; anything else is active', () => {
    assert.equal(accessBlock({ userStatus: 'suspended', houseStatus: 'active' }), 'user_suspended');
    assert.equal(accessBlock({ houseStatus: 'suspended' }), 'house_suspended');
    assert.equal(accessBlock({}), null);
    assert.equal(accessBlock({ userStatus: 'weird' }), null);
});

test('engagement comes from activity, with "no data" kept apart from dormant', () => {
    const c = (lastActiveDaysAgo, activeDays30) => classifyEngagement({ lastActiveAt: lastActiveDaysAgo === null ? null : NOW - lastActiveDaysAgo * DAY_MS, activeDays30 }, NOW);
    assert.equal(c(0, 20), 'highly_active');
    assert.equal(c(1, 12), 'highly_active');
    assert.equal(c(1, 11), 'active');
    assert.equal(c(2, 4), 'active');
    assert.equal(c(5, 2), 'occasional');
    assert.equal(c(45, 0), 'inactive');
    assert.equal(c(91, 0), 'dormant');
    assert.equal(c(null, 0), 'no_data');
    const strict = { highlyActiveDays: 20, activeDays: 10, dormantAfterDays: 60 };
    assert.equal(classifyEngagement({ lastActiveAt: NOW, activeDays30: 15 }, NOW, strict), 'active');
    assert.equal(classifyEngagement({ lastActiveAt: NOW - 61 * DAY_MS, activeDays30: 0 }, NOW, strict), 'dormant');
});

test('engagement thresholds must make sense', () => {
    assert.deepEqual(cleanThresholds(DEFAULT_THRESHOLDS), DEFAULT_THRESHOLDS);
    assert.equal(cleanThresholds({ highlyActiveDays: 5, activeDays: 5, dormantAfterDays: 90 }), null);
    assert.equal(cleanThresholds({ highlyActiveDays: 12, activeDays: 0, dormantAfterDays: 90 }), null);
    assert.equal(cleanThresholds({ highlyActiveDays: 12, activeDays: 4, dormantAfterDays: 20 }), null);
    assert.equal(cleanThresholds({ highlyActiveDays: 12.5, activeDays: 4, dormantAfterDays: 90 }), null);
    assert.equal(cleanThresholds(null), null);
});

test('date ranges follow the reader\'s days, and custom ranges are checked', () => {
    const today = startOfLocalDay(NOW, IST);
    assert.equal(localDayKey(today, IST), '2026-11-28');
    assert.equal(new Date(today).toISOString(), '2026-11-27T18:30:00.000Z'); // midnight IST
    const r7 = resolveRange({ preset: '7d', tzOffsetMin: IST }, NOW);
    assert.equal(r7.days, 7);
    assert.equal(localDayKey(r7.start, IST), '2026-11-22');
    assert.equal(resolveRange({ preset: 'today', tzOffsetMin: IST }, NOW).start, today);
    const custom = resolveRange({ preset: 'custom', from: '2026-11-01', to: '2026-11-10', tzOffsetMin: IST }, NOW);
    assert.equal(custom.days, 10);
    assert.equal(localDayKey(custom.start, IST), '2026-11-01');
    assert.equal(localDayKey(custom.end, IST), '2026-11-10');
    // Backwards, in the future, or junk → last 30 days.
    assert.equal(resolveRange({ preset: 'custom', from: '2026-11-10', to: '2026-11-01' }, NOW).preset, '30d');
    assert.equal(resolveRange({ preset: 'custom', from: '2026-11-01', to: '2027-01-01' }, NOW).preset, '30d');
    assert.equal(resolveRange({ preset: 'nope' }, NOW).days, 30);
    assert.equal(resolveRange({ preset: '7d', tzOffsetMin: 99999 }, NOW).tzOffsetMin, 0);
});

test('buckets are days up to a month, then weeks; series count into them', () => {
    const r30 = resolveRange({ preset: '30d', tzOffsetMin: IST }, NOW);
    const days = bucketsFor(r30);
    assert.equal(days.length, 30);
    assert.equal(days[29].key, '2026-11-28');
    const weeks = bucketsFor(resolveRange({ preset: '90d', tzOffsetMin: IST }, NOW));
    assert.equal(weeks.length, 13);
    const times = [NOW, NOW - 1000, startOfLocalDay(NOW, IST) - 1, NOW - 40 * DAY_MS];
    const counts = countSeries(times, days);
    assert.equal(counts[29], 2);
    assert.equal(counts[28], 1);
    assert.equal(counts.reduce((a, b) => a + b, 0), 3);
    // Running totals at the end of 27 and 28 Nov: two timestamps by the 27th, all four by the 28th.
    assert.deepEqual(cumulativeSeries(times, days.slice(-2)), [2, 4]);
});

test('daily, weekly and monthly active users count people, not sessions', () => {
    const today = startOfLocalDay(NOW, IST);
    const visits = [
        visit('a', NOW - 60_000, NOW),
        visit('a', NOW - 3 * 3600_000, NOW - 2 * 3600_000),
        visit('b', today - 3 * DAY_MS, today - 3 * DAY_MS + 600_000),
        visit('c', today - 20 * DAY_MS, today - 20 * DAY_MS + 600_000),
        visit('d', today - 40 * DAY_MS, today - 40 * DAY_MS + 600_000),
    ];
    assert.deepEqual(activeUserCounts(visits, NOW, IST), { dau: 1, wau: 2, mau: 3 });
    const days = activeDaysByUser(visits, today - 29 * DAY_MS, NOW, IST);
    assert.equal(days.get('a'), 1);
    assert.equal(days.get('d'), undefined);
});

test('weekly retention and new vs returning people', () => {
    const today = startOfLocalDay(NOW, IST);
    const visits = [
        visit('a', today - 10 * DAY_MS, today - 10 * DAY_MS + 1000),
        visit('a', today - 1 * DAY_MS, today - 1 * DAY_MS + 1000),
        visit('b', today - 9 * DAY_MS, today - 9 * DAY_MS + 1000),
        visit('c', NOW - 1000, NOW),
    ];
    assert.deepEqual(weeklyRetention(visits, NOW, IST), { previous: 2, returned: 1, rate: 0.5 });
    const first = new Map([['a', today - 30 * DAY_MS], ['c', NOW - 1000]]);
    assert.deepEqual(newVsReturning(visits, first, today - 6 * DAY_MS, NOW), { newUsers: 1, returning: 1 });
    assert.deepEqual(weeklyRetention([], NOW, IST), { previous: 0, returned: 0, rate: null });
});

test('lists: search, last sign-in filters, sorting and pages', () => {
    assert.equal(matchesQuery('asha VER', ['Asha Verma', 'asha@example.com']), true);
    assert.equal(matchesQuery('asha bela', ['Asha Verma']), false);
    assert.equal(matchesQuery('', ['x']), true);
    assert.equal(matchesLastLogin('today', NOW - 3600_000, NOW, IST), true);
    assert.equal(matchesLastLogin('7d', NOW - 8 * DAY_MS, NOW, IST), false);
    assert.equal(matchesLastLogin('over30', null, NOW, IST), true);
    assert.equal(matchesLastLogin('never', NOW, NOW, IST), false);
    const sorted = [3, null, 1, 2].sort((a, b) => compareValues(a, b, 'desc'));
    assert.deepEqual(sorted, [3, 2, 1, null]);
    assert.deepEqual([null, 'b', 'a'].sort((a, b) => compareValues(a, b, 'asc')), ['a', 'b', null]);
    const p = paginate([1, 2, 3, 4, 5], 2, 2);
    assert.deepEqual(p, { items: [3, 4], page: 2, pageSize: 2, total: 5, pages: 3 });
    assert.equal(paginate([1, 2], 99, 1).page, 2);
    assert.equal(paginate([], 1, 1000).pageSize, 100);
    assert.deepEqual(tally(['a', 'b', 'a'], x => x), [{ label: 'a', count: 2 }, { label: 'b', count: 1 }]);
    assert.equal(median([5, 1, 3]), 3);
    assert.equal(median([]), null);
});

test('CSV escapes quotes and line breaks and neutralises spreadsheet formulas', () => {
    const csv = toCsv([['Name', 'Note'], ['=HYPERLINK("x")', 'a,b'], ['-2+3', 'line\nbreak'], [42, null]]);
    assert.equal(csv, 'Name,Note\r\n"\'=HYPERLINK(""x"")","a,b"\r\n\'-2+3,"line\nbreak"\r\n42,\r\n');
});

test('the audit log copies only listed, non-secret fields', () => {
    const change = auditChange(
        { houseStatus: 'active', passwordHash: 'x', pinHash: 'y', note: 'n'.repeat(400) },
        { houseStatus: 'suspended', authToken: 'z' },
        ['houseStatus', 'passwordHash', 'authToken', 'note'],
    );
    assert.deepEqual(change.after, { houseStatus: 'suspended' });
    assert.equal(change.before.houseStatus, 'active');
    assert.equal(change.before.passwordHash, undefined);
    assert.equal(change.before.note.length, 300);
});

test('admin input is checked: reasons, emails and announcements', () => {
    assert.equal(cleanReason('  spam   reports  '), 'spam reports');
    assert.equal(cleanReason('no'), null);
    assert.equal(cleanReason('x'.repeat(301)), null);
    assert.equal(cleanEmail(' Asha@Example.com '), 'asha@example.com');
    assert.equal(cleanEmail('not an email'), null);
    assert.deepEqual(cleanAnnouncement({ text: '  Maintenance  tonight ', tone: 'warning', expiresAt: NOW + DAY_MS }, NOW), { text: 'Maintenance tonight', tone: 'warning', expiresAt: NOW + DAY_MS });
    assert.equal(cleanAnnouncement({ text: 'Hi', tone: 'info' }, NOW), null);
    assert.equal(cleanAnnouncement({ text: 'Valid text', expiresAt: NOW - 1 }, NOW), null);
    assert.equal(cleanAnnouncement({ text: 'Valid text', tone: 'loud' }, NOW).tone, 'info');
    assert.equal(announcementLive({ id: 'a', text: 'x', tone: 'info', expiresAt: null }, NOW), true);
    assert.equal(announcementLive({ id: 'a', text: 'x', tone: 'info', expiresAt: NOW - 1 }, NOW), false);
    assert.equal(announcementLive(null, NOW), false);
});
