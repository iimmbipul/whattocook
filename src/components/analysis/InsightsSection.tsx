'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Section } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Spinner';
import { INSIGHT_SECTIONS, type ShownInsight } from '@/lib/analysis/insights';
import { loadFoodInsights } from '@/lib/analysis/client';
import type { FoodSummary } from '@/lib/analysis/summary';
import type { AnalysisRequest, InsightsResponse } from '@/lib/analysis/types';

type State = { status: 'loading' } | { status: 'done'; result: InsightsResponse | null };
type Loaded = { key: string; result: InsightsResponse | null };

/**
 * 9. AI recommendations: asked for after the numbers show, in the app
 * language. Every insight has passed the code checks on the server; if the
 * AI can't answer, the numbers above stay and Try again is offered.
 */
export default function InsightsSection({ summary, request }: { summary: FoodSummary; request: AnalysisRequest }) {
    const { t, locale } = useLocale();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [attempt, setAttempt] = useState(0);
    const ready = summary.insights.ready;
    const key = JSON.stringify(request);
    // Another period, language or Try again asks again; until the answer comes, the section is loading.
    const loadKey = `${key}#${locale}#${attempt}`;

    useEffect(() => {
        if (!ready) return;
        let alive = true;
        loadFoodInsights(JSON.parse(key) as AnalysisRequest, locale).then(result => {
            if (alive) setLoaded({ key: loadKey, result });
        });
        return () => {
            alive = false;
        };
    }, [ready, key, locale, loadKey]);

    const state: State = loaded?.key === loadKey ? { status: 'done', result: loaded.result } : { status: 'loading' };

    const retry = (
        <Button variant="secondary" size="sm" leadingIcon={<RefreshCw size={15} aria-hidden="true" />} onClick={() => setAttempt(a => a + 1)}>
            {t('analysis.insights.retry')}
        </Button>
    );

    let body: ReactNode;
    if (!ready) {
        body = <p className="text-sm text-ink-muted">{t('analysis.insights.needs', { needed: summary.insights.needed, days: summary.insights.days })}</p>;
    } else if (state.status === 'loading') {
        body = (
            <div className="space-y-3" aria-busy="true">
                <p className="text-sm text-ink-muted">{t('analysis.insights.loading')}</p>
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
            </div>
        );
    } else if (!state.result || !state.result.ok) {
        const error = state.result && !state.result.ok ? state.result.error : 'failed';
        body = (
            <div className="space-y-3">
                <p className="text-sm text-ink-muted">{t(error === 'not-enough-data' ? 'analysis.insights.needsShort' : 'analysis.insights.unavailable')}</p>
                {error !== 'not-enough-data' && retry}
            </div>
        );
    } else {
        const { actions, sections, dropped } = state.result;
        const shown = INSIGHT_SECTIONS.filter(s => sections[s]?.length);
        body =
            actions.length === 0 && shown.length === 0 ? (
                <div className="space-y-3">
                    <p className="text-sm text-ink-muted">{t('analysis.insights.noneKept')}</p>
                    {retry}
                </div>
            ) : (
                <div className="space-y-5">
                    {actions.length > 0 && (
                        <div>
                            <h3 className="mb-2 text-sm font-semibold text-ink">{t('analysis.insights.actions')}</h3>
                            <ol className="space-y-2">
                                {actions.map((a, i) => (
                                    <Insight key={`a-${i}`} insight={a} index={i + 1} />
                                ))}
                            </ol>
                        </div>
                    )}
                    {shown.map(s => (
                        <div key={s}>
                            <h3 className="mb-2 text-sm font-semibold text-ink">{t(`analysis.insights.section.${s}`)}</h3>
                            <ul className="space-y-2">
                                {sections[s]!.map((insight, i) => (
                                    <Insight key={`${s}-${i}`} insight={insight} />
                                ))}
                            </ul>
                        </div>
                    ))}
                    {dropped > 0 && <p className="text-xs text-ink-subtle">{t('analysis.insights.dropped', { count: dropped })}</p>}
                </div>
            );
    }

    return (
        <Section icon={<Sparkles size={18} />} title={t('analysis.insights.title')} description={t('analysis.insights.description')}>
            {body}
        </Section>
    );
}

function Insight({ insight, index }: { insight: ShownInsight; index?: number }) {
    const { t } = useLocale();
    return (
        <li className="rounded-xl border border-line bg-surface-muted/40 px-3.5 py-3">
            <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold text-ink">
                    {index !== undefined && <span className="mr-1.5 tabular-nums text-accent-strong">{index}.</span>}
                    {insight.title}
                </p>
                <Badge tone={insight.confidence === 'low' ? 'warning' : 'neutral'} className="shrink-0">
                    {t(`analysis.confidence.${insight.confidence}`)}
                </Badge>
            </div>
            <p className="mt-1 text-sm text-ink">{insight.text}</p>
            {insight.action && <p className="mt-1.5 text-sm font-medium text-accent-strong">{insight.action}</p>}
        </li>
    );
}
