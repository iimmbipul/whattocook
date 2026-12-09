import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getFoodReminder } from '@/lib/server/foodLog';

const noStore = { 'Cache-Control': 'no-store' };

/** GET /api/food-log/reminder → { show, weekly }: whether the dashboard shows the "check what you ate" card. */
export async function GET() {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ show: false, weekly: false }, { status: 401, headers: noStore });
    try {
        return NextResponse.json(await getFoodReminder(user), { headers: noStore });
    } catch (err) {
        console.error('[food-log] reminder check failed:', err);
        return NextResponse.json({ show: false, weekly: false }, { headers: noStore });
    }
}
