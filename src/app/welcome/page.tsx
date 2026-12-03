'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { format } from 'date-fns';
import { ChefHat, Flame, RefreshCw, Share2 } from 'lucide-react';
import { changeDietCategory } from '@/lib/auth';
import { getMealByDate, getMealsByDates } from '@/lib/firestore';
import { fetchMealOnce, fetchMealsOnce, mealKey } from '@/lib/dashboardCache';
import { DEFAULT_DIET_PLAN, DIET_PLANS, isDietPlanId, type DietPlanId } from '@/lib/dietPlans';
import { inviteMessage, weekFrom } from '@/lib/onboardingFlow';
import { isPlannedMeal, MEAL_SLOTS } from '@/lib/mealSlots';
import type { MealDocument, MealItem } from '@/types/meal';
import { useAuth } from '@/components/AuthProvider';
import { useLocale } from '@/context/LocaleContext';
import { displayNameOf } from '@/components/Header';
import MealImage, { MealPhotoCredit } from '@/components/MealImage';
import OnboardingShell from '@/components/onboarding/OnboardingShell';
import { Button } from '@/components/ui/Button';
import { CopyValue } from '@/components/ui/CopyValue';
import { Alert } from '@/components/ui/Field';
import { PageLoader, Skeleton } from '@/components/ui/Spinner';
import { cn } from '@/lib/cn';

const ICON = { breakfast: '☕', lunch: '🥗', dinner: '🍲' } as const;
/** A plan has 30 days; fewer than this means it wasn't added. */
const PLAN_DAYS = 7;

