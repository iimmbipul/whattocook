import { NextResponse, type NextRequest } from 'next/server';
import { revokeSession } from '@/lib/server/revokedSessions';
import { sameOrigin } from '@/lib/server/sameOrigin';
import { clearPendingSignup, clearSessionCookies, readSessionCookie, verifySessionToken } from '@/lib/server/session';
import { sessionIdOf } from '@/lib/server/sessionId';
import { recordLogout } from '@/lib/server/tracking';

/**
 * POST /api/logout — ends a session on the server.
 *
 * A route handler rather than a server action on purpose: server actions run
 * one at a time, so a sign-out would wait behind a slow one, and they can't
 * outlive the page when the app is closed right after tapping Log out.
 *
 * `{ token }` names the session to end (the signed token the browser kept).
 * A retry of an earlier sign-out then can't end a newer sign-in. Without it,
 * the session in the cookie and any unfinished sign-up are ended.
 *
 * 503 means the sign-out could not be stored; the browser asks again later.
 */

const noStore = { 'Cache-Control': 'no-store' };

export async function POST(req: NextRequest) {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore });
    const body = (await req.json().catch(() => null)) as { token?: unknown } | null;

    const current = await readSessionCookie().catch(() => null);
    const named = body?.token ? verifySessionToken(body.token) : null;
    const ending = named ?? current;
    const endsCurrent = !named || !current || sessionIdOf(named) === sessionIdOf(current);

    let stored = true;
    if (ending) {
        try {
            const first = await revokeSession(ending);
            if (first && endsCurrent) {
                const { uid, role, householdId } = ending.user;
                await recordLogout({ uid, role, householdId: householdId as string });
            }
        } catch (err) {
            console.error('[logout] could not store the sign-out', err);
            stored = false;
        }
    }
    if (endsCurrent) await clearSessionCookies();
    if (!body?.token) await clearPendingSignup();
    return NextResponse.json({ ok: stored }, { status: stored ? 200 : 503, headers: noStore });
}
