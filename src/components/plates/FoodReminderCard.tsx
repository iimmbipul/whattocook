'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Card } from '@/components/ui/Card';
import { Button, buttonClass } from '@/components/ui/Button';
import { loadFoodReminder } from '@/lib/consumption/client';
import { snoozeFoodReminder } from '@/lib/analysis/actions';

/**
 * The weekly "check what you ate" card on the dashboard, for people who
 * switched the reminder on in their food profile. It shows when a week has
 * passed since they last opened What I ate; "Not now" hides it for two
 * days. Corrections stay optional.
 */
export default function FoodReminderCard() {
    const { t } = useLocale();
    const [show, setShow] = useState(false);

    useEffect(() => {
        let alive = true;
        loadFoodReminder().then(r => {
            if (alive) setShow(r.show);
        });
        return () => {
            alive = false;
        };
    }, []);

    if (!show) return null;
    return (
        <Card className="mb-4 flex flex-wrap items-center gap-3 p-4">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-strong" aria-hidden="true">
                <ClipboardCheck size={18} />
            </span>
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">{t('whatIAte.reminder.title')}</p>
                <p className="text-xs text-ink-muted">{t('whatIAte.reminder.body')}</p>
            </div>
            <div className="flex gap-2">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                        setShow(false);
                        void snoozeFoodReminder().catch(() => false);
                    }}
                >
                    {t('whatIAte.reminder.later')}
                </Button>
                <Link href="/my-plates?tab=eaten" className={buttonClass('soft', 'sm')}>
                    {t('whatIAte.reminder.check')}
                </Link>
            </div>
        </Card>
    );
}
