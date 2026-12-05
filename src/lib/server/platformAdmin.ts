import 'server-only';

import { FieldValue, Timestamp, type DocumentData } from 'firebase-admin/firestore';
import { adminFirestore } from './firebaseAdmin';
import {
    COOKS_COLLECTION,
    MEMBERS_COLLECTION,
    USERS_COLLECTION,
    collectionForRole,
    householdIdFor,
    randomDigits,
    randomLetters,
} from './currentUser';
import { isAdminEmail, isSafeDocId } from './guards';
import { hashSecret, temporaryPassword } from './password';
import { milkbasketHouseholds, runAfterResponse } from './milkbasketTrigger';
import { REVOKED_SESSIONS } from './revokedSessions';
import { ACTIVITY, AUTH_STATS, EVENTS, PLATFORM, VISITS, recordHouseEvent } from './tracking';
import { AUDIT, recordAdminAction } from './audit';
import { getPlatformSettings, writeAnnouncement, writeThresholds } from './platformSettings';
import * as L from '../platform/logic';
import type {
    AdminResult,
    Alert,
    Analytics,
    AuditEntry,
    HouseDetail,
    HouseFilters,
    HouseSummary,
    LabelCount,
    Overview,
    Page,
    PlatformConfig,
    RankedHouse,
    SessionAnalytics,
    SessionRow,
    TimelineItem,
    UserDetail,
    UserFilters,
    UserSummary,
} from '../platform/types';
import type { User, UserRole } from '@/types/meal';

/**
 * Global admin data: every household and person, usage and audit. Callers
 * (src/lib/globalAdmin.ts) authorize the admin first; nothing here checks.
 *
 * Accounts are read with field masks, so password/PIN hashes and calendar
 * tokens are never loaded. Lists are computed in memory from the account
 * collections, user_activity and recent visits: fine for thousands of people;
 * beyond that this wants stored daily aggregates (see the report).
 */

const ACCOUNT_FIELDS = [
    'email', 'displayName', 'phoneNumber', 'linkedUserId', 'createdAt',
    'accountStatus', 'accountStatusReason', 'authLockedUntil',
    'houseStatus', 'houseStatusReason', 'houseStatusChangedAt', 'houseStatusChangedBy',
    'dietCategory', 'houseCode', 'loginPhone', 'signupMethod',
];

const AUDIT_RETENTION_DAYS = 365;

type Admin = Pick<User, 'uid' | 'email' | 'displayName' | 'householdId'>;

interface Account {
    uid: string;
    role: UserRole;
    email: string | null;
    name: string;
    phone: string | null;
    /** Signed up with a phone number and password: the number they sign in with. */
    loginPhone: string | null;
    householdId: string;
    createdAt: number | null;
    status: L.AccountStatus;
    statusReason: string | null;
    lockedUntil: number | null;
    data: DocumentData;
}

function toMs(value: unknown): number | null {
    if (value instanceof Timestamp) return value.toMillis();
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value && typeof value === 'object' && typeof (value as { seconds?: unknown }).seconds === 'number') {
        return (value as { seconds: number }).seconds * 1000;
    }
    return null;
}

const str = (value: unknown, max = 200): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

function toAccount(role: UserRole, uid: string, data: DocumentData): Account {
    const rawEmail = str(data.email, 320);
    const email = role === 'cook' && rawEmail?.endsWith('@cook.local') ? null : rawEmail;
    const phone = str(data.phoneNumber, 32);
    const placeholderPhone = process.env.NEXT_PUBLIC_HOUSE_OWNER_PHONE;
    const loginPhone = role !== 'cook' && data.signupMethod === 'password' ? str(data.loginPhone, 32) : null;
    const name = str(data.displayName, 80)
        ?? (role === 'cook' ? `Cook ••••${(phone ?? '').slice(-4)}` : email?.split('@')[0] ?? loginPhone ?? 'Unnamed');
    return {
        uid,
        role,
        email,
        name,
        loginPhone,
        // Members default to the owner phone from the environment; that isn't theirs.
        phone: phone && !(role !== 'cook' && phone === placeholderPhone) ? phone : null,
        householdId: householdIdFor(role, uid, data.linkedUserId),
        createdAt: toMs(data.createdAt),
        status: L.cleanStatus(data.accountStatus),
        statusReason: str(data.accountStatusReason, 300),
        lockedUntil: toMs(data.authLockedUntil),
        data,
    };
}

async function loadAccounts(): Promise<Account[]> {
    const fs = adminFirestore();
    const [owners, members, cooks] = await Promise.all([USERS_COLLECTION, MEMBERS_COLLECTION, COOKS_COLLECTION]
        .map(c => fs.collection(c).select(...ACCOUNT_FIELDS).get()));
    return [
        ...owners.docs.map(d => toAccount('user', d.id, d.data())),
        ...members.docs.map(d => toAccount('member', d.id, d.data())),
        ...cooks.docs.map(d => toAccount('cook', d.id, d.data())),
    ];
}

function toVisit(id: string, d: DocumentData): L.VisitRecord {
    const device = d.device && typeof d.device === 'object' ? d.device : {};
    return {
        id,
        uid: String(d.uid ?? ''),
        householdId: String(d.householdId ?? ''),
        role: String(d.role ?? ''),
        startedAt: Number(d.startedAt) || 0,
        lastSeenAt: Number(d.lastSeenAt) || 0,
        endedAt: typeof d.endedAt === 'number' ? d.endedAt : null,
        endReason: str(d.endReason, 40),
        startedWithLogin: d.startedWithLogin === true,
        method: str(d.method, 20),
        device: {
            type: (['mobile', 'tablet', 'desktop'].includes(device.type) ? device.type : 'unknown') as L.DeviceType,
            browser: str(device.browser, 40) ?? 'Unknown',
            os: str(device.os, 40) ?? 'Unknown',
        },
    };
}

async function loadVisitsSince(since: number): Promise<L.VisitRecord[]> {
    const snap = await adminFirestore().collection(VISITS).where('lastSeenAt', '>=', since).get();
    return snap.docs.map(d => toVisit(d.id, d.data()));
}

async function trackingSince(): Promise<number | null> {
    const v = (await adminFirestore().doc(`${PLATFORM}/tracking`).get()).data()?.startedAt;
    return typeof v === 'number' ? v : null;
}

interface Directory {
    now: number;
    tz: number;
    accounts: Account[];
    byUid: Map<string, Account>;
    activity: Map<string, DocumentData>;
    visits: L.VisitRecord[];
    thresholds: L.EngagementThresholds;
    trackingSince: number | null;
    houses: HouseSummary[];
    housesById: Map<string, HouseSummary>;
    users: UserSummary[];
    usersById: Map<string, UserSummary>;
}

const houseNameFor = (owner: Account | undefined) => (owner ? `${owner.name}'s household` : 'Unknown household');

