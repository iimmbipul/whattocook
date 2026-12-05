'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Users } from 'lucide-react';
import { createNewHousehold, joinHousehold } from '@/lib/auth';
import { endServerSession } from '@/lib/signOut';
import { useAuth } from '@/components/AuthProvider';
import { useLocale } from '@/context/LocaleContext';
import { DEFAULT_DIET_PLAN, DIET_PLANS, isDietPlanId, type DietPlanId } from '@/lib/dietPlans';
import {
    DRAFT_KEY,
    readDraft,
    serializeDraft,
    stepFromParam,
    type OnboardingProblem,
    type OnboardingStep,
} from '@/lib/onboardingFlow';
import { formatPhone } from '@/lib/loginId';
import type { User } from '@/types/meal';
import JoinForm, { JOIN_FORM_ID } from '@/components/onboarding/JoinForm';
import OnboardingShell from '@/components/onboarding/OnboardingShell';
import PlanPicker, { PlanSample, useShortScreen } from '@/components/onboarding/PlanPicker';
import Preparing from '@/components/onboarding/Preparing';
import ProblemPanel from '@/components/onboarding/ProblemPanel';
import Thali from '@/components/onboarding/Thali';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/ui/Spinner';

/** Stop waiting after this long and offer to try again (the server ignores a double sign-up). */
const GIVE_UP_MS = 60_000;

const PENDING_EMAIL = 'pendingRegistrationEmail';
const PENDING_NAME = 'pendingRegistrationName';
const PENDING_PHOTO = 'pendingRegistrationPhoto';
const PENDING_KEYS = [PENDING_EMAIL, PENDING_NAME, PENDING_PHOTO];

function stored(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}

function forget(keys: string[]) {
    try { keys.forEach(key => localStorage.removeItem(key)); } catch { /* storage unavailable */ }
}

type PendingSignup = {
    /** What they sign in with: the Google email, or the phone number of a password sign-up. */
    login?: string;
    email?: string | null;
    displayName?: string | null;
};

/** The verified sign-up waiting on the server: null once it has expired, undefined if we couldn't ask. */
async function pendingSignup(): Promise<PendingSignup | null | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const res = await fetch('/api/onboarding', { cache: 'no-store', signal: controller.signal });
        if (!res.ok) return undefined;
        return ((await res.json()) as { pending: PendingSignup | null }).pending;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

/** joinHousehold's answers that say nothing a person can act on; others (suspended) are shown as they are. */
const GENERIC_ERRORS = ['An error occurred while joining.', 'Your sign-in has expired. Please sign in with Google again.'];

type SignUpResult = { user?: User | null; error?: string };

const giveUp = () => new Promise<'slow'>(resolve => setTimeout(() => resolve('slow'), GIVE_UP_MS));

const addressOf = (step: OnboardingStep) => (step === 'start' ? '/onboarding' : `/onboarding?step=${step}`);

