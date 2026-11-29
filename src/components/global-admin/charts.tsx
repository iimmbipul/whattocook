'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { fmtDay, fmtNumber } from './ui';

const H = 168;
const PAD = { left: 34, right: 8, top: 14, bottom: 26 };
const BAR_MAX = 24;
const RADIUS = 4;

/** A clean axis maximum (1, 2, 5 × 10ⁿ) at or above `max`. */
function niceMax(max: number): number {
    if (max <= 4) return 4;
    const exp = 10 ** Math.floor(Math.log10(max));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= max) return m * exp;
    return 10 * exp;
}

/** A column with a 4px rounded top and a square base. */
function columnPath(x: number, y: number, w: number, h: number): string {
    if (h <= 0) return '';
    const r = Math.min(RADIUS, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * One series of counts over days or weeks, as columns in the accent colour.
 * Hover, tap, or focus the chart and use ←/→ to read a value; the same
 * numbers are in the table below it.
 */
export function ColumnChart({
    buckets,
    values,
    bucketDays,
    valueLabel,
    ariaLabel,
}: {
    buckets: string[];
    values: number[];
    bucketDays: number;
    /** Plural noun for the value, e.g. "sessions". */
    valueLabel: string;
    ariaLabel: string;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const [W, setW] = useState(320);
    const [active, setActive] = useState<number | null>(null);
    const tableId = useId();
    useEffect(() => {
        const el = frame.current;
        if (!el) return;
        const observer = new ResizeObserver(([entry]) => setW(Math.max(240, Math.round(entry.contentRect.width))));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const n = Math.max(1, values.length);
    const max = niceMax(Math.max(0, ...values));
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const slot = plotW / n;
    const barW = Math.max(2, Math.min(BAR_MAX, slot - 2));
    const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
    // A midline only where it lands on a whole number (no "3" drawn at 2.5).
    const ticks = Number.isInteger(max / 2) ? [0, max / 2, max] : [0, max];
    const label = (i: number) => (bucketDays === 1 ? fmtDay(buckets[i]) : `Week of ${fmtDay(buckets[i])}`);
    const labelIdx = n <= 1 ? [0] : [0, Math.floor((n - 1) / 2), n - 1];
    const total = values.reduce((a, b) => a + b, 0);
    const shown = active ?? null;

    return (
        <div>
            <div ref={frame} className="relative">
                <svg
                    width={W}
                    height={H}
                    role="img"
                    aria-label={`${ariaLabel}. ${fmtNumber(total)} ${valueLabel} in total.`}
                    tabIndex={0}
                    className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onKeyDown={e => {
                        if (e.key === 'ArrowRight') { e.preventDefault(); setActive(a => Math.min(n - 1, (a ?? -1) + 1)); }
                        if (e.key === 'ArrowLeft') { e.preventDefault(); setActive(a => Math.max(0, (a ?? n) - 1)); }
                        if (e.key === 'Escape') setActive(null);
                    }}
                    onBlur={() => setActive(null)}
                    onMouseLeave={() => setActive(null)}
                >
                    {ticks.map(t => (
                        <g key={t}>
                            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeWidth={1} />
                            <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-ink-subtle)" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtNumber(Math.round(t))}</text>
                        </g>
                    ))}
                    {values.map((v, i) => {
                        const x = PAD.left + i * slot + (slot - barW) / 2;
                        return (
                            <g key={buckets[i] ?? i}>
                                <path d={columnPath(x, y(v), barW, PAD.top + plotH - y(v))} fill="var(--color-accent)" opacity={shown === null || shown === i ? 1 : 0.45} />
                                {/* The hit target is the whole slot, taller than the bar. */}
                                <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setActive(i)} onClick={() => setActive(i)} />
                            </g>
                        );
                    })}
                    {labelIdx.map(i => (
                        <text key={i} x={PAD.left + i * slot + slot / 2} y={H - 8} fontSize={11} fill="var(--color-ink-subtle)" textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}>
                            {buckets[i] ? fmtDay(buckets[i]) : ''}
                        </text>
                    ))}
                </svg>
                {shown !== null && values[shown] !== undefined && (
                    <div
                        className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-raised"
                        style={{ left: Math.min(W - 70, Math.max(70, PAD.left + shown * slot + slot / 2)) }}
                        role="status"
                    >
                        <span className="block text-sm font-semibold text-ink">{fmtNumber(values[shown])} {valueLabel}</span>
                        <span className="text-ink-muted">{label(shown)}</span>
                    </div>
                )}
            </div>
            <details className="mt-1 text-[13px]">
                <summary className="cursor-pointer text-ink-muted hover:text-ink">View as table</summary>
                <div className="mt-2 max-h-56 overflow-auto rounded-lg border border-line">
                    <table id={tableId} className="w-full text-left">
                        <thead className="bg-surface-muted text-ink-muted">
                            <tr><th className="px-3 py-1.5 font-medium">{bucketDays === 1 ? 'Day' : 'Week of'}</th><th className="px-3 py-1.5 text-right font-medium capitalize">{valueLabel}</th></tr>
                        </thead>
                        <tbody>
                            {buckets.map((b, i) => (
                                <tr key={b} className="border-t border-line">
                                    <td className="px-3 py-1.5 text-ink">{fmtDay(b)}</td>
                                    <td className="px-3 py-1.5 text-right text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtNumber(values[i])}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </div>
    );
}

/** Categories ranked by count: name, value and a thin bar (values are printed, so no hover is needed). */
export function RankedBars({ items, emptyText = 'Nothing recorded in this period.', format = fmtNumber }: { items: Array<{ label: string; count: number }>; emptyText?: string; format?: (n: number) => string }) {
    if (!items.length) return <p className="py-3 text-[13px] text-ink-muted">{emptyText}</p>;
    const max = Math.max(1, ...items.map(i => i.count));
    return (
        <ul className="space-y-2.5">
            {items.map(item => (
                <li key={item.label}>
                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className="min-w-0 truncate capitalize text-ink">{item.label}</span>
                        <span className="shrink-0 font-semibold text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{format(item.count)}</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-surface-muted">
                        <div className="h-2 rounded-full bg-accent" style={{ width: `${Math.max(2, (item.count / max) * 100)}%` }} />
                    </div>
                </li>
            ))}
        </ul>
    );
}
