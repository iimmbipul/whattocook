'use server';

import { authorizeAppAdmin } from './server/guards';
import * as P from './server/platformAdmin';
import type {
    AdminResult,
    Analytics,
    AuditEntry,
    EngagementThresholds,
    HouseDetail,
    HouseFilters,
    HouseSummary,
    Overview,
    Page,
    PlatformConfig,
    SessionAnalytics,
    UserDetail,
    UserFilters,
    UserSummary,
    Announcement,
} from './platform/types';

/**
 * Global admin dashboard (/global-admin) server actions.
 *
 * Every function here is a public endpoint, so each one first checks the
 * caller is a global admin (authorizeAppAdmin: Google sign-in, email in
 * ADMIN_EMAILS). The page also hides itself from everyone else, but this is
 * the boundary that matters.
 */

const FORBIDDEN = { ok: false as const, error: 'Only global admins can do this.' };

async function run<T>(action: string, task: (admin: NonNullable<Awaited<ReturnType<typeof authorizeAppAdmin>>>) => Promise<T>): Promise<AdminResult<T>> {
    const admin = await authorizeAppAdmin(action);
    if (!admin) return FORBIDDEN;
    try {
        return { ok: true, data: await task(admin) };
    } catch (err) {
        console.error(`[global-admin] ${action} failed`, err);
        return { ok: false, error: 'Something went wrong. Please try again.' };
    }
}

async function runResult<T>(action: string, task: (admin: NonNullable<Awaited<ReturnType<typeof authorizeAppAdmin>>>) => Promise<AdminResult<T>>): Promise<AdminResult<T>> {
    const result = await run(action, task);
    return result.ok ? result.data : result;
}

/** Whether the caller may open the dashboard, and who they are. */
export async function getGlobalAdminAccess(): Promise<AdminResult<{ uid: string; email: string | null; name: string | null }>> {
    return run('getGlobalAdminAccess', async admin => ({ uid: admin.uid, email: admin.email, name: admin.displayName ?? null }));
}

export async function getOverview(range: unknown): Promise<AdminResult<Overview>> {
    return run('globalAdmin.getOverview', admin => P.getOverview(admin, range));
}

export async function listHouses(filters: HouseFilters): Promise<AdminResult<Page<HouseSummary>>> {
    return run('globalAdmin.listHouses', admin => P.listHouses(admin, filters && typeof filters === 'object' ? filters : {}));
}

export async function getHouseDetail(houseId: string): Promise<AdminResult<HouseDetail>> {
    return runResult('globalAdmin.getHouseDetail', admin => P.getHouseDetail(admin, houseId));
}

export async function setHouseStatus(houseId: string, status: 'active' | 'suspended', reason?: string): Promise<AdminResult<{ status: 'active' | 'suspended' }>> {
    return runResult('globalAdmin.setHouseStatus', admin => P.setHouseStatus(admin, houseId, status, reason));
}

export async function createHouse(email: string): Promise<AdminResult<{ id: string }>> {
    return runResult('globalAdmin.createHouse', admin => P.createHouse(admin, email));
}

export async function listUsers(filters: UserFilters): Promise<AdminResult<Page<UserSummary>>> {
    return run('globalAdmin.listUsers', admin => P.listUsers(admin, filters && typeof filters === 'object' ? filters : {}));
}

export async function getHouseOptions(): Promise<AdminResult<Array<{ id: string; name: string }>>> {
    return run('globalAdmin.getHouseOptions', admin => P.houseOptions(admin));
}

export async function getUserDetail(uid: string, tzOffsetMin?: number): Promise<AdminResult<UserDetail>> {
    return runResult('globalAdmin.getUserDetail', admin => P.getUserDetail(admin, uid, tzOffsetMin));
}

export async function setUserStatus(uid: string, status: 'active' | 'suspended', reason?: string): Promise<AdminResult<{ status: 'active' | 'suspended' }>> {
    return runResult('globalAdmin.setUserStatus', admin => P.setUserStatus(admin, uid, status, reason));
}

export async function unlockUser(uid: string): Promise<AdminResult<null>> {
    return runResult('globalAdmin.unlockUser', admin => P.unlockUser(admin, uid));
}

export async function resetUserPassword(uid: string): Promise<AdminResult<{ password: string }>> {
    return runResult('globalAdmin.resetUserPassword', admin => P.resetUserPassword(admin, uid));
}

export async function exportUsersCsv(filters: UserFilters): Promise<AdminResult<{ filename: string; csv: string; count: number }>> {
    return runResult('globalAdmin.exportUsersCsv', admin => P.exportUsersCsv(admin, filters && typeof filters === 'object' ? filters : {}));
}

export async function getSessionAnalytics(range: unknown, page?: number): Promise<AdminResult<SessionAnalytics>> {
    return run('globalAdmin.getSessionAnalytics', admin => P.getSessionAnalytics(admin, range, page));
}

export async function getAnalytics(range: unknown): Promise<AdminResult<Analytics>> {
    return run('globalAdmin.getAnalytics', admin => P.getAnalytics(admin, range));
}

export async function getAuditLog(filter: { action?: string; before?: number }): Promise<AdminResult<{ entries: AuditEntry[]; next: number | null }>> {
    return run('globalAdmin.getAuditLog', () => P.getAuditLog(filter && typeof filter === 'object' ? filter : {}));
}

export async function getPlatformConfig(): Promise<AdminResult<PlatformConfig>> {
    return run('globalAdmin.getPlatformConfig', () => P.getPlatformConfig());
}

export async function saveEngagementThresholds(input: EngagementThresholds): Promise<AdminResult<EngagementThresholds>> {
    return runResult('globalAdmin.saveEngagementThresholds', admin => P.saveThresholds(admin, input));
}

export async function saveAnnouncement(input: { text: string; tone: 'info' | 'warning'; expiresAt: number | null } | null): Promise<AdminResult<Announcement | null>> {
    return runResult('globalAdmin.saveAnnouncement', admin => P.saveAnnouncement(admin, input));
}