function Onboarding() {
    const router = useRouter();
    const step = stepFromParam(useSearchParams().get('step'));
    const { user, loading: sessionLoading, setUser } = useAuth();
    const { t } = useLocale();
    const shortScreen = useShortScreen();

    /** `email` is the sign-in id: an email, or a phone number for a password sign-up. */
    const [who, setWho] = useState<{ email: string; name: string } | null>(null);
    const [plan, setPlan] = useState<DietPlanId>(DEFAULT_DIET_PLAN);
    const [houseCode, setHouseCode] = useState('');
    const [housePin, setHousePin] = useState('');
    const [resumed, setResumed] = useState(false);
    const [busy, setBusy] = useState<'create' | 'join' | null>(null);
    const [problem, setProblem] = useState<OnboardingProblem | null>(null);
    /** The server's own words, when it said why (a suspended account or household). */
    const [detail, setDetail] = useState('');
    const [joinInvalid, setJoinInvalid] = useState(false);
    const [online, setOnline] = useState(true);
    const done = useRef(false);
    /** Set at once, unlike `busy`, so a fast double tap sends one request. */
    const working = useRef(false);
    /** The sign-up request still running, if we stopped waiting for it. */
    const running = useRef<{ kind: 'create' | 'join'; request: Promise<SignUpResult>; waitedAgain: boolean } | null>(null);

    const clearMessages = useCallback(() => {
        // An expired sign-up stays expired on every screen.
        setProblem(p => (p === 'expired' ? p : null));
        setDetail('');
        setJoinInvalid(false);
        setResumed(false);
    }, []);

    // Screens are kept in the address, so the phone's Back button steps back
    // through them. Native history, not the router: it must work offline.
    const go = (next: OnboardingStep) => {
        clearMessages();
        window.history.pushState({ wtcStep: true }, '', addressOf(next));
    };
    const back = () => {
        clearMessages();
        if ((window.history.state as { wtcStep?: boolean } | null)?.wtcStep) window.history.back();
        else window.history.replaceState(null, '', addressOf('start'));
    };

    // Who is signing up, and the answers they already gave on this device.
    const started = useRef(false);
    useEffect(() => {
        if (started.current) return;
        started.current = true;
        (async () => {
            const onThisDevice = stored(PENDING_EMAIL);
            const pending = await pendingSignup();
            if (done.current) return;
            const email = pending?.login ?? pending?.email ?? onThisDevice;
            if (!email) {
                router.replace('/login');
                return;
            }
            const draft = readDraft(stored(DRAFT_KEY), email, Date.now());
            if (draft) {
                if (isDietPlanId(draft.plan)) setPlan(draft.plan);
                if (draft.houseCode) setHouseCode(draft.houseCode);
                const here = stepFromParam(new URLSearchParams(window.location.search).get('step'));
                if (here === 'start' && draft.step !== 'start') {
                    window.history.pushState({ wtcStep: true }, '', addressOf(draft.step));
                    setResumed(true);
                }
            }
            setWho({ email, name: pending?.displayName ?? stored(PENDING_NAME) ?? '' });
            if (pending === null) setProblem('expired');
        })();
    }, [router]);

    // Someone who already has a household doesn't need onboarding.
    useEffect(() => {
        if (sessionLoading || !user || done.current) return;
        done.current = true;
        router.replace('/');
    }, [sessionLoading, user, router]);

    // Keep the answers as they are given (never the House PIN).
    useEffect(() => {
        if (!who || done.current) return;
        try {
            localStorage.setItem(DRAFT_KEY, serializeDraft({ email: who.email, step, plan, houseCode, at: Date.now() }));
        } catch { /* storage unavailable */ }
    }, [who, step, plan, houseCode]);

    useEffect(() => {
        const update = () => {
            setOnline(navigator.onLine);
            if (navigator.onLine) setProblem(p => (p === 'offline' ? null : p));
        };
        update();
        window.addEventListener('online', update);
        window.addEventListener('offline', update);
        return () => {
            window.removeEventListener('online', update);
            window.removeEventListener('offline', update);
        };
    }, []);

    const finish = (signedIn: User, kind: 'create' | 'join') => {
        if (done.current) return;
        done.current = true;
        forget([...PENDING_KEYS, DRAFT_KEY]);
        setUser(signedIn);
        // They may already have had a household (a double sign-up), so the
        // welcome page follows who they turned out to be, not what they tapped.
        router.replace(kind === 'join' || signedIn.role !== 'user' ? '/welcome?joined=1' : `/welcome?plan=${encodeURIComponent(plan)}`);
    };

    const signUp = (kind: 'create' | 'join', me: { email: string; name: string }): Promise<SignUpResult> => {
        const name = me.name || undefined;
        const photo = stored(PENDING_PHOTO) || undefined;
        const request: Promise<SignUpResult> = kind === 'create'
            ? createNewHousehold(me.email, plan, name, photo).then(created => ({ user: created }))
            : joinHousehold(me.email, houseCode, housePin, name, photo);
        const mine = { kind, request, waitedAgain: false };
        running.current = mine;
        const over = () => { if (running.current === mine) running.current = null; };
        // A late answer still counts: the household exists by then.
        request.then(r => { over(); if (r.user) finish(r.user, kind); }, over);
        return request;
    };

    /** Run a sign-up request; every way it can fail ends in a message with a way forward. */
    const run = async (kind: 'create' | 'join') => {
        if (working.current || !who) return;
        clearMessages();
        if (!navigator.onLine) {
            setProblem('offline');
            return;
        }
        working.current = true;
        setBusy(kind);
        try {
            // Server Actions run one at a time, so a second request would only
            // queue behind the first: wait for that one again instead.
            const earlier = running.current;
            if (earlier && (earlier.kind !== kind || earlier.waitedAgain)) {
                window.location.reload(); // it is stuck; a reload drops it and keeps the answers
                return;
            }
            if (earlier) earlier.waitedAgain = true;
            const request = earlier?.request ?? signUp(kind, who);

            const result = await Promise.race([request, giveUp()]);
            if (done.current) return;
            if (result === 'slow') setProblem('slow');
            else if (result.user) return finish(result.user, kind);
            else if (result.error === 'Invalid House ID or PIN.') setJoinInvalid(true);
            else {
                const expired = (await pendingSignup()) === null;
                if (!expired && result.error && !GENERIC_ERRORS.includes(result.error)) setDetail(result.error);
                setProblem(expired ? 'expired' : 'failed');
            }
        } catch (err) {
            console.error('[onboarding] sign-up request failed', err);
            if (!done.current) setProblem(navigator.onLine ? 'network' : 'offline');
        }
        working.current = false;
        if (!done.current) setBusy(null);
    };

    const signInAgain = () => {
        forget(PENDING_KEYS);
        router.replace('/login');
    };

    const switchAccount = async () => {
        forget([...PENDING_KEYS, DRAFT_KEY]);
        done.current = true;
        await Promise.all([
            endServerSession(),
            Promise.all([import('firebase/auth'), import('@/lib/firebaseAuth')])
                .then(([{ signOut }, { auth }]) => signOut(auth))
                .catch(() => { }),
        ]);
        router.replace('/login');
    };

    if (!who) return <PageLoader label={t('common.loading')} />;

    const firstName = who.name.trim().split(/\s+/)[0];
    const planName = t(`onboarding.plans.${DIET_PLANS.find(p => p.id === plan)!.key}.name`);
    const expired = problem === 'expired';
    const notice = problem
        ? <ProblemPanel problem={problem} detail={detail} />
        : !online
            ? <ProblemPanel problem="offline" />
            : resumed
                ? <p role="status" className="mb-4 text-sm font-medium text-accent-strong">{t('onboarding.resumed')}</p>
                : null;
    const signInButton = <Button size="lg" fullWidth onClick={signInAgain}>{t('onboarding.signInAgain')}</Button>;

    if (busy) {
        return (
            <OnboardingShell screen="busy" step={2} plan={plan} onBack={() => { }} backDisabled title={t(`onboarding.preparing.${busy}Title`)}>
                <Preparing plan={plan} kind={busy} />
            </OnboardingShell>
        );
    }

    if (step === 'plan') {
        return (
            <OnboardingShell
                screen="plan"
                step={2}
                plan={plan}
                onBack={back}
                title={t('onboarding.planTitle')}
                subtitle={t('onboarding.planSubtitle')}
                footer={expired ? signInButton : (
                    <>
                        {!shortScreen && <PlanSample plan={plan} />}
                        <Button size="lg" fullWidth onClick={() => run('create')}>
                            {problem ? t('common.retry') : t('onboarding.planContinue', { plan: planName })}
                        </Button>
                    </>
                )}
            >
                {notice}
                <PlanPicker value={plan} onChange={setPlan} />
                {shortScreen && <div className="mt-6"><PlanSample plan={plan} /></div>}
            </OnboardingShell>
        );
    }

    if (step === 'join') {
        return (
            <OnboardingShell
                screen="join"
                step={2}
                plan={plan}
                onBack={back}
                title={t('onboarding.joinTitle')}
                subtitle={t('onboarding.joinSubtitle')}
                footer={expired ? signInButton : (
                    <Button size="lg" fullWidth type="submit" form={JOIN_FORM_ID}>
                        {problem ? t('common.retry') : t('onboarding.joinSubmit')}
                    </Button>
                )}
            >
                {notice}
                <JoinForm
                    code={houseCode}
                    pin={housePin}
                    onCode={v => { setHouseCode(v); setJoinInvalid(false); }}
                    onPin={v => { setHousePin(v); setJoinInvalid(false); }}
                    onSubmit={() => { if (!expired) run('join'); }}
                    invalid={joinInvalid}
                />
            </OnboardingShell>
        );
    }

    const choices = [
        { step: 'plan' as const, picture: <Thali plan={plan} className="w-16 shrink-0" />, title: t('onboarding.createTitle'), body: t('onboarding.createBody') },
        {
            step: 'join' as const,
            picture: <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-strong" aria-hidden="true"><Users size={26} /></span>,
            title: t('onboarding.joinTitle'),
            body: t('onboarding.joinBody'),
        },
    ];
    return (
        <OnboardingShell
            screen="start"
            step={1}
            plan={plan}
            title={firstName ? t('onboarding.greeting', { name: firstName }) : t('onboarding.greetingNoName')}
            subtitle={t('onboarding.startSubtitle')}
            footer={expired ? signInButton : undefined}
        >
            {notice}
            <div className="space-y-3">
                {choices.map(choice => (
                    <button
                        key={choice.step}
                        type="button"
                        onClick={() => go(choice.step)}
                        className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-surface p-5 text-left shadow-card transition-[border-color,background-color,box-shadow] duration-200 hover:border-accent/50 hover:bg-accent-soft/40 hover:shadow-raised"
                    >
                        {choice.picture}
                        <span className="min-w-0 flex-1">
                            <span className="block text-[17px] font-semibold text-ink">{choice.title}</span>
                            <span className="mt-0.5 block text-sm leading-snug text-ink-muted">{choice.body}</span>
                        </span>
                        <ArrowRight size={20} className="shrink-0 text-ink-subtle transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                    </button>
                ))}
            </div>
            <div className="mt-8 text-center">
                <p className="text-sm text-ink-muted">
                    {t('onboarding.signedInAs')} <span className="block break-all font-medium text-ink">{who.email.includes('@') ? who.email : formatPhone(who.email)}</span>
                </p>
                <Button variant="ghost" className="mt-1" onClick={switchAccount}>{t('onboarding.useAnother')}</Button>
            </div>
        </OnboardingShell>
    );
}

export default function OnboardingPage() {
    // useSearchParams needs a Suspense boundary on a prerendered page.
    return (
        <Suspense fallback={null}>
            <Onboarding />
        </Suspense>
    );
}
