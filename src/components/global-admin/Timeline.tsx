'use client';

import { CalendarDays, LogIn, ShieldAlert, ShoppingBasket, User as UserIcon, Home, type LucideIcon } from 'lucide-react';
import type { TimelineItem } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { Empty, fmtDateTime } from './ui';

const ICONS: Record<TimelineItem['kind'], LucideIcon> = {
    auth: LogIn,
    house: Home,
    meal: CalendarDays,
    grocery: ShoppingBasket,
    admin: ShieldAlert,
    account: UserIcon,
};

/** Newest first: what happened, when, and whether it worked. */
export default function Timeline({ items, empty }: { items: TimelineItem[]; empty: string }) {
    if (!items.length) return <Empty title={empty} />;
    return (
        <ol className="relative space-y-3 border-l border-line pl-5">
            {items.map((item, i) => {
                const Icon = ICONS[item.kind] ?? CalendarDays;
                return (
                    <li key={`${item.at}-${i}`} className="relative">
                        <span
                            className={cn(
                                'absolute -left-[31px] top-0 flex h-5 w-5 items-center justify-center rounded-full ring-4 ring-surface',
                                item.outcome === 'failed' ? 'bg-danger-soft text-danger' : item.kind === 'admin' ? 'bg-warning-soft text-warning' : 'bg-accent-soft text-accent-strong',
                            )}
                            aria-hidden="true"
                        >
                            <Icon size={11} />
                        </span>
                        <p className="text-[13px] font-semibold text-ink">
                            {item.title}
                            {item.outcome === 'failed' && <span className="sr-only"> (failed)</span>}
                        </p>
                        <p className="text-xs text-ink-muted">
                            <time dateTime={new Date(item.at).toISOString()}>{fmtDateTime(item.at)}</time>
                            {item.detail ? ` · ${item.detail}` : ''}
                        </p>
                    </li>
                );
            })}
        </ol>
    );
}