/** Everything the lists need, with visits loaded back to `visitsSince` (at least 30 days). */
async function loadDirectory(admin: Admin, opts: { visitsSince?: number; tzOffsetMin?: number } = {}): Promise<Directory> {
    const now = Date.now();
    const tz = L.cleanTzOffset(opts.tzOffsetMin);
    const since = Math.min(opts.visitsSince ?? now, now - 31 * L.DAY_MS);
    const fs = adminFirestore();
    const [accounts, activitySnap, visits, settings, startedAt] = await Promise.all([
        loadAccounts(),
        fs.collection(ACTIVITY).get(),
        loadVisitsSince(since),
        getPlatformSettings(),
        trackingSince(),
    ]);
    const byUid = new Map(accounts.map(a => [a.uid, a]));
    const activity = new Map(activitySnap.docs.map(d => [d.id, d.data()]));
    // If the platform/tracking marker is missing, the earliest activity on record is when tracking began.
    const firstSeen = [...activity.values()].map(a => a.firstSeenAt).filter((t): t is number => typeof t === 'number');
    const trackedFrom = startedAt ?? (firstSeen.length ? Math.min(...firstSeen) : null);
    const monthStart = L.startOfLocalDay(now, tz) - 29 * L.DAY_MS;
    const recent = visits.filter(v => L.visitOverlaps(v, monthStart, now));
    const activeDays = L.activeDaysByUser(recent, monthStart, now, tz);
    const houseActiveDays = L.activeDaysByUser(recent.map(v => ({ ...v, uid: v.householdId })), monthStart, now, tz);
    const sessions30 = new Map<string, number>();
    const houseSessions30 = new Map<string, number>();
    for (const v of recent) {
        if (v.startedAt < monthStart) continue;
        sessions30.set(v.uid, (sessions30.get(v.uid) ?? 0) + 1);
        houseSessions30.set(v.householdId, (houseSessions30.get(v.householdId) ?? 0) + 1);
    }

    const owners = new Map(accounts.filter(a => a.role === 'user').map(a => [a.uid, a]));
    const users: UserSummary[] = accounts.map(a => {
        const act = activity.get(a.uid) ?? {};
        const lastActiveAt = typeof act.lastActiveAt === 'number' ? act.lastActiveAt : null;
        const days = activeDays.get(a.uid) ?? 0;
        const owner = owners.get(a.householdId);
        const device = act.lastDevice && typeof act.lastDevice === 'object' ? act.lastDevice : null;
        return {
            uid: a.uid,
            role: a.role,
            name: a.name,
            email: a.email,
            loginPhone: a.loginPhone,
            householdId: a.householdId,
            houseName: houseNameFor(owner),
            createdAt: a.createdAt,
            status: a.status,
            houseStatus: L.cleanStatus(owner?.data.houseStatus),
            lockedUntil: a.lockedUntil && a.lockedUntil > now ? a.lockedUntil : null,
            lastLoginAt: typeof act.lastLoginAt === 'number' ? act.lastLoginAt : null,
            lastLoginMethod: str(act.lastLoginMethod, 20),
            loginCount: Number(act.loginCount) || 0,
            lastActiveAt,
            sessionCount: Number(act.visitCount) || 0,
            totalActiveSec: Number(act.totalActiveSec) || 0,
            activeDays30: days,
            sessions30: sessions30.get(a.uid) ?? 0,
            engagement: L.classifyEngagement({ lastActiveAt, activeDays30: days }, now, settings.thresholds),
            appAdmin: a.role !== 'cook' && isAdminEmail(a.email),
            lastDevice: device ? { type: device.type ?? 'unknown', browser: str(device.browser, 40) ?? 'Unknown', os: str(device.os, 40) ?? 'Unknown' } : null,
            googleVerified: act.googleVerified === true,
        };
    });
    const usersById = new Map(users.map(u => [u.uid, u]));

    const houseIds = new Set<string>([...owners.keys(), ...accounts.map(a => a.householdId)]);
    const houses: HouseSummary[] = [...houseIds].map(id => {
        const owner = owners.get(id);
        const people = users.filter(u => u.householdId === id);
        const lastActiveAt = people.reduce<number | null>((max, u) => (u.lastActiveAt && (!max || u.lastActiveAt > max) ? u.lastActiveAt : max), null);
        return {
            id,
            name: houseNameFor(owner),
            ownerName: owner?.name ?? 'No owner',
            ownerEmail: owner?.email ?? null,
            houseCode: str(owner?.data.houseCode, 12),
            createdAt: owner?.createdAt ?? null,
            status: L.cleanStatus(owner?.data.houseStatus),
            statusReason: str(owner?.data.houseStatusReason, 300),
            members: people.filter(p => p.role === 'member').length,
            cooks: people.filter(p => p.role === 'cook').length,
            people: people.length,
            dietCategory: str(owner?.data.dietCategory, 40),
            milkbasket: milkbasketHouseholds().includes(id),
            lastActiveAt,
            activeUsers30: people.filter(p => p.lastActiveAt && p.lastActiveAt >= now - 30 * L.DAY_MS).length,
            sessions30: houseSessions30.get(id) ?? 0,
            engagement: L.classifyEngagement({ lastActiveAt, activeDays30: houseActiveDays.get(id) ?? 0 }, now, settings.thresholds),
            isOwnHouse: id === admin.householdId,
        };
    });
    return {
        now, tz, accounts, byUid, activity, visits, thresholds: settings.thresholds, trackingSince: trackedFrom,
        houses, housesById: new Map(houses.map(h => [h.id, h])), users, usersById,
    };
}

// ─── Overview ───────────────────────────────────────────────────────────────

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Failed sign-ins from the daily (UTC) counters overlapping [start, end], by "method reason". */
async function failureCounts(start: number, end: number): Promise<{ total: number; byLabel: LabelCount[] }> {
    const snap = await adminFirestore().collection(AUTH_STATS).where('day', '>=', utcDay(start)).where('day', '<=', utcDay(end)).get();
    const counts = new Map<string, number>();
    let total = 0;
    for (const d of snap.docs) {
        for (const [k, v] of Object.entries(d.data())) {
            if (!k.startsWith('fail_') || typeof v !== 'number') continue;
            const label = k.slice(5).replace('google_popup', 'google popup').replace(/_/g, ' ');
            counts.set(label, (counts.get(label) ?? 0) + v);
            total += v;
        }
    }
    return { total, byLabel: [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count) };
}

async function loginEvents(start: number, end: number): Promise<DocumentData[]> {
    const snap = await adminFirestore().collection(EVENTS).where('at', '>=', start).where('at', '<=', end).get();
    return snap.docs.map(d => d.data()).filter(e => e.type === 'login');
}

async function pendingRequests(dir: Directory) {
    const fs = adminFirestore();
    const byHouse = await Promise.all(milkbasketHouseholds().filter(isSafeDocId).map(async hid => {
        const snap = await fs.collection(`households/${hid}/purchase_requests`)
            .where('status', 'in', ['pending_approval', 'needs_mapping']).select('status').get()
            .catch(() => null);
        const docs = snap?.docs ?? [];
        return {
            houseId: hid,
            houseName: dir.housesById.get(hid)?.name ?? 'Unknown household',
            approvals: docs.filter(d => d.data().status === 'pending_approval').length,
            needsMapping: docs.filter(d => d.data().status === 'needs_mapping').length,
        };
    }));
    return {
        approvals: byHouse.reduce((n, h) => n + h.approvals, 0),
        needsMapping: byHouse.reduce((n, h) => n + h.needsMapping, 0),
        byHouse: byHouse.filter(h => h.approvals || h.needsMapping),
    };
}

async function milkbasketAlert(): Promise<Alert | null> {
    if (!milkbasketHouseholds().length) return null;
    try {
        const { loginStatus } = await import('./milkbasketAuth');
        const status = await loginStatus();
        if (status.loginError) return { level: 'critical', title: 'Milkbasket login needs a new refresh token', detail: status.loginError.message };
        if (!status.configured) {
            return { level: 'warning', title: 'Milkbasket isn\'t connected', detail: status.missing.length ? `Missing: ${status.missing.join(', ')}` : 'No login saved yet (Admin → Milkbasket → Settings).' };
        }
    } catch (err) {
        console.error('[platform] Milkbasket status failed', err);
    }
    return null;
}

