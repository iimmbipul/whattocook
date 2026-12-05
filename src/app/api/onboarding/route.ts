import { NextResponse } from 'next/server';
import { getSessionUser, USERS_COLLECTION } from '@/lib/server/currentUser';
import { pendingForPage, readPendingSignup } from '@/lib/server/session';
import { collection, db, doc, getCountFromServer, getDoc } from '@/lib/server/db';

/**
 * GET /api/onboarding → { pending, ownDays, plan, ownerName }
 *
 * `pending`: who is waiting to create or join a household (a verified Google
 * identity, or a password sign-up: `{ method, login, email, displayName }`,
 * where `login` is the email or phone they sign in with), or null once that
 * sign-up has expired (30 minutes) or finished.
 * `ownDays`: for someone signed in, how many days of the plan their household
 * has (0 means it is seeing the default menu), `plan` is which one,
 * and `ownerName` is whose household it is.
 *
 * GET routes (not Server Actions) so they don't queue behind the sign-up itself.
 */
export async function GET() {
    const headers = { 'Cache-Control': 'no-store' };
    try {
        const [pending, user] = await Promise.all([readPendingSignup().then(pendingForPage), getSessionUser()]);
        if (!user) return NextResponse.json({ pending, ownDays: null, plan: null, ownerName: null }, { headers });
        const [days, owner] = await Promise.all([
            getCountFromServer(collection(db, `households/${user.householdId}/meals`)),
            getDoc(doc(db, USERS_COLLECTION, user.householdId)),
        ]);
        const { dietCategory, displayName } = owner.exists() ? owner.data() : {};
        return NextResponse.json({
            pending,
            ownDays: days.data().count,
            plan: typeof dietCategory === 'string' ? dietCategory : null,
            ownerName: typeof displayName === 'string' ? displayName : null,
        }, { headers });
    } catch (err) {
        console.error('[onboarding] status failed:', err);
        return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
    }
}
