import 'server-only';

import { adminFirestore } from './firebaseAdmin';
import { RevocationMemory, sessionIdOf } from './sessionId';
import type { VerifiedSession } from './session';

/**
 * Sessions that were signed out: `revoked_sessions/{id}`.
 *
 * Session tokens are signed and self-contained, so deleting the cookie alone
 * doesn't end one: a phone that closes the app before the deletion reaches its
 * disk, a saved copy of the token, or a late response that renews the cookie
 * would bring the session back. Signing out therefore records it here, and the
 * server refuses it from then on.
 *
 * Only a hash, the account id and times are stored. Entries can be deleted
 * once the token could not be used anyway (the daily clean-up does).
 */

export const REVOKED_SESSIONS = 'revoked_sessions';

/** How long a data request may rely on an earlier "not signed out" answer. */
const memory = new RevocationMemory(30_000);
const reading = new Map<string, Promise<boolean>>();

const ALREADY_EXISTS = 6;

/** End a session for good. False if it had already been ended. Throws if it can't be stored. */
export async function revokeSession(session: VerifiedSession): Promise<boolean> {
    const id = sessionIdOf(session);
    memory.setEnded(id);
    try {
        await adminFirestore().collection(REVOKED_SESSIONS).doc(id).create({
            uid: session.user.uid,
            signedInAt: session.authAt * 1000,
            at: Date.now(),
        });
        return true;
    } catch (err) {
        if ((err as { code?: unknown }).code === ALREADY_EXISTS) return false;
        throw err;
    }
}

/**
 * Was this session signed out? `recent: true` (data requests) accepts an
 * answer up to 30 seconds old instead of reading Firestore every time;
 * opening the app always reads. If the read fails the session is kept, as for
 * the account check: the data behind it can't be read either.
 */
export async function isRevoked(session: VerifiedSession, { recent = false }: { recent?: boolean } = {}): Promise<boolean> {
    const id = sessionIdOf(session);
    const known = memory.get(id, Date.now());
    if (known === 'ended') return true;
    if (known === 'ok' && recent) return false;

    let read = reading.get(id);
    if (!read) {
        read = adminFirestore().collection(REVOKED_SESSIONS).doc(id).get()
            .then(snap => {
                if (snap.exists) memory.setEnded(id);
                else memory.setOk(id, Date.now());
                return memory.get(id, Date.now()) === 'ended';
            })
            .finally(() => reading.delete(id));
        reading.set(id, read);
    }
    try {
        return await read;
    } catch (err) {
        console.error('[session] could not check for a sign-out; keeping the session', err);
        return false;
    }
}