/** The end of onboarding: the first week, and inviting the family. */
function Welcome() {
    const router = useRouter();
    const params = useSearchParams();
    const { user, loading } = useAuth();
    const { t, locale } = useLocale();
    const joined = params.get('joined') === '1';
    const planParam = params.get('plan');

    const householdId = user?.householdId;
    const isOwner = user?.role === 'user';
    const dates = useMemo(() => weekFrom(new Date()), []);
    const [selected, setSelected] = useState(0);
    const [week, setWeek] = useState<Record<string, MealDocument | null> | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [status, setStatus] = useState<{ ownDays: number | null; plan: DietPlanId | null; ownerName: string } | null>(null);
    const [adding, setAdding] = useState(false);
    const [addFailed, setAddFailed] = useState(false);
    const [shared, setShared] = useState(false);

    useEffect(() => {
        if (!loading && !user) router.replace('/login');
    }, [loading, user, router]);

    const load = useCallback(async (): Promise<Record<string, MealDocument | null> | null> => {
        if (!householdId) return null;
        try {
            // Shared with the Today page, which then opens at once. Days already
            // on their way are waited for (fetchMealsOnce alone would skip them).
            const batch = fetchMealsOnce(householdId, dates, ds => getMealsByDates(ds, householdId));
            const days = Promise.all(dates.map(async d =>
                [d, await fetchMealOnce(mealKey(householdId, d), () => getMealByDate(d, householdId))] as const));
            const [, entries] = await Promise.all([batch, days]);
            return Object.fromEntries(entries);
        } catch {
            return null;
        }
    }, [householdId, dates]);

    const loadStatus = useCallback(async () => {
        try {
            const res = await fetch('/api/onboarding', { cache: 'no-store' });
            if (!res.ok) return;
            const data = (await res.json()) as { ownDays: number | null; plan: string | null; ownerName: string | null };
            setStatus({ ownDays: data.ownDays, plan: isDietPlanId(data.plan) ? data.plan : null, ownerName: data.ownerName ?? '' });
        } catch { /* only decides whether the notice shows */ }
    }, []);

    const show = (result: Record<string, MealDocument | null> | null) => {
        setLoadError(!result);
        if (result) setWeek(result);
    };

    useEffect(() => {
        if (!householdId) return;
        let active = true;
        load().then(result => {
            if (!active) return;
            setLoadError(!result);
            if (result) setWeek(result);
        });
        void Promise.resolve().then(loadStatus);
        return () => { active = false; };
    }, [householdId, load, loadStatus]);

    if (!user) return <PageLoader label={t('common.loading')} />;

    const plan = status?.plan ?? (isDietPlanId(planParam) ? planParam : null);
    const planName = plan ? t(`onboarding.plans.${DIET_PLANS.find(p => p.id === plan)!.key}.name`) : '';
    const planMissing = isOwner && !!plan && typeof status?.ownDays === 'number' && status.ownDays < PLAN_DAYS;

    const addPlan = async () => {
        if (!plan || adding) return;
        setAdding(true);
        setAddFailed(false);
        const ok = await changeDietCategory(user.householdId, plan).catch(() => false);
        if (ok) {
            const [result] = await Promise.all([load(), loadStatus()]);
            show(result);
        } else {
            setAddFailed(true);
        }
        setAdding(false);
    };

    const share = async () => {
        if (!user.houseCode || !user.housePin) return;
        const text = inviteMessage(
            { intro: t('welcome.inviteIntro'), codeLabel: t('nav.houseCode'), pinLabel: t('nav.housePin') },
            user.houseCode, user.housePin, window.location.origin,
        );
        try {
            if (typeof navigator.share === 'function') {
                await navigator.share({ text });
                return;
            }
            await navigator.clipboard.writeText(text);
            setShared(true);
            setTimeout(() => setShared(false), 2500);
        } catch { /* closed the share sheet */ }
    };

    const firstName = displayNameOf(user).trim().split(/\s+/)[0];
    const title = joined
        ? t('welcome.titleJoined')
        : firstName ? t('welcome.title', { name: firstName }) : t('welcome.titleNoName');
    const subtitle = joined
        ? (status?.ownerName ? t('welcome.subtitleJoined', { owner: status.ownerName }) : t('welcome.subtitleJoinedNoName'))
        : plan && !planMissing ? t('welcome.subtitlePlan', { plan: planName }) : t('welcome.subtitle');

    const day = week?.[dates[selected]] ?? null;
    const dishName = (item: MealItem) => (locale !== 'en' && item.translations?.[locale]?.item_name) || item.item_name;

    return (
        <OnboardingShell
            screen="welcome"
            step={3}
            plan={plan ?? DEFAULT_DIET_PLAN}
            showProgress
            title={title}
            subtitle={subtitle}
            footer={<Button size="lg" fullWidth onClick={() => router.replace('/')}>{t('welcome.open')}</Button>}
        >
            {planMissing && (
                <div role="status" className="mb-5 rounded-2xl border border-warning/25 bg-warning-soft p-4">
                    <p className="text-[15px] font-semibold text-ink">{t('welcome.notReadyTitle', { plan: planName })}</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-ink-muted">{t(addFailed ? 'welcome.addPlanFailed' : 'welcome.notReadyBody')}</p>
                    <Button
                        variant="secondary"
                        className="mt-3"
                        onClick={addPlan}
                        loading={adding}
                        loadingText={t('welcome.addingPlan')}
                        leadingIcon={<RefreshCw size={16} aria-hidden="true" />}
                    >
                        {t('welcome.addPlan')}
                    </Button>
                </div>
            )}

            {/* The week */}
            <div role="group" aria-label={t('dashboard.dayPicker')} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 pt-1 scrollbar-hide sm:mx-0 sm:px-0">
                {dates.map((d, i) => {
                    const date = new Date(`${d}T00:00:00`);
                    const active = i === selected;
                    return (
                        <button
                            key={d}
                            type="button"
                            onClick={() => setSelected(i)}
                            aria-pressed={active}
                            aria-label={format(date, 'EEEE, MMMM d')}
                            className={cn(
                                'flex h-16 min-w-[52px] flex-1 flex-col items-center justify-center rounded-2xl border transition-colors duration-200',
                                active ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink hover:border-line-strong',
                            )}
                        >
                            <span className={cn('whitespace-nowrap text-[11px] font-semibold uppercase', active ? 'text-white' : 'text-ink-muted')}>
                                {i === 0 ? t('nav.today') : format(date, 'EEE')}
                            </span>
                            <span className="text-lg font-bold leading-tight">{format(date, 'd')}</span>
                        </button>
                    );
                })}
            </div>

            <div className="mt-4" aria-live="polite">
                {loadError && !week ? (
                    <Alert tone="error">
                        <p>{t('welcome.loadError')}</p>
                        <Button variant="secondary" size="sm" className="mt-3" onClick={() => { setLoadError(false); load().then(show); }}>{t('common.retry')}</Button>
                    </Alert>
                ) : (
                    <ul key={`${selected}-${week ? 1 : 0}`} className="animate-fade-in divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                        {MEAL_SLOTS.map(slot => {
                            const item = day?.[slot];
                            const planned = item && isPlannedMeal(item) ? item : null;
                            return (
                                <li key={slot} className="flex min-h-[94px] items-center gap-4 p-3.5">
                                    {week === null ? (
                                        <>
                                            <Skeleton className="h-16 w-16 shrink-0 rounded-2xl" />
                                            <div className="flex-1 space-y-2"><Skeleton className="h-3 w-16" /><Skeleton className="h-4 w-3/4" /></div>
                                        </>
                                    ) : (
                                        <>
                                            {planned
                                                ? <MealImage mealName={planned.item_name} imageUrl={planned.image_url || undefined} size={64} fallback={<span className="text-2xl">{ICON[slot]}</span>} className="rounded-2xl" />
                                                : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-surface-muted text-2xl" aria-hidden="true">{ICON[slot]}</span>}
                                            <div className="min-w-0 flex-1">
                                                <p className="text-xs font-semibold uppercase tracking-wider text-accent-strong">{t(`mealCard.${slot}`)}</p>
                                                {planned ? (
                                                    <>
                                                        <p className="text-[16px] font-semibold leading-snug text-ink">{dishName(planned)}</p>
                                                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] text-ink-muted">
                                                            {planned.calories > 0 && <span className="inline-flex items-center gap-1"><Flame size={13} aria-hidden="true" /> {planned.calories} kcal</span>}
                                                            <MealPhotoCredit mealName={planned.item_name} imageUrl={planned.image_url || undefined} className="text-[11px]" />
                                                        </p>
                                                    </>
                                                ) : (
                                                    <p className="text-[15px] text-ink-muted">{t('mealCard.notPlanned')}</p>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
                <p className="mt-2.5 text-sm text-ink-muted">{t('welcome.changeHint')}</p>
            </div>

            {/* The family */}
            {isOwner && user.houseCode && user.housePin && (
                <section aria-labelledby="invite" className="mt-8 rounded-3xl bg-brand-darkest p-5 text-white sm:p-6">
                    <h2 id="invite" className="text-lg font-bold">{t('welcome.inviteTitle')}</h2>
                    <p className="mt-1 text-sm leading-relaxed text-brand-light">{t('welcome.inviteBody')}</p>
                    <div className="mt-4 grid gap-2 sm:grid-cols-2">
                        <CopyValue label={t('nav.houseCode')} value={user.houseCode} size="lg" />
                        <CopyValue label={t('nav.housePin')} value={user.housePin} size="lg" />
                    </div>
                    <Button variant="secondary" size="lg" fullWidth className="mt-3" onClick={share} leadingIcon={<Share2 size={18} aria-hidden="true" />}>
                        {shared ? t('welcome.inviteCopied') : t('welcome.inviteShare')}
                    </Button>
                    <span className="sr-only" aria-live="polite">{shared ? t('welcome.inviteCopied') : ''}</span>
                    <p className="mt-3 text-[13px] text-brand-light">{t('welcome.inviteLater')}</p>
                </section>
            )}

            {isOwner && (
                <Link href="/profile" className="mt-4 flex items-center gap-3 rounded-2xl border border-line p-4 transition-colors hover:bg-surface-muted">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-strong" aria-hidden="true"><ChefHat size={19} /></span>
                    <span>
                        <span className="block text-[15px] font-semibold text-ink">{t('welcome.cookTitle')}</span>
                        <span className="block text-sm text-ink-muted">{t('welcome.cookBody')}</span>
                    </span>
                </Link>
            )}
        </OnboardingShell>
    );
}

export default function WelcomePage() {
    // useSearchParams needs a Suspense boundary on a prerendered page.
    return (
        <Suspense fallback={null}>
            <Welcome />
        </Suspense>
    );
}