export async function getOverview(admin: Admin, rangeInput: unknown): Promise<Overview> {
    const now = Date.now();
    const range = L.resolveRange(rangeInput as L.RangeInput, now);
    const dir = await loadDirectory(admin, { visitsSince: range.start, tzOffsetMin: range.tzOffsetMin });
    const today = L.startOfLocalDay(now, range.tzOffsetMin);
    const [pending, logins, failures, mbAlert] = await Promise.all([
        pendingRequests(dir),
        loginEvents(today, now),
        failureCounts(today, now),
        milkbasketAlert(),
    ]);
    const owners = dir.accounts.filter(a => a.role === 'user').length;
    const activeHouses = dir.houses.filter(h => h.activeUsers30 > 0).length;
    const online = new Set(dir.visits.filter(v => !v.endedAt && now - v.lastSeenAt <= L.ONLINE_WINDOW_MS).map(v => v.uid));
    const counts = {
        houses: dir.houses.length,
        activeHouses,
        inactiveHouses: dir.houses.length - activeHouses,
        suspendedHouses: dir.houses.filter(h => h.status === 'suspended').length,
        users: dir.users.length,
        owners,
        members: dir.users.filter(u => u.role === 'member').length,
        cooks: dir.users.filter(u => u.role === 'cook').length,
        suspendedUsers: dir.users.filter(u => u.status === 'suspended').length,
        lockedUsers: dir.users.filter(u => u.lockedUntil).length,
        appAdmins: dir.users.filter(u => u.appAdmin).length,
    };

    const alerts: Alert[] = [];
    if (mbAlert) alerts.push(mbAlert);
    if (failures.total >= 5) {
        alerts.push({ level: 'warning', title: `${failures.total} failed sign-ins today`, detail: failures.byLabel.slice(0, 3).map(f => `${f.label}: ${f.count}`).join(' · ') });
    }
    if (counts.lockedUsers) alerts.push({ level: 'info', title: `${counts.lockedUsers} account${counts.lockedUsers === 1 ? ' is' : 's are'} locked after wrong PINs`, detail: 'They unlock on their own after 15 minutes, or unlock them in Users.' });
    if (pending.approvals) alerts.push({ level: 'info', title: `${pending.approvals} Milkbasket purchase${pending.approvals === 1 ? '' : 's'} waiting for approval` });
    if (counts.suspendedHouses || counts.suspendedUsers) {
        alerts.push({ level: 'info', title: 'Suspended', detail: `${counts.suspendedHouses} household(s), ${counts.suspendedUsers} person/people.` });
    }
    if (!dir.trackingSince || now - dir.trackingSince < 30 * L.DAY_MS) {
        alerts.push({
            level: 'info',
            title: 'Usage tracking is new',
            detail: dir.trackingSince
                ? `Sign-ins, sessions and engagement are recorded from ${new Date(dir.trackingSince).toISOString().slice(0, 10)}. Earlier activity isn't known.`
                : 'No sign-ins or sessions recorded yet. They appear once people use the app after this update.',
        });
    }

    const buckets = L.bucketsFor(range);
    const series = L.visitSeries(dir.visits, buckets);
    runAfterResponse('platform cleanup', () => maybeCleanup());
    return {
        generatedAt: now,
        trackingSince: dir.trackingSince,
        range,
        counts,
        activity: { onlineNow: online.size, ...L.activeUserCounts(dir.visits, now, range.tzOffsetMin), signInsToday: logins.length, failedSignInsToday: failures.total },
        pending,
        recentRegistrations: dir.accounts
            .filter(a => a.createdAt)
            .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
            .slice(0, 8)
            .map(a => ({ uid: a.uid, role: a.role, name: a.name, email: a.email, loginPhone: a.loginPhone, householdId: a.householdId, houseName: dir.housesById.get(a.householdId)?.name ?? 'Unknown household', createdAt: a.createdAt as number })),
        alerts,
        trend: {
            buckets: buckets.map(b => b.key),
            bucketDays: range.days <= 31 ? 1 : 7,
            registrations: L.countSeries(dir.accounts.map(a => a.createdAt).filter((t): t is number => !!t), buckets),
            activeUsers: series.users,
            sessions: series.sessions,
        },
    };
}

// ─── Houses ─────────────────────────────────────────────────────────────────

export async function listHouses(admin: Admin, filters: HouseFilters = {}): Promise<Page<HouseSummary>> {
    const dir = await loadDirectory(admin);
    const sort = filters.sort ?? 'created';
    const dir2 = filters.dir === 'asc' ? 'asc' : 'desc';
    const items = dir.houses
        .filter(h => L.matchesQuery(filters.q, [h.name, h.ownerEmail, h.houseCode, h.id]))
        .filter(h => !filters.status || filters.status === 'all' || h.status === filters.status)
        .filter(h => !filters.activity || filters.activity === 'all' || (filters.activity === 'active' ? h.activeUsers30 > 0 : h.activeUsers30 === 0))
        .sort((a, b) => {
            switch (sort) {
                case 'name': return L.compareValues(a.name, b.name, dir2);
                case 'people': return L.compareValues(a.people, b.people, dir2);
                case 'last_active': return L.compareValues(a.lastActiveAt, b.lastActiveAt, dir2);
                case 'sessions': return L.compareValues(a.sessions30, b.sessions30, dir2);
                default: return L.compareValues(a.createdAt, b.createdAt, dir2);
            }
        });
    return L.paginate(items, filters.page, filters.pageSize);
}

function notificationTitle(n: DocumentData): { kind: TimelineItem['kind']; title: string } {
    const who = str(n.actorName, 60) ?? 'Someone';
    const meal = str(n.mealType, 12);
    const day = str(n.date, 12);
    const when = [meal, day && `on ${day}`].filter(Boolean).join(' ');
    switch (n.type) {
        case 'meal_updated': return { kind: 'meal', title: `${who} changed the menu${when ? ` (${when})` : ''}` };
        case 'meal_skipped': return { kind: 'meal', title: `${who} is skipping ${when || 'a meal'}` };
        case 'meal_unskipped': return { kind: 'meal', title: `${who} is eating ${when || 'a meal'} again` };
        case 'guest_added': return { kind: 'meal', title: `${who} added a guest${when ? ` (${when})` : ''}` };
        case 'guest_removed': return { kind: 'meal', title: `${who} removed a guest${when ? ` (${when})` : ''}` };
        case 'responsibility_changed': return { kind: 'meal', title: `${who} changed a cooking duty${when ? ` (${when})` : ''}` };
        case 'responsibility_bulk_changed': return { kind: 'meal', title: `${who} reassigned cooking duties` };
        case 'grocery_out': return { kind: 'grocery', title: `${who} marked groceries as running out` };
        case 'grocery_short': return { kind: 'grocery', title: `${who} reported ${str(n.payload?.item, 60) ?? 'an item'} ${n.payload?.level === 'empty' ? 'out' : 'short'} for ${when || 'a meal'}${n.payload?.urgent === 1 ? ' (urgent)' : ''}` };
        case 'milkbasket': return { kind: 'grocery', title: `Milkbasket: ${str(n.payload?.kind, 20) ?? 'update'}` };
        default: return { kind: 'house', title: `${who}: ${str(n.type, 40) ?? 'activity'}` };
    }
}

