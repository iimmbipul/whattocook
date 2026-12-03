'use client';

import type { ReactNode } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { DEFAULT_DIET_PLAN } from '@/lib/dietPlans';
import { ArtPanel, Wordmark } from './OnboardingShell';
import LanguageSelect from './LanguageSelect';
import Thali from './Thali';

/** The signed-out screen: a thali, what the app does for the home, then sign-in. */
export default function WelcomeLayout({ title, children, footer }: { title: ReactNode; children: ReactNode; footer?: ReactNode }) {
    const { t } = useLocale();
    return (
        <div className="min-h-dvh bg-surface lg:grid lg:grid-cols-[minmax(0,9fr)_minmax(0,11fr)]">
            <ArtPanel plan={DEFAULT_DIET_PLAN} headline={t('login.tagline')} />

            <div className="flex min-h-dvh flex-col">
                {/* Phones: the plate sits half hidden behind the sheet below it. */}
                <div className="relative overflow-hidden bg-brand-darkest pt-[env(safe-area-inset-top)] lg:hidden">
                    <div className="mx-auto flex h-16 max-w-md items-center justify-between px-5 sm:px-6">
                        <Wordmark dark />
                        <LanguageSelect dark />
                    </div>
                    <div className="flex h-[clamp(7.5rem,25dvh,14rem)] items-start justify-center overflow-hidden">
                        <Thali plan={DEFAULT_DIET_PLAN} animate className="h-[clamp(13rem,38dvh,21rem)] w-auto shrink-0" />
                    </div>
                    <div className="absolute inset-x-0 bottom-0 h-6 rounded-t-[1.75rem] bg-surface" />
                </div>

                <div className="hidden justify-end p-6 lg:flex"><LanguageSelect /></div>

                <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-8 pt-1 sm:px-6 lg:justify-center lg:pb-24">
                    <h1 className="mb-4 text-[28px] font-bold leading-[1.15] tracking-tight text-ink sm:text-4xl">{title}</h1>
                    {children}
                    {footer && <p className="mt-5 text-center text-sm text-ink-muted">{footer}</p>}
                </main>
            </div>
        </div>
    );
}
