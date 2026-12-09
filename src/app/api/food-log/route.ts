import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getFoodLogWeek, noteFoodLogReviewed } from '@/lib/server/foodLog';

const noStore = { 'Cache-Control': 'no-store' };

/**
 * GET /api/food-log → FoodLogWeek: the signed-in owner's or member's meals
 * for today and the 14 days before it, with their corrections and snacks,
 * for "What I ate" in My Plates. Past days missing a plan snapshot are saved
 * first, so every past meal shows the dish that was really planned. Opening
 * the list also restarts the weekly reminder, for people who switched it on.
 *
 * A GET route rather than a server action so it loads alongside the page's
 * other requests.
 */
export async function GET() {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: noStore });
    if (user.role === 'cook') return NextResponse.json({ error: 'Not available' }, { status: 403, headers: noStore });
    try {
        const [week] = await Promise.all([
            getFoodLogWeek(user),
            noteFoodLogReviewed(user).catch(err => console.warn('[food-log] noting the review failed:', err)),
        ]);
        if (!week) return NextResponse.json({ error: 'Not available' }, { status: 403, headers: noStore });
        return NextResponse.json(week, { headers: noStore });
    } catch (err) {
        console.error('[food-log] load failed:', err);
        return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: noStore });
    }
}
