'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '@/context/LocaleContext';
import type { DietPlanId } from '@/lib/dietPlans';
import Thali from './Thali';

const TICK_MS = 900;
/** After this long, say that it is slow instead of letting the person wonder. */
const SLOW_AFTER_MS = 12_000;

/** Shown while the household is created or joined: the plate fills, dish by dish. */
export default function Preparing({ plan, kind }: { plan: DietPlanId; kind: 'create' | 'join' }) {
    const { t } = useLocale();
    const [ticks, setTicks] = useState(0);

    useEffect(() => {
        const timer = window.setInterval(() => setTicks(n => n + 1), TICK_MS);
        return () => window.clearInterval(timer);
    }, []);

    const stage = ticks < 2 ? 1 : ticks < 5 ? 2 : 3;
    const slow = ticks * TICK_MS >= SLOW_AFTER_MS;
    return (
        <div className="flex flex-col items-center py-6 text-center">
            <Thali plan={plan} filled={Math.min(6, ticks)} animate className="w-56 sm:w-64" />
            <div role="status" className="mt-6">
                <p className="text-lg font-semibold text-ink">{t(`onboarding.preparing.${kind}${stage}`)}</p>
                {slow && <p className="mt-1.5 max-w-xs text-sm text-ink-muted">{t('onboarding.preparing.slow')}</p>}
            </div>
        </div>
    );
}
