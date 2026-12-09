import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getSnackChoices } from '@/lib/server/foodLog';

const noStore = { 'Cache-Control': 'no-store' };

/** GET /api/food-log/snacks → SnackChoices: the reviewed snack list and the household's recent dishes. */
export async function GET() {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401, headers: noStore });
    try {
        const choices = await getSnackChoices(user);
        if (!choices) return NextResponse.json({ error: 'Not available' }, { status: 403, headers: noStore });
        return NextResponse.json(choices, { headers: noStore });
    } catch (err) {
        console.error('[food-log] loading snack choices failed:', err);
        return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers: noStore });
    }
}