const EVENT_TITLES: Record<string, string> = {
    login: 'Signed in',
    logout: 'Signed out',
    login_failed: 'Sign-in failed',
    house_created: 'Created the household',
    house_joined: 'Joined the household with its code',
    member_added: 'Added to the household',
    member_removed: 'Removed from the household',
};

function eventItem(e: DocumentData, nameOf: (uid: string) => string, withName: boolean): TimelineItem {
    const who = withName ? `${nameOf(String(e.uid))}: ` : '';
    const method = e.method === 'google' ? 'Google' : e.method === 'pin' ? 'phone + PIN' : str(e.method, 20);
    const device = e.device ? [e.device.browser, e.device.os].filter((s: unknown) => typeof s === 'string' && s !== 'Unknown').join(' on ') : '';
    const by = str(e.byName, 60);
    let detail: string | null = null;
    if (e.type === 'login') detail = [method && `with ${method}`, device].filter(Boolean).join(' · ') || null;
    else if (e.type === 'login_failed') detail = [method, str(e.reason, 30)?.replace(/_/g, ' ')].filter(Boolean).join(' · ') || null;
    else if (by) detail = `by ${by}`;
    return {
        at: Number(e.at) || 0,
        kind: ['login', 'logout', 'login_failed'].includes(e.type) ? 'auth' : 'house',
        title: `${who}${EVENT_TITLES[e.type] ?? str(e.type, 40) ?? 'Event'}`,
        detail,
        outcome: e.type === 'login_failed' ? 'failed' : 'ok',
    };
}

const AUDIT_TITLES: Record<string, string> = {
    'house.suspend': 'Household suspended by a global admin',
    'house.reactivate': 'Household reactivated by a global admin',
    'house.create': 'Household created by a global admin',
    'user.suspend': 'Account suspended by a global admin',
    'user.reactivate': 'Account reactivated by a global admin',
    'user.unlock': 'Account unlocked by a global admin',
};

function auditItem(e: DocumentData): TimelineItem | null {
    const title = AUDIT_TITLES[e.action];
    if (!title) return null;
    return { at: Number(e.at) || 0, kind: 'admin', title, detail: [str(e.note, 200), str(e.actorEmail, 120) && `by ${e.actorEmail}`].filter(Boolean).join(' · ') || null, outcome: 'info' };
}

async function byEquality(collection: string, field: string, value: string, max = 500): Promise<DocumentData[]> {
    const snap = await adminFirestore().collection(collection).where(field, '==', value).limit(max).get();
    return snap.docs.map(d => d.data());
}

export async function getHouseDetail(admin: Admin, hid: unknown): Promise<AdminResult<HouseDetail>> {
    if (!isSafeDocId(hid)) return { ok: false, error: 'Unknown household.' };
    const dir = await loadDirectory(admin);
    const house = dir.housesById.get(hid);
    if (!house) return { ok: false, error: 'Unknown household.' };
    const fs = adminFirestore();
    const owner = dir.byUid.get(hid);
    const nameOf = (uid: string) => dir.usersById.get(uid)?.name ?? 'Someone (removed)';
    const [notifications, events, audits, pendingSnap] = await Promise.all([
        fs.collection(`households/${hid}/notifications`).orderBy('createdAt', 'desc').limit(30).get().then(s => s.docs.map(d => d.data())).catch(() => []),
        byEquality(EVENTS, 'householdId', hid),
        byEquality(AUDIT, 'targetId', hid, 100),
        house.milkbasket
            ? fs.collection(`households/${hid}/purchase_requests`).where('status', 'in', ['pending_approval', 'needs_mapping']).select('status').get().then(s => s.docs.map(d => d.data().status)).catch(() => [])
            : Promise.resolve([] as string[]),
    ]);
    const activity: TimelineItem[] = [
        ...notifications.map(n => ({ at: toMs(n.createdAt) ?? 0, ...notificationTitle(n), outcome: 'info' as const })),
        ...events.map(e => eventItem(e, nameOf, true)),
        ...audits.map(auditItem).filter((x): x is TimelineItem => !!x),
    ].sort((a, b) => b.at - a.at).slice(0, 60);
    await recordAdminAction(admin, 'house.view', { type: 'house', id: hid, label: house.name });
    return {
        ok: true,
        data: {
            house: {
                ...house,
                statusChangedAt: toMs(owner?.data.houseStatusChangedAt),
                statusChangedBy: str(owner?.data.houseStatusChangedBy, 120),
            },
            people: dir.users.filter(u => u.householdId === hid).sort((a, b) => ['user', 'member', 'cook'].indexOf(a.role) - ['user', 'member', 'cook'].indexOf(b.role) || a.name.localeCompare(b.name)),
            activity,
            pending: {
                approvals: pendingSnap.filter(s => s === 'pending_approval').length,
                needsMapping: pendingSnap.filter(s => s === 'needs_mapping').length,
            },
        },
    };
}

export async function setHouseStatus(admin: Admin, hid: unknown, status: unknown, reason: unknown): Promise<AdminResult<{ status: L.AccountStatus }>> {
    if (!isSafeDocId(hid)) return { ok: false, error: 'Unknown household.' };
    if (status !== 'active' && status !== 'suspended') return { ok: false, error: 'Unknown status.' };
    const note = L.cleanReason(reason);
    if (status === 'suspended' && !note) return { ok: false, error: 'Give a reason (3–300 characters).' };
    if (status === 'suspended' && hid === admin.householdId) return { ok: false, error: 'You can\'t suspend your own household.' };
    const ref = adminFirestore().collection(USERS_COLLECTION).doc(hid);
    const snap = await ref.get();
    if (!snap.exists) return { ok: false, error: 'Unknown household.' };
    const before = snap.data() ?? {};
    const now = Date.now();
    const update: DocumentData = status === 'suspended'
        ? { houseStatus: 'suspended', houseStatusReason: note, houseStatusChangedAt: now, houseStatusChangedBy: admin.email ?? admin.uid }
        : { houseStatus: 'active', houseStatusReason: FieldValue.delete(), houseStatusChangedAt: now, houseStatusChangedBy: admin.email ?? admin.uid };
    await ref.update(update);
    const owner = toAccount('user', hid, before);
    await recordAdminAction(admin, status === 'suspended' ? 'house.suspend' : 'house.reactivate', { type: 'house', id: hid, label: houseNameFor(owner) }, {
        ...L.auditChange({ houseStatus: L.cleanStatus(before.houseStatus), houseStatusReason: before.houseStatusReason ?? null }, { houseStatus: status, houseStatusReason: status === 'suspended' ? note : null }, ['houseStatus', 'houseStatusReason']),
        note,
    });
    return { ok: true, data: { status } };
}

