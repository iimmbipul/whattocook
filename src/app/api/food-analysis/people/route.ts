import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { listSharedAnalyses } from '@/lib/server/foodAnalysis';

const noStore = { 'Cache-Control': 'no-store' };

/** GET /api/food-analysis/people → SharedPerson[]: members who share their analysis with this owner. */
export async function GET() {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: noStore });
    try {
        return NextResponse.json(await listSharedAnalyses(user), { headers: noStore });
    } catch (err) {
        console.error('[food-analysis] listing shared analyses failed:', err);
        return NextResponse.json([], { status: 503, headers: noStore });
    }
}
