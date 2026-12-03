import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/currentUser';
import { readPendingSignup } from '@/lib/server/session';
import { db, doc, getDoc } from '@/lib/server/db';
import { isDietPlanId } from '@/lib/dietPlans';
import { householdDaysFromPlan, type HouseholdPlanDay, type PlanMeal } from '@/lib/planDays';

/** How long a plan is kept in memory; the same few documents serve every sign-up. */
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; days: HouseholdPlanDay[] }>();

async function planDays(planId: string): Promise<HouseholdPlanDay[]> {
    const hit = cache.get(planId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.days;
    const snap = await getDoc(doc(db, 'category_templates', planId.toLowerCase()));
    const days = snap.exists() ? householdDaysFromPlan(snap.data().plan, false) : [];
    if (days.length > 0) cache.set(planId, { at: Date.now(), days });
    return days;
}

const named = (meal: PlanMeal) => ({
    name: meal.item_name,
    names: Object.fromEntries(Object.entries(meal.translations ?? {}).map(([locale, t]) => [locale, t.item_name])),
});

/**
 * GET /api/onboarding/plan?plan=Indian&day=3 → { day: { breakfast, lunch, dinner } | null }
 *
 * One day of a 30-day plan, shown before the household is created. Only dish
 * names; null when the plan has no stored days yet. For people signing up (or
 * signed in) only.
 */
export async function GET(req: NextRequest) {
    if (!(await readPendingSignup()) && !(await getSessionUser())) {
        return NextResponse.json({ day: null }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    const plan = req.nextUrl.searchParams.get('plan');
    if (!isDietPlanId(plan)) return NextResponse.json({ day: null, error: 'Unknown plan' }, { status: 400 });

    try {
        const days = await planDays(plan);
        const wanted = (req.nextUrl.searchParams.get('day') ?? '').padStart(2, '0');
        const day = days.find(d => d.id === wanted) ?? days[0];
        return NextResponse.json(
            { day: day ? { breakfast: named(day.breakfast), lunch: named(day.lunch), dinner: named(day.dinner) } : null },
            { headers: { 'Cache-Control': 'private, max-age=300' } },
        );
    } catch (err) {
        console.error('[onboarding] plan sample failed:', err);
        return NextResponse.json({ day: null }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
}