/** Pre-register a household for someone's Google email; they sign in with Google to use it. */
export async function createHouse(admin: Admin, email: unknown): Promise<AdminResult<{ id: string }>> {
    const clean = L.cleanEmail(email);
    if (!clean) return { ok: false, error: 'Enter a valid email address.' };
    const fs = adminFirestore();
    for (const c of [USERS_COLLECTION, MEMBERS_COLLECTION, COOKS_COLLECTION]) {
        const [exact, lower] = await Promise.all([
            fs.collection(c).where('email', '==', typeof email === 'string' ? email.trim() : clean).limit(1).get(),
            fs.collection(c).where('email', '==', clean).limit(1).get(),
        ]);
        if (!exact.empty || !lower.empty) return { ok: false, error: 'Someone with this email already has an account.' };
    }
    const ref = await fs.collection(USERS_COLLECTION).add({
        email: clean,
        displayName: null,
        photoURL: null,
        role: 'user',
        phoneNumber: process.env.NEXT_PUBLIC_HOUSE_OWNER_PHONE || '',
        createdAt: new Date(),
        houseCode: randomLetters(6),
        housePin: randomDigits(6),
        dietCategory: null,
        createdBy: `admin:${admin.uid}`,
    });
    await recordHouseEvent('house_created', { uid: ref.id, role: 'user', householdId: ref.id }, { uid: admin.uid, name: admin.displayName ?? admin.email ?? 'Global admin' });
    await recordAdminAction(admin, 'house.create', { type: 'house', id: ref.id, label: clean }, { after: { email: clean } });
    return { ok: true, data: { id: ref.id } };
}

// ─── Users ──────────────────────────────────────────────────────────────────

function filterAndSortUsers(dir: Directory, filters: UserFilters): UserSummary[] {
    const sort = filters.sort ?? 'last_active';
    const order = filters.dir === 'asc' ? 'asc' : 'desc';
    const tz = L.cleanTzOffset(filters.tzOffsetMin);
    return dir.users
        .filter(u => L.matchesQuery(filters.q, [u.name, u.email, u.uid, u.houseName]))
        .filter(u => !filters.houseId || u.householdId === filters.houseId)
        .filter(u => !filters.role || filters.role === 'all' || u.role === filters.role)
        .filter(u => {
            switch (filters.status) {
                case 'active': return u.status === 'active' && u.houseStatus === 'active';
                case 'suspended': return u.status === 'suspended' || u.houseStatus === 'suspended';
                case 'locked': return !!u.lockedUntil;
                default: return true;
            }
        })
        .filter(u => !filters.engagement || filters.engagement === 'all' || u.engagement === filters.engagement)
        .filter(u => L.matchesLastLogin(filters.lastLogin, u.lastLoginAt, dir.now, tz))
        .sort((a, b) => {
            switch (sort) {
                case 'name': return L.compareValues(a.name, b.name, order);
                case 'joined': return L.compareValues(a.createdAt, b.createdAt, order);
                case 'sessions': return L.compareValues(a.sessionCount, b.sessionCount, order);
                case 'logins': return L.compareValues(a.loginCount, b.loginCount, order);
                case 'last_login': return L.compareValues(a.lastLoginAt, b.lastLoginAt, order);
                default: return L.compareValues(a.lastActiveAt, b.lastActiveAt, order) || L.compareValues(a.createdAt, b.createdAt, order);
            }
        });
}

export async function listUsers(admin: Admin, filters: UserFilters = {}): Promise<Page<UserSummary>> {
    const dir = await loadDirectory(admin, { tzOffsetMin: filters.tzOffsetMin });
    return L.paginate(filterAndSortUsers(dir, filters), filters.page, filters.pageSize);
}

/** The house list for the user filter (id and name only). */
export async function houseOptions(admin: Admin): Promise<Array<{ id: string; name: string }>> {
    const accounts = await loadAccounts();
    const owners = accounts.filter(a => a.role === 'user');
    void admin;
    return owners.map(o => ({ id: o.uid, name: houseNameFor(o) })).sort((a, b) => a.name.localeCompare(b.name));
}

const ENGAGEMENT_LABEL: Record<L.Engagement, string> = {
    highly_active: 'Highly active', active: 'Active', occasional: 'Occasional', inactive: 'Inactive', dormant: 'Dormant', no_data: 'No activity recorded',
};

export async function exportUsersCsv(admin: Admin, filters: UserFilters = {}): Promise<AdminResult<{ filename: string; csv: string; count: number }>> {
    const dir = await loadDirectory(admin, { tzOffsetMin: filters.tzOffsetMin });
    const users = filterAndSortUsers(dir, filters);
    const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : '');
    const csv = L.toCsv([
        ['User ID', 'Name', 'Email', 'Role', 'Household', 'Household ID', 'Account status', 'Household status', 'Joined', 'Last sign-in', 'Sign-ins', 'Last active', 'Sessions', 'Sessions (30 days)', 'Active days (30 days)', 'Engagement', 'Time in app (minutes, approx.)'],
        ...users.map(u => [
            u.uid, u.name, u.email, u.role === 'user' ? 'owner' : u.role, u.houseName, u.householdId, u.status, u.houseStatus,
            iso(u.createdAt), iso(u.lastLoginAt), u.loginCount, iso(u.lastActiveAt), u.sessionCount, u.sessions30, u.activeDays30,
            ENGAGEMENT_LABEL[u.engagement], Math.round(u.totalActiveSec / 60),
        ]),
    ]);
    await recordAdminAction(admin, 'users.export', { type: 'platform', id: null, label: `${users.length} ${users.length === 1 ? 'person' : 'people'}` }, {
        note: `Filters: ${JSON.stringify({ q: filters.q || undefined, role: filters.role, status: filters.status, engagement: filters.engagement, lastLogin: filters.lastLogin, houseId: filters.houseId }).slice(0, 250)}`,
    });
    return { ok: true, data: { filename: `whattocook-users-${utcDay(Date.now())}.csv`, csv, count: users.length } };
}

function sessionRow(v: L.VisitRecord, dir: Directory, now: number): SessionRow {
    const u = dir.usersById.get(v.uid);
    const status: SessionRow['status'] = v.endedAt || !L.visitOpen(v, now) ? 'ended' : now - v.lastSeenAt <= L.ONLINE_WINDOW_MS ? 'active' : 'idle';
    return {
        id: v.id,
        uid: v.uid,
        name: u?.name ?? 'Removed account',
        role: v.role,
        householdId: v.householdId,
        houseName: dir.housesById.get(v.householdId)?.name ?? 'Unknown household',
        startedAt: v.startedAt,
        lastSeenAt: v.lastSeenAt,
        endedAt: v.endedAt ?? (status === 'ended' ? v.lastSeenAt : null),
        durationSec: L.visitDurationSec(v),
        status,
        endReason: v.endReason ?? (status === 'ended' && !v.endedAt ? 'timeout' : null),
        method: v.method ?? null,
        startedWithLogin: !!v.startedWithLogin,
        device: v.device,
    };
}

