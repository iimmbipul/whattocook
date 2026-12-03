import { createHash } from 'node:crypto';

/**
 * Pure helpers for ending sessions (see revokedSessions.ts), kept free of
 * server-only imports so they can be unit-tested with plain Node.
 */

interface SessionIdentity {
    user: { uid: string; role: string };
    /** Original sign-in time (seconds); carried across renewals. */
    authAt: number;
}

/**
 * One sign-in on one device. Renewed tokens keep the same id, so ending a
 * session also ends every token renewed from it, but not the same person's
 * sign-in on another device.
 */
export function sessionIdOf(session: SessionIdentity): string {
    return createHash('sha256')
        .update(JSON.stringify([session.user.role, session.user.uid, session.authAt]))
        .digest('base64url');
}

const MAX_REMEMBERED = 5000;

/**
 * What this server instance already knows about ended sessions: ended ones
 * stay ended, and a session found not to be ended is trusted for `okForMs`.
 */
export class RevocationMemory {
    private readonly ended = new Set<string>();
    private readonly okUntil = new Map<string, number>();
    private readonly okForMs: number;

    constructor(okForMs: number) {
        this.okForMs = okForMs;
    }

    get(id: string, now: number): 'ended' | 'ok' | undefined {
        if (this.ended.has(id)) return 'ended';
        const until = this.okUntil.get(id);
        return until !== undefined && now < until ? 'ok' : undefined;
    }

    setEnded(id: string): void {
        if (this.ended.size >= MAX_REMEMBERED) this.ended.clear(); // still in Firestore
        this.okUntil.delete(id);
        this.ended.add(id);
    }

    setOk(id: string, now: number): void {
        if (this.ended.has(id)) return; // ended while we were looking
        if (this.okUntil.size >= MAX_REMEMBERED) this.okUntil.clear();
        this.okUntil.set(id, now + this.okForMs);
    }
}
