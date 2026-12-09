import { NextResponse, type NextRequest } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getFoodAnalysis } from '@/lib/server/foodAnalysis';

const noStore = { 'Cache-Control': 'no-store' };

const list = (value: string | null) => (value ? value.split(',').filter(Boolean).slice(0, 70) : []);

/**
 * GET /api/food-analysis?days=30 (or from=&to=) &w=0,6 &x=2026-12-01 &subject=
 * → AnalysisResponse: the signed-in owner's or member's food analysis for the
 * period, leaving out weekdays (w, 0 = Sunday) and dates (x). Owners may pass
 * subject to see a member who shares theirs. Everything is checked on the
 * server (src/lib/server/foodAnalysis.ts).
 *
 * A GET route rather than a server action so it loads alongside the page's
 * other requests.
 */
export async function GET(req: NextRequest) {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ ok: false, error: 'auth' }, { status: 401, headers: noStore });
    const q = req.nextUrl.searchParams;
    const days = q.get('days');
    const result = await getFoodAnalysis(user, {
        days: days === null ? undefined : Number(days),
        from: q.get('from') ?? undefined,
        to: q.get('to') ?? undefined,
        weekdays: list(q.get('w')).map(Number),
        dates: list(q.get('x')),
        subject: q.get('subject') ?? undefined,
    });
    const status = result.ok ? 200 : result.error === 'invalid' ? 400 : result.error === 'failed' ? 503 : 403;
    return NextResponse.json(result, { status, headers: noStore });
}