export async function getUserDetail(admin: Admin, uid: unknown, tzOffsetMin?: unknown): Promise<AdminResult<UserDetail>> {
    if (!isSafeDocId(uid)) return { ok: false, error: 'Unknown person.' };
    const dir = await loadDirectory(admin, { tzOffsetMin: L.cleanTzOffset(tzOffsetMin) });
    const summary = dir.usersById.get(uid);
    const account = dir.byUid.get(uid);
    if (!summary || !account) return { ok: false, error: 'Unknown person.' };
    const fs = adminFirestore();
    const now = dir.now;
    const nameOf = (id: string) => dir.usersById.get(id)?.name ?? 'Someone';
    const [visitDocs, events, audits, actorNotes, decisions] = await Promise.all([
        fs.collection(VISITS).where('uid', '==', uid).get().then(s => s.docs.map(d => toVisit(d.id, d.data()))),
        byEquality(EVENTS, 'uid', uid),
        byEquality(AUDIT, 'targetId', uid, 100),
        fs.collection(`households/${account.householdId}/notifications`).where('actorId', '==', uid).limit(50).get().then(s => s.docs.map(d => d.data())).catch(() => []),
        summary.role !== 'cook' && milkbasketHouseholds().includes(account.householdId)
            ? fs.collection(`households/${account.householdId}/purchase_requests`).where('decidedBy', '==', uid).select('status', 'itemName', 'decidedAt').limit(50).get().then(s => s.docs.map(d => d.data())).catch(() => [])
            : Promise.resolve([] as DocumentData[]),
    ]);
    const visits = visitDocs.sort((a, b) => b.startedAt - a.startedAt);
    const durations = visits.map(L.visitDurationSec).filter(s => s > 0);
    const deviceMap = new Map<string, L.DeviceInfo & { sessions: number; lastUsedAt: number }>();
    for (const v of visits) {
        const key = `${v.device.type}|${v.device.browser}|${v.device.os}`;
        const entry = deviceMap.get(key) ?? { ...v.device, sessions: 0, lastUsedAt: 0 };
        entry.sessions++;
        entry.lastUsedAt = Math.max(entry.lastUsedAt, v.lastSeenAt);
        deviceMap.set(key, entry);
    }
    const act = dir.activity.get(uid) ?? {};
    const timeline: TimelineItem[] = [
        ...(account.createdAt ? [{ at: account.createdAt, kind: 'account' as const, title: 'Account created', detail: summary.houseName, outcome: 'ok' as const }] : []),
        ...events.map(e => eventItem(e, nameOf, false)),
        ...audits.map(auditItem).filter((x): x is TimelineItem => !!x),
        ...actorNotes.map(n => ({ at: toMs(n.createdAt) ?? 0, ...notificationTitle(n), outcome: 'info' as const })),
        ...decisions.map(d => ({
            at: Number(d.decidedAt) || 0,
            kind: 'grocery' as const,
            title: d.status === 'rejected' ? 'Rejected a Milkbasket purchase' : 'Approved a Milkbasket purchase',
            detail: str(d.itemName, 80),
            outcome: 'ok' as const,
        })),
    ].filter(i => i.at > 0).sort((a, b) => b.at - a.at).slice(0, 80);

    await recordAdminAction(admin, 'user.view', { type: 'user', id: uid, label: `${summary.name}${summary.email ? ` <${summary.email}>` : ''}` });
    return {
        ok: true,
        data: {
            user: {
                ...summary,
                phone: account.phone,
                statusReason: account.statusReason,
                firstSeenAt: typeof act.firstSeenAt === 'number' ? act.firstSeenAt : null,
                lastVisitDurationSec: visits.length ? L.visitDurationSec(visits[0]) : null,
                avgDurationSec: L.average(durations),
                sessions7d: visits.filter(v => v.startedAt >= now - 7 * L.DAY_MS).length,
                houseCode: summary.role === 'user' ? str(account.data.houseCode, 12) : null,
            },
            devices: [...deviceMap.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt),
            sessions: visits.slice(0, 50).map(v => sessionRow(v, dir, now)),
            timeline,
        },
    };
}

async function findAccountDoc(uid: string) {
    const fs = adminFirestore();
    for (const role of ['user', 'member', 'cook'] as UserRole[]) {
        const ref = fs.collection(collectionForRole(role)).doc(uid);
        const snap = await ref.get();
        if (snap.exists) return { role, ref, data: snap.data() ?? {} };
    }
    return null;
}

export async function setUserStatus(admin: Admin, uid: unknown, status: unknown, reason: unknown): Promise<AdminResult<{ status: L.AccountStatus }>> {
    if (!isSafeDocId(uid)) return { ok: false, error: 'Unknown person.' };
    if (status !== 'active' && status !== 'suspended') return { ok: false, error: 'Unknown status.' };
    const note = L.cleanReason(reason);
    if (status === 'suspended' && !note) return { ok: false, error: 'Give a reason (3–300 characters).' };
    if (status === 'suspended' && uid === admin.uid) return { ok: false, error: 'You can\'t suspend yourself.' };
    const found = await findAccountDoc(uid);
    if (!found) return { ok: false, error: 'Unknown person.' };
    if (status === 'suspended' && found.role !== 'cook' && isAdminEmail(found.data.email)) {
        return { ok: false, error: 'Global admins are set in ADMIN_EMAILS; remove them there first.' };
    }
    const now = Date.now();
    await found.ref.update(status === 'suspended'
        ? { accountStatus: 'suspended', accountStatusReason: note, accountStatusChangedAt: now, accountStatusChangedBy: admin.email ?? admin.uid }
        : { accountStatus: 'active', accountStatusReason: FieldValue.delete(), accountStatusChangedAt: now, accountStatusChangedBy: admin.email ?? admin.uid });
    const acc = toAccount(found.role, uid, found.data);
    await recordAdminAction(admin, status === 'suspended' ? 'user.suspend' : 'user.reactivate', { type: 'user', id: uid, label: acc.email ?? acc.name }, {
        ...L.auditChange({ accountStatus: L.cleanStatus(found.data.accountStatus), accountStatusReason: found.data.accountStatusReason ?? null }, { accountStatus: status, accountStatusReason: status === 'suspended' ? note : null }, ['accountStatus', 'accountStatusReason']),
        note,
    });
    return { ok: true, data: { status } };
}

export async function unlockUser(admin: Admin, uid: unknown): Promise<AdminResult<null>> {
    if (!isSafeDocId(uid)) return { ok: false, error: 'Unknown person.' };
    const found = await findAccountDoc(uid);
    if (!found) return { ok: false, error: 'Unknown person.' };
    await found.ref.update({ authFailures: FieldValue.delete(), authLockedUntil: FieldValue.delete() });
    const acc = toAccount(found.role, uid, found.data);
    await recordAdminAction(admin, 'user.unlock', { type: 'user', id: uid, label: acc.email ?? acc.name });
    return { ok: true, data: null };
}

/**
 * Set a one-time password for an owner or member who signs in with a
 * password and forgot it (household owners reset their own members). The
 * password is returned once to pass on; only its hash is kept, and the
 * reset is audited (never the password).
 */
export async function resetUserPassword(admin: Admin, uid: unknown): Promise<AdminResult<{ password: string }>> {
    if (!isSafeDocId(uid)) return { ok: false, error: 'Unknown person.' };
    const found = await findAccountDoc(uid);
    if (!found) return { ok: false, error: 'Unknown person.' };
    if (found.role === 'cook') return { ok: false, error: 'Cooks sign in with a PIN; their owner sets it.' };
    if (!found.data.passwordHash && !found.data.password) return { ok: false, error: 'This person signs in with Google, so there is no password to reset.' };
    const password = temporaryPassword();
    await found.ref.update({
        passwordHash: await hashSecret(password),
        password: FieldValue.delete(),
        authFailures: FieldValue.delete(),
        authLockedUntil: FieldValue.delete(),
        passwordResetAt: Date.now(),
        passwordResetBy: admin.email ?? admin.uid,
    });
    const acc = toAccount(found.role, uid, found.data);
    await recordAdminAction(admin, 'user.password_reset', { type: 'user', id: uid, label: acc.email ?? acc.loginPhone ?? acc.name });
    return { ok: true, data: { password } };
}

// ─── Sessions & analytics ───────────────────────────────────────────────────

