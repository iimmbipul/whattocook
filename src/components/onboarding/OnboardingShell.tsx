'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, UtensilsCrossed } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import type { DietPlanId } from '@/lib/dietPlans';
import { cn } from '@/lib/cn';
import { IconButton } from '@/components/ui/Button';
import LanguageSelect from './LanguageSelect';
import Thali from './Thali';

export function Wordmark({ dark = false }: { dark?: boolean }) {
    return (
        <span className="flex items-center gap-2">
            <span className={cn('flex h-9 w-9 items-center justify-center rounded-xl', dark ? 'bg-white/10 text-brand-light' : 'bg-brand-darkest text-brand-light')}>
                <UtensilsCrossed size={18} strokeWidth={2.25} aria-hidden="true" />
            </span>
            <span className={cn('text-[17px] font-bold tracking-tight', dark ? 'text-white' : 'text-ink')}>
                WhatTo<span className={dark ? 'text-[#a9c7b0]' : 'text-accent'}>Cook</span>
            </span>
        </span>
    );
}

/** The picture side of the wide-screen layout. */
export function ArtPanel({ plan, headline, children }: { plan: DietPlanId; headline: ReactNode; children?: ReactNode }) {
    return (
        <aside className="sticky top-0 hidden h-dvh flex-col justify-between overflow-hidden bg-brand-darkest p-10 text-white lg:flex">
            <Wordmark dark />
            <Thali key={plan} plan={plan} animate className="mx-auto w-full max-w-[min(26rem,55vh)]" />
            <div>
                <p className="max-w-md text-2xl font-bold leading-snug tracking-tight">{headline}</p>
                {children}
            </div>
        </aside>
    );
}

/**
 * Frame for the onboarding screens: back, progress and language on top, the
 * screen's heading and content, and its main action always in reach at the
 * bottom. Wide screens add the picture beside it.
 */
export default function OnboardingShell({
    screen,
    step,
    totalSteps = 3,
    onBack,
    backDisabled,
    showProgress = !!onBack,
    title,
    subtitle,
    plan,
    footer,
    children,
}: {
    /** Changes with every screen; the new heading takes focus so it is announced. */
    screen: string;
    step: number;
    totalSteps?: number;
    onBack?: () => void;
    backDisabled?: boolean;
    /** Progress dots; by default on every screen you can go back from. */
    showProgress?: boolean;
    title: ReactNode;
    subtitle?: ReactNode;
    plan: DietPlanId;
    footer?: ReactNode;
    children: ReactNode;
}) {
    const { t } = useLocale();
    const headingRef = useRef<HTMLHeadingElement>(null);
    const shownScreen = useRef(screen);

    useEffect(() => {
        if (shownScreen.current === screen) return;
        shownScreen.current = screen;
        window.scrollTo(0, 0);
        headingRef.current?.focus({ preventScroll: true });
    }, [screen]);

    return (
        <div className="min-h-dvh bg-surface lg:grid lg:grid-cols-[minmax(0,9fr)_minmax(0,11fr)]">
            <ArtPanel plan={plan} headline={t('login.headline')} />
            <div className="flex min-h-dvh flex-col">
                <header className="sticky top-0 z-20 bg-surface/95 pt-[env(safe-area-inset-top)] backdrop-blur-sm">
                    <div className="mx-auto flex h-16 w-full max-w-xl items-center gap-3 px-4 sm:px-6">
                        {onBack
                            ? <IconButton label={t('common.back')} onClick={onBack} disabled={backDisabled} className="-ml-2"><ArrowLeft size={20} /></IconButton>
                            : !showProgress && <span className="lg:hidden"><Wordmark /></span>}
                        <div className={cn('flex flex-1 items-center gap-1.5', onBack && 'justify-center')} aria-hidden="true">
                            {showProgress && Array.from({ length: totalSteps }, (_, i) => (
                                <span key={i} className={cn('h-1.5 w-9 rounded-full transition-colors duration-300', i < step ? 'bg-accent' : 'bg-line')} />
                            ))}
                        </div>
                        <LanguageSelect />
                    </div>
                </header>

                <main className="mx-auto w-full max-w-xl flex-1 px-4 pb-8 pt-3 sm:px-6 sm:pt-6">
                    <div key={screen} className="animate-fade-in">
                        <p className="sr-only">{t('onboarding.progress', { n: step, total: totalSteps })}</p>
                        <h1 ref={headingRef} tabIndex={-1} className="text-[26px] font-bold leading-tight tracking-tight text-ink outline-none sm:text-3xl">
                            {title}
                        </h1>
                        {subtitle && <p className="mt-2 text-[15px] leading-relaxed text-ink-muted">{subtitle}</p>}
                        <div className="mt-6">{children}</div>
                    </div>
                </main>

                {footer && (
                    <div className="sticky bottom-0 z-20 border-t border-line bg-surface/95 pb-safe backdrop-blur-sm">
                        <div className="mx-auto w-full max-w-xl px-4 py-3 sm:px-6 sm:py-4">{footer}</div>
                    </div>
                )}
            </div>
        </div>
    );
}
