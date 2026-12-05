import 'server-only';

import { createHash } from 'node:crypto';
import { db, deleteDoc, doc, getDoc, serverTimestamp, type DocumentData } from './db';
import type { UserRole } from '@/types/meal';

/**
 * One phone number or email signs in to one password account. Each account
 * made by a password sign-up holds a claim document per sign-in id, created
 * in the same batch as the account (`batch.create` fails if it exists), so
 * two sign-ups racing for one number can't both succeed.
 *
 * Document ids are hashes, so the collection doesn't list numbers or emails.
 * Server-only: firestore.rules deny everything not matched.
 */
export const LOGIN_IDS_COLLECTION = 'login_ids';

export type LoginIdKind = 'phone' | 'email';

export function loginClaimRef(kind: LoginIdKind, value: string) {
    const id = createHash('sha256').update(`${kind}:${value}`).digest('hex');
    return doc(db, LOGIN_IDS_COLLECTION, id);
}

export async function isLoginClaimed(kind: LoginIdKind, value: string): Promise<boolean> {
    return (await getDoc(loginClaimRef(kind, value))).exists();
}

/** The claims a password account holds: its phone, and its email if it has one. */
export function claimsOf(data: DocumentData): { kind: LoginIdKind; value: string }[] {
    if (data.signupMethod !== 'password') return [];
    const claims: { kind: LoginIdKind; value: string }[] = [];
    if (typeof data.loginPhone === 'string' && data.loginPhone) claims.push({ kind: 'phone', value: data.loginPhone });
    if (typeof data.email === 'string' && data.email) claims.push({ kind: 'email', value: data.email });
    return claims;
}

export function claimData(uid: string, role: UserRole, kind: LoginIdKind) {
    return { uid, role, kind, createdAt: serverTimestamp() };
}

/** Free an account's claims when it is removed, so the number can sign up again. */
export async function releaseLoginClaims(uid: string, data: DocumentData): Promise<void> {
    await Promise.all(claimsOf(data).map(async ({ kind, value }) => {
        const ref = loginClaimRef(kind, value);
        const snap = await getDoc(ref);
        if (snap.exists() && snap.data().uid === uid) await deleteDoc(ref);
    }));
}