export async function getSessionAnalytics(admin: Admin, rangeInput: unknown, page: unknown): Promise<SessionAnalytics> {
    const now = Date.now();
    const range = L.resolveRange(rangeInput as L.RangeInput, now);
    const dir = await loadDirectory(admin, { visitsSince: range.start, tzOffsetMin: range.tzOffsetMin });
    const today = L.startOfLocalDay(now, range.tzOffsetMin);
    const inRange = dir.visits.filter(v => L.visitOverlaps(v, range.start, range.end));
    const startedInRange = inRange.filter(v => v.startedAt >= range.start);
    const durations = startedInRange.map(L.visitDurationSec).filter(s => s > 0);
    const users = L.uniqueUsers(dir.visits, range.start, range.end);
    const firstSeen = new Map<string, number>();
    for (const [uid, a] of dir.activity) if (typeof a.firstSeenAt === 'number') firstSeen.set(uid, a.firstSeenAt);
    const [logins, failures] = await Promise.all([loginEvents(range.start, range.end), failureCounts(range.start, range.end)]);
    const buckets = L.bucketsFor(range);
    const series = L.visitSeries(dir.visits, buckets);
    const lastLogin = dir.users.map(u => u.lastLoginAt);
    const rows = [...startedInRange].sort((a, b) => b.startedAt - a.startedAt).map(v => sessionRow(v, dir, now));
    const methodLabel = (m: unknown) => (m === 'google' ? 'Google' : m === 'pin' ? 'Phone + PIN' : m === 'password' ? 'Password' : 'Other');
    return {
        range,
        trackingSince: dir.trackingSince,
        totals: {
            sessions: startedInRange.length,
            uniqueUsers: users.size,
            activeNow: new Set(dir.visits.filter(v => !v.endedAt && now - v.lastSeenAt <= L.ONLINE_WINDOW_MS).map(v => v.uid)).size,
            today: dir.visits.filter(v => v.startedAt >= today).length,
            week: dir.visits.filter(v => v.startedAt >= today - 6 * L.DAY_MS).length,
            month: dir.visits.filter(v => v.startedAt >= today - 29 * L.DAY_MS).length,
            avgDurationSec: L.average(durations),
            medianDurationSec: L.median(durations),
        },
        newVsReturning: L.newVsReturning(dir.visits, firstSeen, range.start, range.end),
        notSignedIn: {
            d7: lastLogin.filter(t => t && t < now - 7 * L.DAY_MS).length,
            d30: lastLogin.filter(t => t && t < now - 30 * L.DAY_MS).length,
            d90: lastLogin.filter(t => t && t < now - 90 * L.DAY_MS).length,
            never: lastLogin.filter(t => !t).length,
        },
        logins: {
            success: logins.length,
            failed: failures.total,
            perActiveUser: users.size ? Math.round((logins.length / users.size) * 10) / 10 : null,
            byMethod: L.tally(logins, e => methodLabel(e.method)),
            failures: failures.byLabel,
        },
        devices: L.tally(startedInRange, v => v.device.type),
        browsers: L.tally(startedInRange, v => v.device.browser).slice(0, 8),
        os: L.tally(startedInRange, v => v.device.os).slice(0, 8),
        series: { buckets: buckets.map(b => b.key), bucketDays: range.days <= 31 ? 1 : 7, ...series },
        recent: L.paginate(rows, page, 20),
    };
}

export async function getAnalytics(admin: Admin, rangeInput: unknown): Promise<Analytics> {
    const now = Date.now();
    const range = L.resolveRange(rangeInput as L.RangeInput, now);
    const dir = await loadDirectory(admin, { visitsSince: Math.min(range.start, now - 14 * L.DAY_MS), tzOffsetMin: range.tzOffsetMin });
    const buckets = L.bucketsFor(range);
    const series = L.visitSeries(dir.visits, buckets);
    const created = dir.accounts.map(a => a.createdAt).filter((t): t is number => !!t);
    const ownersCreated = dir.accounts.filter(a => a.role === 'user').map(a => a.createdAt).filter((t): t is number => !!t);
    const legacyUsers = dir.accounts.length - created.length;
    const legacyHouses = dir.accounts.filter(a => a.role === 'user').length - ownersCreated.length;
    const inRange = dir.visits.filter(v => L.visitOverlaps(v, range.start, range.end));
    const startedInRange = inRange.filter(v => v.startedAt >= range.start);
    const activeUsers = L.uniqueUsers(dir.visits, range.start, range.end);
    const rangeDays = L.activeDaysByUser(inRange, range.start, range.end, range.tzOffsetMin);
    const firstSeen = new Map<string, number>();
    for (const [uid, a] of dir.activity) if (typeof a.firstSeenAt === 'number') firstSeen.set(uid, a.firstSeenAt);

    const houseRows: RankedHouse[] = dir.houses.map(h => {
        const hv = inRange.filter(v => v.householdId === h.id);
        return { id: h.id, name: h.name, activeUsers: new Set(hv.map(v => v.uid)).size, people: h.people, sessions: hv.filter(v => v.startedAt >= range.start).length, lastActiveAt: h.lastActiveAt };
    });
    const sessionsByUser = new Map<string, number>();
    for (const v of startedInRange) sessionsByUser.set(v.uid, (sessionsByUser.get(v.uid) ?? 0) + 1);
    const durations = startedInRange.map(L.visitDurationSec).filter(s => s > 0);

    return {
        range,
        trackingSince: dir.trackingSince,
        ...L.activeUserCounts(dir.visits, now, range.tzOffsetMin),
        retention: L.weeklyRetention(dir.visits, now, range.tzOffsetMin),
        newVsReturning: L.newVsReturning(dir.visits, firstSeen, range.start, range.end),
        activeInRange: activeUsers.size,
        series: {
            buckets: buckets.map(b => b.key),
            bucketDays: range.days <= 31 ? 1 : 7,
            activeUsers: series.users,
            sessions: series.sessions,
            registrations: L.countSeries(created, buckets),
            housesTotal: L.cumulativeSeries(ownersCreated, buckets).map(n => n + legacyHouses),
            usersTotal: L.cumulativeSeries(created, buckets).map(n => n + legacyUsers),
        },
        engagement: L.ENGAGEMENT_ORDER.map(e => ({ engagement: e, count: dir.users.filter(u => u.engagement === e).length })),
        topHouses: [...houseRows].filter(h => h.sessions || h.activeUsers).sort((a, b) => b.activeUsers - a.activeUsers || b.sessions - a.sessions).slice(0, 5),
        quietHouses: [...houseRows].sort((a, b) => a.sessions - b.sessions || L.compareValues(a.lastActiveAt, b.lastActiveAt, 'asc')).slice(0, 5),
        topUsers: [...sessionsByUser].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([uid, sessions]) => {
            const u = dir.usersById.get(uid);
            return { uid, name: u?.name ?? 'Removed account', houseName: u?.houseName ?? '—', sessions, activeDays: rangeDays.get(uid) ?? 0, lastActiveAt: u?.lastActiveAt ?? null };
        }),
        dormantUsers: dir.users
            .filter(u => u.engagement === 'dormant' || u.engagement === 'inactive')
            .sort((a, b) => L.compareValues(a.lastActiveAt, b.lastActiveAt, 'asc'))
            .slice(0, 10)
            .map(u => ({ uid: u.uid, name: u.name, houseName: u.houseName, lastActiveAt: u.lastActiveAt, createdAt: u.createdAt })),
        usage: {
            sessionsPerActiveUser: activeUsers.size ? Math.round((startedInRange.length / activeUsers.size) * 10) / 10 : null,
            avgDurationSec: L.average(durations),
            totalActiveHours: Math.round(dir.users.reduce((n, u) => n + u.totalActiveSec, 0) / 360) / 10,
        },
        thresholds: dir.thresholds,
    };
}

