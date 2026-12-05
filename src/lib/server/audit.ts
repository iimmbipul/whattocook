import 'server-only';

import { adminFirestore } from './firebaseAdmin';
import type { User } from '@/types/meal';

/**
 * Global admin audit log: admin_audit/{id}, server-only.
 *
 * Every change a global admin makes, and every look at someone's personal
 * details, is written here with who did it, what, to whom, when, and (for
 * changes) the fields before and after. Values come through
 * platform/logic#auditChange, which never copies secret-looking fields.
 */

export const AUDIT = 'admin_audit';

export type AuditAction =
    | 'house.suspend'
    | 'house.reactivate'
    | 'house.create'
    | 'house.view'
    | 'user.suspend'
    | 'user.reactivate'
    | 'user.unlock'
    | 'user.password_reset'
    | 'user.view'
    | 'users.export'
    | 'settings.engagement'
    | 'settings.announcement'
    | 'maintenance.meal_dates'
    | 'maintenance.copy_menu'
    | 'maintenance.hash_credentials'
    | 'maintenance.json_replace'
    | 'catalog.save'
    | 'catalog.change';

export interface AuditTarget {
    type: 'house' | 'user' | 'platform' | 'collection' | 'catalog';
    id: string | null;
    label?: string | null;
}

export async function recordAdminAction(
    actor: Pick<User, 'uid' | 'email' | 'displayName'>,
    action: AuditAction,
    target: AuditTarget,
    details: { before?: Record<string, unknown>; after?: Record<string, unknown>; note?: string | null } = {},
): Promise<void> {
    try {
        await adminFirestore().collection(AUDIT).add({
            at: Date.now(),
            actorUid: actor.uid,
            actorEmail: actor.email ?? null,
            actorName: actor.displayName ?? null,
            action,
            targetType: target.type,
            targetId: target.id,
            targetLabel: target.label?.slice(0, 120) ?? null,
            before: details.before ?? null,
            after: details.after ?? null,
            note: details.note?.slice(0, 300) ?? null,
        });
    } catch (err) {
        // The change itself has happened; losing its log line is logged loudly.
        console.error(`[audit] could not record ${action} by ${actor.uid}`, err);
    }
}
