'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { shortDate } from '@/lib/ratings/client';
import type { SeriesView } from '@/lib/analysis/summary';
import { formatNumber, formatNutrient, unitOf } from './format';

const H = 180;
const PAD = { left: 40, right: 12, top: 14, bottom: 28 };

/** A round step for 3–4 gridlines up to `max`. */
function niceStep(max: number): number {
    const raw = max / 3;
    const power = 10 ** Math.floor(Math.log10(raw || 1));
    const n = raw / power;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power;
}

/**
 * One nutrient per day as a line. A day without a known total is a gap,
 * never a zero: incomplete days aren't plotted, and left-out days and days
 * before joining get a light band. The target, when there is one, is a
 * dashed line. Hover or tap a day for its value; the same numbers are in a
 * table for screen readers.
 */
export default function DailyChart({
    points,
    nutrient,
    target,
    color,
    label,
    ariaLabel,
}: {
    points: SeriesView[];
    nutrient: string;
    target: number | null;
    /** A CSS colour, e.g. var(--color-series-dish). */
    color: string;
    label: string;
    ariaLabel: string;
}) {
    const { t, locale } = useLocale();
    const [active, setActive] = useState<number | null>(null);
    const frame = useRef<HTMLDivElement>(null);
    const [W, setW] = useState(320);
    useEffect(() => {
        const el = frame.current;
        if (!el) return;
        const observer = new ResizeObserver(([entry]) => setW(Math.max(240, Math.round(entry.contentRect.width))));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const n = points.length;
    const known = points.filter(p => p.value !== null).map(p => p.value as number);
    const top = Math.max(...known, target ?? 0, 1);
    const step = niceStep(top * 1.1);
    const yMax = Math.ceil((top * 1.1) / step) * step;
    const ticks: number[] = [];
    for (let v = 0; v <= yMax + step / 2; v += step) ticks.push(v);
    const xStep = (W - PAD.left - PAD.right) / Math.max(1, n - 1);
    const x = (i: number) => (n === 1 ? (PAD.left + W - PAD.right) / 2 : PAD.left + i * xStep);
    const y = (v: number) => PAD.top + (1 - v / yMax) * (H - PAD.top - PAD.bottom);

    let d = '';
    let open = false;
    points.forEach((p, i) => {
        if (p.value === null) {
            open = false;
            return;
        }
        d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
        open = true;
    });

    const labelled = n > 1 ? [0, Math.floor((n - 1) / 2), n - 1] : n === 1 ? [0] : [];
    const tip = active !== null ? points[active] : null;
    const statusText = (p: SeriesView) =>
        p.value !== null ? formatNutrient(nutrient, p.value, locale) : t(`analysis.chart.status.${p.status}`);
    const band = (p: SeriesView) => p.status === 'excluded' || p.status === 'before_join';
    const unit = unitOf(nutrient);

    return (
        <div>
            <p className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-1.5">
                    <svg width="22" height="10" aria-hidden="true">
                        <line x1="1" x2="21" y1="5" y2="5" stroke={color} strokeWidth={2} strokeLinecap="round" />
                    </svg>
                    {label}
                </span>
                {target !== null && (
                    <span className="inline-flex items-center gap-1.5">
                        <svg width="22" height="10" aria-hidden="true">
                            <line x1="1" x2="21" y1="5" y2="5" stroke="var(--color-ink-subtle)" strokeWidth={1.5} strokeDasharray="4 3" />
                        </svg>
                        {t('analysis.chart.target', { value: formatNutrient(nutrient, target, locale) })}
                    </span>
                )}
                {points.some(band) && (
                    <span className="inline-flex items-center gap-1.5">
                        <span className="inline-block h-2.5 w-3 rounded-sm bg-surface-muted ring-1 ring-line" aria-hidden="true" />
                        {t('analysis.chart.leftOut')}
                    </span>
                )}
            </p>

            <div ref={frame} className="relative" onMouseLeave={() => setActive(null)}>
                <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={ariaLabel}>
                    {points.map((p, i) =>
                        band(p) ? (
                            <rect
                                key={`band-${p.date}`}
                                x={x(i) - Math.max(xStep, 4) / 2}
                                y={PAD.top}
                                width={Math.max(xStep, 4)}
                                height={H - PAD.top - PAD.bottom}
                                fill="var(--color-surface-muted)"
                            />
                        ) : null,
                    )}
                    {ticks.map(v => (
                        <g key={v}>
                            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeWidth={1} />
                            <text x={PAD.left - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--color-ink-subtle)">
                                {formatNumber(v, locale, unit === 'mcg' ? 1 : 0)}
                            </text>
                        </g>
                    ))}
                    {labelled.map(i => (
                        <text key={i} x={x(i)} y={H - 8} textAnchor={n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} fontSize={11} fill="var(--color-ink-subtle)">
                            {shortDate(points[i].date, locale)}
                        </text>
                    ))}
                    {target !== null && (
                        <line x1={PAD.left} x2={W - PAD.right} y1={y(target)} y2={y(target)} stroke="var(--color-ink-subtle)" strokeWidth={1.5} strokeDasharray="4 3" />
                    )}
                    {tip && active !== null && (
                        <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--color-line-strong)" strokeWidth={1} />
                    )}
                    <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    {points.map((p, i) => {
                        if (p.value === null) return null;
                        // A lone known day between gaps still shows as a dot.
                        const lone = points[i - 1]?.value == null && points[i + 1]?.value == null;
                        return (
                            <circle
                                key={p.date}
                                cx={x(i)}
                                cy={y(p.value)}
                                r={active === i || lone || n <= 31 ? 3.5 : 0}
                                fill={color}
                                stroke="var(--color-surface)"
                                strokeWidth={1.5}
                            />
                        );
                    })}
                    {points.map((p, i) => (
                        <rect
                            key={`hit-${p.date}`}
                            x={x(i) - Math.max(xStep, 8) / 2}
                            y={PAD.top}
                            width={Math.max(xStep, 8)}
                            height={H - PAD.top - PAD.bottom}
                            fill="transparent"
                            onMouseEnter={() => setActive(i)}
                            onClick={() => setActive(i)}
                        />
                    ))}
                </svg>

                {tip && active !== null && (
                    <div
                        className="pointer-events-none absolute top-1 z-10 w-44 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-raised"
                        style={{
                            left: `${(x(active) / W) * 100}%`,
                            transform: active > n / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
                        }}
                    >
                        <p className="font-semibold text-ink">{shortDate(tip.date, locale)}</p>
                        <p className={tip.value !== null ? 'mt-1 font-semibold tabular-nums text-ink' : 'mt-1 text-ink-muted'}>{statusText(tip)}</p>
                    </div>
                )}
            </div>

            <details className="mt-2 text-sm">
                <summary className="cursor-pointer font-semibold text-accent-strong">{t('analysis.chart.showTable')}</summary>
                <table className="mt-2 w-full text-left text-sm">
                    <thead className="text-xs text-ink-muted">
                        <tr>
                            <th className="py-1 font-medium">{t('analysis.chart.day')}</th>
                            <th className="py-1 text-right font-medium">{label}</th>
                        </tr>
                    </thead>
                    <tbody className="tabular-nums text-ink">
                        {points.map(p => (
                            <tr key={p.date} className="border-t border-line">
                                <td className="py-1">{shortDate(p.date, locale)}</td>
                                <td className={p.value === null ? 'py-1 text-right text-ink-muted' : 'py-1 text-right'}>{statusText(p)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </details>
        </div>
    );
}