// ─── Audit log ──────────────────────────────────────────────────────────────

function toAuditEntry(id: string, d: DocumentData): AuditEntry {
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
    return {
        id,
        at: Number(d.at) || 0,
        actorUid: String(d.actorUid ?? ''),
        actorEmail: str(d.actorEmail, 320),
        actorName: str(d.actorName, 80),
        action: String(d.action ?? ''),
        targetType: String(d.targetType ?? ''),
        targetId: str(d.targetId, 128),
        targetLabel: str(d.targetLabel, 120),
        before: obj(d.before),
        after: obj(d.after),
        note: str(d.note, 300),
    };
}

/** Newest first, 30 at a time; `before` is the `at` of the last entry shown. */
export async function getAuditLog(filter: { action?: unknown; before?: unknown }): Promise<{ entries: AuditEntry[]; next: number | null }> {
    const fs = adminFirestore();
    const pageSize = 30;
    const before = typeof filter.before === 'number' && Number.isFinite(filter.before) ? filter.before : null;
    const action = typeof filter.action === 'string' && /^[a-z_.]{1,40}$/.test(filter.action) ? filter.action : null;
    let entries: AuditEntry[];
    if (action) {
        // Equality + sort would need a composite index; this list stays small.
        const snap = await fs.collection(AUDIT).where('action', '==', action).limit(1000).get();
        entries = snap.docs.map(d => toAuditEntry(d.id, d.data())).filter(e => !before || e.at < before).sort((a, b) => b.at - a.at).slice(0, pageSize + 1);
    } else {
        let q = fs.collection(AUDIT).orderBy('at', 'desc');
        if (before) q = q.where('at', '<', before);
        const snap = await q.limit(pageSize + 1).get();
        entries = snap.docs.map(d => toAuditEntry(d.id, d.data()));
    }
    const more = entries.length > pageSize;
    const shown = entries.slice(0, pageSize);
    return { entries: shown, next: more ? shown[shown.length - 1].at : null };
}

// ─── Settings & configuration ───────────────────────────────────────────────

export async function getPlatformConfig(): Promise<PlatformConfig> {
    const settings = await getPlatformSettings(true);
    const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? '';
    const admins = (process.env.ADMIN_EMAILS ?? '').split(',').map(s => s.trim()).filter(Boolean).length;
    const mbHouses = milkbasketHouseholds().length;
    let milkbasket = { ok: true, detail: 'Not used (MB_HOUSEHOLD_IDS is empty).' };
    if (mbHouses) {
        try {
            const { loginStatus } = await import('./milkbasketAuth');
            const s = await loginStatus();
            milkbasket = s.loginError
                ? { ok: false, detail: `Login renewal failed: ${s.loginError.message}` }
                : s.configured
                    ? { ok: true, detail: `Connected for ${mbHouses} household(s); login renews itself.` }
                    : { ok: false, detail: s.missing.length ? `Missing ${s.missing.join(', ')}` : 'No login saved yet.' };
        } catch {
            milkbasket = { ok: false, detail: 'Could not read the Milkbasket status.' };
        }
    }
    return {
        thresholds: settings.thresholds,
        announcement: settings.announcement,
        retentionDays: L.RETENTION_DAYS,
        trackingSince: await trackingSince(),
        checks: [
            { name: 'Global admins (ADMIN_EMAILS)', ok: admins > 0, detail: `${admins} account${admins === 1 ? '' : 's'}` },
            { name: 'Session signing key (SESSION_SECRET)', ok: (process.env.SESSION_SECRET ?? '').length >= 32, detail: (process.env.SESSION_SECRET ?? '').length >= 32 ? 'Set' : 'Missing or too short' },
            {
                name: 'Google sign-in helper on the app\'s own domain',
                ok: !!authDomain && !authDomain.endsWith('.firebaseapp.com'),
                detail: authDomain.endsWith('.firebaseapp.com') ? 'Still on firebaseapp.com; see README "Google sign-in on every browser".' : authDomain ? `Using ${authDomain}` : 'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN is not set',
            },
            { name: 'Milkbasket auto-order', ...milkbasket },
            { name: 'AI meal planning', ok: !!(process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GROQ_API_KEY), detail: process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GROQ_API_KEY ? 'An AI key is set' : 'No AI key set' },
            { name: 'Google Calendar sync', ok: !!process.env.GOOGLE_OAUTH_CLIENT_ID, detail: process.env.GOOGLE_OAUTH_CLIENT_ID ? 'OAuth client set' : 'Not set up (optional)' },
        ],
    };
}

export async function saveThresholds(admin: Admin, input: unknown): Promise<AdminResult<L.EngagementThresholds>> {
    const next = L.cleanThresholds(input);
    if (!next) return { ok: false, error: 'Highly active must be more days than active; dormant after 31–365 days.' };
    const before = (await getPlatformSettings(true)).thresholds;
    await writeThresholds(next, admin.uid);
    await recordAdminAction(admin, 'settings.engagement', { type: 'platform', id: 'engagement' }, L.auditChange(before as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>, ['highlyActiveDays', 'activeDays', 'dormantAfterDays']));
    return { ok: true, data: next };
}

export async function saveAnnouncement(admin: Admin, input: unknown): Promise<AdminResult<L.Announcement | null>> {
    const now = Date.now();
    const clean = input === null ? null : L.cleanAnnouncement(input, now);
    if (input !== null && !clean) return { ok: false, error: 'Write 3–280 characters; an end date must be in the next year.' };
    const before = (await getPlatformSettings(true)).announcement;
    const saved = await writeAnnouncement(clean, admin.uid);
    await recordAdminAction(admin, 'settings.announcement', { type: 'platform', id: 'announcement' }, {
        ...L.auditChange(before as unknown as Record<string, unknown>, saved as unknown as Record<string, unknown>, ['text', 'tone', 'expiresAt']),
        note: saved ? 'Published' : 'Removed',
    });
    return { ok: true, data: saved };
}

// ─── Retention ──────────────────────────────────────────────────────────────

/** Once a day (triggered by the overview): delete records past their retention, a few hundred at a time. */
async function maybeCleanup(): Promise<void> {
    const fs = adminFirestore();
    const now = Date.now();
    const ref = fs.doc(`${PLATFORM}/maintenance`);
    const last = (await ref.get()).data()?.lastCleanupAt;
    if (typeof last === 'number' && now - last < L.DAY_MS) return;
    await ref.set({ lastCleanupAt: now }, { merge: true });
    const cutoff = now - L.RETENTION_DAYS * L.DAY_MS;
    const jobs: Array<[string, string, number | string]> = [
        [VISITS, 'lastSeenAt', cutoff],
        [EVENTS, 'at', cutoff],
        [AUTH_STATS, 'day', utcDay(cutoff)],
        [REVOKED_SESSIONS, 'at', cutoff], // their tokens have expired by then
        [AUDIT, 'at', now - AUDIT_RETENTION_DAYS * L.DAY_MS],
    ];
    for (const [collection, field, before] of jobs) {
        const snap = await fs.collection(collection).where(field, '<', before).limit(400).get();
        if (snap.empty) continue;
        const batch = fs.batch();
        snap.docs.forEach(d => batch.delete(d.ref));
        await batch.commit();
    }
}
