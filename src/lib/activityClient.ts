import type { Announcement } from './platform/logic';

/**
 * Browser side of POST /api/activity (see src/app/api/activity/route.ts).
 * Plain fetch, not server actions, so these never wait behind or cancel the
 * router's navigations.
 */

export async function sendHeartbeat(): Promise<{ signedOut: boolean; announcement: Announcement | null } | null> {
    try {
        const res = await fetch('/api/activity', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'heartbeat' }),
            cache: 'no-store',
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { signedOut?: unknown; announcement?: Announcement | null };
        return { signedOut: data.signedOut === true, announcement: data.announcement ?? null };
    } catch {
        return null;
    }
}

/** Count a Google sign-in that failed in the browser (problem name only). */
export function reportSignInProblem(problem: string): void {
    fetch('/api/activity', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'sign_in_problem', problem }),
        keepalive: true,
    }).catch(() => { });
}
