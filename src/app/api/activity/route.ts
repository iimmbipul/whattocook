import { NextResponse, type NextRequest } from 'next/server';
import { loadAccount } from '@/lib/server/currentUser';
import { clearSessionCookies, readSessionCookie } from '@/lib/server/session';
import { liveAnnouncement } from '@/lib/server/platformSettings';
import { recordLoginFailure, touchVisit } from '@/lib/server/tracking';

/**
 * POST /api/activity — background usage reports from the browser.
 *
 * A route handler rather than a server action on purpose: server actions run
 * one at a time through the router, and a heartbeat sent right after sign-in
 * would cancel the navigation to the home page.
 *
 *   { kind: 'heartbeat' } — from an open, visible app every few minutes:
 *     extends or starts the current visit, signs out someone who was removed
 *     or suspended, and returns the platform announcement.
 *   { kind: 'sign_in_problem', problem } — the login page reporting a Google
 *     sign-in that failed in the browser; only a daily count is kept.
 *
 * Only same-origin requests are accepted.
 */

const CLIENT_PROBLEMS = new Set(['closed', 'blocked', 'unsupported', 'domain', 'network', 'other', 'in_app']);
const noStore = { 'Cache-Control': 'no-store' };

function sameOrigin(req: NextRequest): boolean {
    const site = req.headers.get('sec-fetch-site');
    if (site) return site === 'same-origin';
    const origin = req.headers.get('origin');
    return !origin || origin === req.nextUrl.origin;
}

export async function POST(req: NextRequest) {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore });
    let body: { kind?: unknown; problem?: unknown } = {};
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ error: 'Bad request' }, { status: 400, headers: noStore });
    }

    if (body.kind === 'sign_in_problem') {
        if (typeof body.problem === 'string' && CLIENT_PROBLEMS.has(body.problem)) {
            await recordLoginFailure('google_popup', body.problem);
        }
        return new NextResponse(null, { status: 204, headers: noStore });
    }
    if (body.kind !== 'heartbeat') return NextResponse.json({ error: 'Bad request' }, { status: 400, headers: noStore });

    try {
        // No session cookie: do nothing. iOS home-screen apps can lose the
        // cookie, and AuthProvider restores it separately.
        const session = await readSessionCookie();
        if (!session) return NextResponse.json({ signedOut: false, announcement: null }, { headers: noStore });
        const account = await loadAccount(session.user.role, session.user.uid);
        if (!account) {
            await clearSessionCookies();
            return NextResponse.json({ signedOut: true, announcement: null }, { headers: noStore });
        }
        await touchVisit({ uid: account.uid, role: account.role, householdId: account.householdId }, session.amr);
        return NextResponse.json({ signedOut: false, announcement: await liveAnnouncement() }, { headers: noStore });
    } catch (err) {
        console.error('[activity] heartbeat failed', err);
        return NextResponse.json({ signedOut: false, announcement: null }, { headers: noStore });
    }
}
