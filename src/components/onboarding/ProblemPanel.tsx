'use client';

import { CloudOff, Clock, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import type { OnboardingProblem } from '@/lib/onboardingFlow';

const ICONS = { offline: WifiOff, network: CloudOff, slow: RefreshCw, expired: Clock, failed: TriangleAlert };

/** What stopped the sign-up, in words that say what to do next. */
export default function ProblemPanel({ problem, detail }: { problem: OnboardingProblem; detail?: string }) {
    const { t } = useLocale();
    const Icon = ICONS[problem];
    return (
        <div role="alert" className="mb-5 flex gap-3 rounded-2xl border border-warning/25 bg-warning-soft p-4">
            <Icon size={20} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <div>
                <p className="text-[15px] font-semibold text-ink">{t(`onboarding.problem.${problem}.title`)}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-ink-muted">{detail || t(`onboarding.problem.${problem}.body`)}</p>
            </div>
        </div>
    );
}
