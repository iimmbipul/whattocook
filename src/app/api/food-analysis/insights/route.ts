import { NextResponse, type NextRequest } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { getFoodInsights } from '@/lib/server/foodInsights';
import { sameOrigin } from '@/lib/server/sameOrigin';

const noStore = { 'Cache-Control': 'no-store' };

/**
 * POST /api/food-analysis/insights { days | from, to, weekdays, dates, language }
 * → InsightsResponse: checked AI insights for the person's own analysis,
 * asked for after the numbers show. Saved per input, so asking again costs
 * nothing. Same-origin requests only: it spends the AI quota.
 */
export async function POST(req: NextRequest) {
    if (!sameOrigin(req)) return NextResponse.json({ ok: false, error: 'auth' }, { status: 403, headers: noStore });
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ ok: false, error: 'auth' }, { status: 401, headers: noStore });
    let body: Record<string, unknown> = {};
    try {
        const parsed = await req.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
    } catch {
        return NextResponse.json({ ok: false, error: 'invalid' }, { status: 400, headers: noStore });
    }
    const result = await getFoodInsights(user, {
        days: body.days,
        from: body.from,
        to: body.to,
        weekdays: body.weekdays,
        dates: body.dates,
        language: body.language,
    });
    return NextResponse.json(result, { status: !result.ok && result.error === 'invalid' ? 400 : 200, headers: noStore });
}
