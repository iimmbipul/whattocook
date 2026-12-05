import type { UserRole } from '@/types/meal';
import type {
    AccountStatus,
    Announcement,
    DeviceInfo,
    Engagement,
    EngagementThresholds,
    LastLoginFilter,
    Page,
    RangeInput,
    ResolvedRange,
} from './logic';

export type { AccountStatus, Announcement, DeviceInfo, Engagement, EngagementThresholds, LastLoginFilter, Page, RangeInput, ResolvedRange };

/** Result of a global admin action. */
export type AdminResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface LabelCount {
    label: string;
    count: number;
}

export interface HouseSummary {
    id: string;
    name: string;
    ownerName: string;
    ownerEmail: string | null;
    /** The household's join code (the PIN is never shown). */
    houseCode: string | null;
    createdAt: number | null;
    status: AccountStatus;
    statusReason: string | null;
    members: number;
    cooks: number;
    /** Owner + members + cooks. */
    people: number;
    dietCategory: string | null;
    milkbasket: boolean;
    lastActiveAt: number | null;
    /** People with activity in the last 30 days. */
    activeUsers30: number;
    sessions30: number;
    engagement: Engagement;
    /** The signed-in admin's own household (it can't be suspended from here). */
    isOwnHouse: boolean;
}

export interface UserSummary {
    uid: string;
    role: UserRole;
    name: string;
    email: string | null;
    /** Signed up with a phone number and password: the number they sign in with. */
    loginPhone: string | null;
    householdId: string;
    houseName: string;
    createdAt: number | null;
    status: AccountStatus;
    houseStatus: AccountStatus;
    /** Too many wrong PINs/passwords: locked until this time. */
    lockedUntil: number | null;
    lastLoginAt: number | null;
    lastLoginMethod: string | null;
    loginCount: number;
    lastActiveAt: number | null;
    sessionCount: number;
    totalActiveSec: number;
    activeDays30: number;
    sessions30: number;
    engagement: Engagement;
    appAdmin: boolean;
    lastDevice: DeviceInfo | null;
    /** Has signed in with Google (a Google-verified email) since tracking began. */
    googleVerified: boolean;
}

export interface HouseFilters {
    q?: string;
    status?: 'all' | AccountStatus;
    activity?: 'all' | 'active' | 'inactive';
    sort?: 'created' | 'name' | 'people' | 'last_active' | 'sessions';
    dir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
}

export interface UserFilters {
    q?: string;
    houseId?: string;
    role?: 'all' | UserRole;
    status?: 'all' | 'active' | 'suspended' | 'locked';
    engagement?: 'all' | Engagement;
    lastLogin?: LastLoginFilter;
    sort?: 'last_active' | 'last_login' | 'sessions' | 'logins' | 'joined' | 'name';
    dir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
    tzOffsetMin?: number;
}

export interface Alert {
    level: 'info' | 'warning' | 'critical';
    title: string;
    detail?: string;
}

export interface Series {
    /** YYYY-MM-DD of each bucket's first day. */
    buckets: string[];
    /** 1 for days, 7 for weeks. */
    bucketDays: number;
}

export interface Overview {
    generatedAt: number;
    trackingSince: number | null;
    range: ResolvedRange;
    counts: {
        houses: number;
        activeHouses: number;
        inactiveHouses: number;
        suspendedHouses: number;
        users: number;
        owners: number;
        members: number;
        cooks: number;
        suspendedUsers: number;
        lockedUsers: number;
        appAdmins: number;
    };
    activity: {
        onlineNow: number;
        dau: number;
        wau: number;
        mau: number;
        signInsToday: number;
        failedSignInsToday: number;
    };
    pending: {
        approvals: number;
        needsMapping: number;
        byHouse: Array<{ houseId: string; houseName: string; approvals: number; needsMapping: number }>;
    };
    recentRegistrations: Array<{ uid: string; role: UserRole; name: string; email: string | null; loginPhone: string | null; householdId: string; houseName: string; createdAt: number }>;
    alerts: Alert[];
    trend: Series & { registrations: number[]; activeUsers: number[]; sessions: number[] };
}

