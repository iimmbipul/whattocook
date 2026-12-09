import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface BarRow {
    key: string;
    label: ReactNode;
    /** Null for "not known": an empty track, never a zero bar. */
    value: number | null;
    /** The value as text, e.g. "18 g over 21 meals". */
    display: ReactNode;
}

/**
 * Horizontal bars with their values written out, so nothing rests on the bar
 * length alone. `max` defaults to the largest value.
 */
export function BarRows({ rows, max, color = 'var(--color-series-dish)', className }: { rows: BarRow[]; max?: number; color?: string; className?: string }) {
    const top = max ?? Math.max(1, ...rows.map(r => r.value ?? 0));
    return (
        <ul className={cn('space-y-2.5', className)}>
            {rows.map(row => (
                <li key={row.key}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate text-ink">{row.label}</span>
                        <span className="shrink-0 tabular-nums text-ink-muted">{row.display}</span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
                        {row.value !== null && row.value > 0 && (
                            <div className="h-full rounded-full" style={{ width: `${Math.min(100, (row.value / top) * 100)}%`, background: color }} />
                        )}
                    </div>
                </li>
            ))}
        </ul>
    );
}

/** One stacked bar of shares (protein, carbs, fat), each part labelled. */
export function SplitBar({ parts, label }: { parts: { key: string; label: string; percent: number; color: string }[]; label: string }) {
    const total = parts.reduce((s, p) => s + p.percent, 0) || 1;
    return (
        <div>
            <p className="mb-1 text-xs font-medium text-ink-muted">{label}</p>
            <div className="flex h-3 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
                {parts.map(p => (
                    <div key={p.key} style={{ width: `${(p.percent / total) * 100}%`, background: p.color }} />
                ))}
            </div>
            <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
                {parts.map(p => (
                    <span key={p.key} className="inline-flex items-center gap-1.5">
                        <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} aria-hidden="true" />
                        {p.label} <span className="font-semibold tabular-nums">{p.percent}%</span>
                    </span>
                ))}
            </p>
        </div>
    );
}
