'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { BarChart3, UserRound } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import AppShell, { PageHeader } from '@/components/AppShell';
import { useLocale } from '@/context/LocaleContext';
import { Card, EmptyState } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert, Select } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import AnalysisControls, { choiceOf, requestOf, sameChoice, type Choice } from '@/components/analysis/AnalysisControls';
import AnalysisView, { rangeText } from '@/components/analysis/AnalysisView';
import { loadFoodAnalysis, loadSharedPeople, rememberChoice, rememberedChoice } from '@/lib/analysis/client';
import { localTime } from '@/lib/ratings/logic';
import type { AnalysisResponse, SharedPerson } from '@/lib/analysis/types';

type Loaded = Extract<AnalysisResponse, { ok: true }>;
type Settled = { status: 'error'; error: string } | { status: 'ok'; data: Loaded };
type State = { status: 'loading' } | Settled;

const subscribeToNothing = () => () => {};

/**
 * /analysis: what the signed-in owner or member ate over a period, from
 * their plan, skips, corrections and snacks. Owners can also open the
 * analysis of a member who shares it. Everything is worked out on the server
 * (GET /api/food-analysis); this page only shows it.
 */
export default function AnalysisPage() {
    const { user, loading } = useAuth();
    const router = useRouter();
    const { t } = useLocale();
    // The period last used on this phone is kept in the browser, so the page waits for it.
    const inBrowser = useSyncExternalStore(subscribeToNothing, () => true, () => false);

    useEffect(() => {
        if (!loading && !user) router.push('/login');
    }, [loading, user, router]);

    if (!loading && !user) return null;

    return (
        <AppShell wide>
            {user && inBrowser ? (
                <Analysis role={user.role} />
            ) : (
                <>
                    <PageHeader title={t('analysis.title')} subtitle={t('analysis.subtitle')} />
                    <LoadingAnalysis />
                </>
            )}
        </AppShell>
    );
}

function LoadingAnalysis() {
    return (
        <div className="space-y-4" aria-busy="true">
            <Skeleton className="h-20 w-full" />
            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
                {[0, 1, 2, 3, 4].map(i => (
                    <Skeleton key={i} className="h-32 w-full" />
                ))}
            </div>
            <Skeleton className="h-64 w-full" />
        </div>
    );
}

function Analysis({ role }: { role: string }) {
    const { t, locale } = useLocale();
    const [remembered] = useState(() => choiceOf(rememberedChoice()));
    const [draft, setDraft] = useState<Choice>(remembered);
    const [applied, setApplied] = useState<Choice>(remembered);
    const [subject, setSubject] = useState('');
    const [people, setPeople] = useState<SharedPerson[]>([]);
    const [loaded, setLoaded] = useState<{ key: string; state: Settled } | null>(null);
    const [attempt, setAttempt] = useState(0);
    const today = localTime(new Date()).date;
    const eats = role === 'user' || role === 'member';

    useEffect(() => {
        if (role === 'user') loadSharedPeople().then(setPeople);
    }, [role]);

    // Another period, person or Try again loads again; until it answers, the page is loading.
    const requestKey = JSON.stringify({ ...requestOf(applied), subject });
    const loadKey = `${requestKey}#${attempt}`;
    useEffect(() => {
        if (!eats) return;
        let alive = true;
        loadFoodAnalysis(JSON.parse(requestKey)).then(result => {
            if (!alive) return;
            setLoaded({ key: loadKey, state: result?.ok ? { status: 'ok', data: result } : { status: 'error', error: result?.error ?? 'failed' } });
        });
        return () => {
            alive = false;
        };
    }, [eats, requestKey, loadKey]);
    const state: State = loaded?.key === loadKey ? loaded.state : { status: 'loading' };

    const apply = () => {
        setApplied(draft);
        rememberChoice(requestOf(draft));
    };

    const data = state.status === 'ok' ? state.data : null;
    const subtitle = data
        ? data.subject.self
            ? rangeText(data.summary.range, t, locale)
            : t('analysis.someoneElse', { name: data.subject.name ?? t('analysis.member'), range: rangeText(data.summary.range, t, locale) })
        : t('analysis.subtitle');

    return (
        <>
            <PageHeader
                title={t('analysis.title')}
                subtitle={subtitle}
                action={
                    people.length > 0 ? (
                        <label className="flex items-center gap-2 text-sm font-medium text-ink">
                            <UserRound size={16} aria-hidden="true" className="text-ink-muted" />
                            <span className="sr-only sm:not-sr-only">{t('analysis.whose')}</span>
                            <Select value={subject} onChange={e => setSubject(e.target.value)} className="h-9 w-auto min-w-36">
                                <option value="">{t('analysis.me')}</option>
                                {people.map(p => (
                                    <option key={p.uid} value={p.uid}>{p.name}</option>
                                ))}
                            </Select>
                        </label>
                    ) : undefined
                }
            />

            {!eats ? (
                <Card>
                    <EmptyState icon={<BarChart3 size={22} />} title={t('analysis.cookTitle')} body={t('analysis.cookBody')} />
                </Card>
            ) : (
                <>
                    <AnalysisControls
                        draft={draft}
                        onChange={setDraft}
                        onApply={apply}
                        changed={!sameChoice(draft, applied)}
                        today={today}
                        busy={state.status === 'loading'}
                    />
                    {state.status === 'error' ? (
                        <Alert tone="error">
                            <span className="block">{t(`analysis.error.${state.error === 'invalid' || state.error === 'not-shared' ? state.error : 'failed'}`)}</span>
                            <Button variant="secondary" size="sm" className="mt-2" onClick={() => setAttempt(a => a + 1)}>
                                {t('analysis.insights.retry')}
                            </Button>
                        </Alert>
                    ) : !data ? (
                        <LoadingAnalysis />
                    ) : (
                        <AnalysisView summary={data.summary} request={requestOf(applied)} self={data.subject.self} />
                    )}
                </>
            )}
        </>
    );
}
