import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getFoodProfile } from '@/lib/server/foodAnalysis';

const noStore = { 'Cache-Control': 'no-store' };

/** GET /api/food-profile → FoodProfileData: the signed-in person's own food profile and targets. */
export async function GET() {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: noStore });
    try {
        const data = await getFoodProfile(user);
        if (!data) return NextResponse.json({ error: 'Not available' }, { status: 403, headers: noStore });
        return NextResponse.json(data, { headers: noStore });
    } catch (err) {
        console.error('[food-profile] load failed:', err);
        return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: noStore });
    }
}