export type SessionStatus = 'active' | 'idle' | 'ended';

export interface SessionRow {
    id: string;
    uid: string;
    name: string;
    role: string;
    householdId: string;
    houseName: string;
    startedAt: number;
    lastSeenAt: number;
    endedAt: number | null;
    durationSec: number;
    status: SessionStatus;
    endReason: string | null;
    method: string | null;
    startedWithLogin: boolean;
    device: DeviceInfo;
}

export interface SessionAnalytics {
    range: ResolvedRange;
    trackingSince: number | null;
    totals: {
        sessions: number;
        uniqueUsers: number;
        activeNow: number;
        today: number;
        week: number;
        month: number;
        avgDurationSec: number | null;
        medianDurationSec: number | null;
    };
    newVsReturning: { newUsers: number; returning: number };
    /** People with no sign-in for over 7 / 30 / 90 days, and never since tracking began. */
    notSignedIn: { d7: number; d30: number; d90: number; never: number };
    logins: {
        success: number;
        failed: number;
        perActiveUser: number | null;
        byMethod: LabelCount[];
        failures: LabelCount[];
    };
    devices: LabelCount[];
    browsers: LabelCount[];
    os: LabelCount[];
    series: Series & { sessions: number[]; users: number[] };
    recent: Page<SessionRow>;
}

export interface RankedHouse {
    id: string;
    name: string;
    activeUsers: number;
    people: number;
    sessions: number;
    lastActiveAt: number | null;
}

export interface RankedUser {
    uid: string;
    name: string;
    houseName: string;
    sessions: number;
    activeDays: number;
    lastActiveAt: number | null;
}

export interface Analytics {
    range: ResolvedRange;
    trackingSince: number | null;
    dau: number;
    wau: number;
    mau: number;
    retention: { previous: number; returned: number; rate: number | null };
    newVsReturning: { newUsers: number; returning: number };
    activeInRange: number;
    series: Series & { activeUsers: number[]; sessions: number[]; registrations: number[]; housesTotal: number[]; usersTotal: number[] };
    engagement: Array<{ engagement: Engagement; count: number }>;
    topHouses: RankedHouse[];
    quietHouses: RankedHouse[];
    topUsers: RankedUser[];
    dormantUsers: Array<{ uid: string; name: string; houseName: string; lastActiveAt: number | null; createdAt: number | null }>;
    usage: { sessionsPerActiveUser: number | null; avgDurationSec: number | null; totalActiveHours: number };
    thresholds: EngagementThresholds;
}

export interface TimelineItem {
    at: number;
    kind: 'auth' | 'house' | 'meal' | 'grocery' | 'admin' | 'account';
    title: string;
    detail?: string | null;
    outcome?: 'ok' | 'failed' | 'info';
}

export interface UserDetail {
    user: UserSummary & {
        phone: string | null;
        statusReason: string | null;
        firstSeenAt: number | null;
        lastVisitDurationSec: number | null;
        avgDurationSec: number | null;
        sessions7d: number;
        houseCode: string | null;
    };
    devices: Array<DeviceInfo & { sessions: number; lastUsedAt: number }>;
    sessions: SessionRow[];
    timeline: TimelineItem[];
}

export interface HouseDetail {
    house: HouseSummary & { statusChangedAt: number | null; statusChangedBy: string | null };
    people: UserSummary[];
    activity: TimelineItem[];
    pending: { approvals: number; needsMapping: number };
}

export interface AuditEntry {
    id: string;
    at: number;
    actorUid: string;
    actorEmail: string | null;
    actorName: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    targetLabel: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    note: string | null;
}

export interface ConfigCheck {
    name: string;
    ok: boolean;
    detail: string;
}

export interface PlatformConfig {
    thresholds: EngagementThresholds;
    announcement: Announcement | null;
    checks: ConfigCheck[];
    retentionDays: number;
    trackingSince: number | null;
}
