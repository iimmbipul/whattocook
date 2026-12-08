import { NextResponse, type NextRequest } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { savePlanSnapshots } from '@/lib/server/foodLog';
import { sameOrigin } from '@/lib/server/sameOrigin';

const noStore = { 'Cache-Control': 'no-store' };

/**
 * POST /api/food-log/snapshots — sent by the dashboard once a day per device.
 * Saves each past day (up to 14 back) that has no plan snapshot yet, so a
 * later change to the plan can't rewrite what was planned. Safe to repeat:
 * a saved day is never written again.
 *
 * A route handler rather than a server action, so this background request
 * doesn't hold up the page's own server actions. Same-origin requests only.
 */
export async function POST(req: NextRequest) {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore });
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: noStore });
    try {
        return NextResponse.json({ saved: await savePlanSnapshots(user) }, { headers: noStore });
    } catch (err) {
        console.error('[food-log] saving plan snapshots failed:', err);
        return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: noStore });
    }
}
