'use client';

import { useState } from 'react';
import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import { getOverview } from '@/lib/globalAdmin';
import type { Alert, RangeInput } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { ColumnChart } from './charts';
import {
    Empty, ErrorState, LoadingPanels, Panel, RangeFilter, RoleBadge, StatTile, TileGrid,
    countOf, currentTz, fmtDate, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

const ALERT_STYLE: Record<Alert['level'], { icon: typeof Info; className: string }> = {
    critical: { icon: AlertOctagon, className: 'border-danger/25 bg-danger-soft text-danger' },
    warning: { icon: AlertTriangle, className: 'border-warning/20 bg-warning-soft text-warning' },
    info: { icon: Info, className: 'border-line bg-surface-muted text-ink' },
};

export default function OverviewTab({ onOpenHouse, onOpenUser }: { onOpenHouse: (id: string) => void; onOpenUser: (uid: string) => void }) {
    const [range, setRange] = useState<RangeInput>({ preset: '30d', tzOffsetMin: currentTz() });
    const q = useAdminQuery(() => getOverview(range), [JSON.stringify(range)]);
    if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <LoadingPanels count={8} />;
    const o = q.data;
    const c = o.counts;

    return (
        <div className={cn('space-y-4 transition-opacity', q.loading && 'opacity-60')}>
            {q.error && <ErrorState message={q.error} onRetry={q.reload} />}
            {o.alerts.length > 0 && (
                <ul className="space-y-2" aria-label="Alerts">
                    {o.alerts.map(a => {
                        const { icon: Icon, className } = ALERT_STYLE[a.level];
                        return (
                            <li key={a.title} className={cn('flex items-start gap-3 rounded-xl border px-4 py-3 text-sm', className)}>
                                <Icon size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <div className="min-w-0">
                                    <p className="font-semibold">{a.level === 'critical' ? 'Action needed: ' : ''}{a.title}</p>
                                    {a.detail && <p className="mt-0.5 opacity-90">{a.detail}</p>}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            <TileGrid>
                <StatTile label="Households" value={fmtNumber(c.houses)} hint={`${c.activeHouses} active · ${c.inactiveHouses} inactive (30 days)`} />
                <StatTile label="People" value={fmtNumber(c.users)} hint={`${countOf(c.owners, 'owner', 'owners')} · ${countOf(c.members, 'member', 'members')} · ${countOf(c.cooks, 'cook', 'cooks')}`} />
                <StatTile label="Online now" value={fmtNumber(o.activity.onlineNow)} hint="Heartbeat in the last 5 min" />
                <StatTile label="Active today" value={fmtNumber(o.activity.dau)} hint={`${fmtNumber(o.activity.wau)} this week · ${fmtNumber(o.activity.mau)} in 30 days`} />
                <StatTile label="Sign-ins today" value={fmtNumber(o.activity.signInsToday)} hint={`${fmtNumber(o.activity.failedSignInsToday)} failed`} tone={o.activity.failedSignInsToday >= 5 ? 'warning' : 'default'} />
                <StatTile label="Waiting for approval" value={fmtNumber(o.pending.approvals)} hint={`${fmtNumber(o.pending.needsMapping)} Milkbasket items not linked`} />
                <StatTile label="Suspended" value={fmtNumber(c.suspendedHouses + c.suspendedUsers)} hint={`${c.suspendedHouses} households · ${c.suspendedUsers} people`} tone={c.suspendedHouses + c.suspendedUsers ? 'warning' : 'default'} />
                <StatTile label="Locked accounts" value={fmtNumber(c.lockedUsers)} hint={`${c.appAdmins} global admin${c.appAdmins === 1 ? '' : 's'}`} />
            </TileGrid>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <h2 className="text-[15px] font-semibold text-ink">Trends</h2>
                <RangeFilter value={range} onChange={setRange} />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Active people" description={o.trend.bucketDays === 1 ? 'People who used the app each day' : 'People who used the app each week'}>
                    <ColumnChart buckets={o.trend.buckets} values={o.trend.activeUsers} bucketDays={o.trend.bucketDays} valueLabel="people" ariaLabel="Active people per day" />
                </Panel>
                <Panel title="New registrations" description="Accounts created (owners, members and cooks)">
                    <ColumnChart buckets={o.trend.buckets} values={o.trend.registrations} bucketDays={o.trend.bucketDays} valueLabel="accounts" ariaLabel="New accounts per day" />
                </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Recent registrations">
                    {o.recentRegistrations.length === 0 ? <Empty title="No accounts yet" /> : (
                        <ul className="divide-y divide-line">
                            {o.recentRegistrations.map(r => (
                                <li key={r.uid}>
                                    <button type="button" onClick={() => onOpenUser(r.uid)} className="flex w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-surface-muted">
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-semibold text-ink">{r.name}</p>
                                            <p className="truncate text-xs text-ink-muted">{r.email ?? r.loginPhone ?? 'Phone + PIN'} · {r.houseName}</p>
                                        </div>
                                        <RoleBadge role={r.role} />
                                        <span className="w-20 shrink-0 text-right text-xs text-ink-muted" title={fmtDate(r.createdAt)}>{fmtRelative(r.createdAt)}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>
                <Panel title="Pending requests" description="Milkbasket purchases waiting for someone in the household">
                    {o.pending.byHouse.length === 0 ? <Empty title="Nothing waiting" body="Households approve their own purchases on the Groceries page." /> : (
                        <ul className="divide-y divide-line">
                            {o.pending.byHouse.map(h => (
                                <li key={h.houseId}>
                                    <button type="button" onClick={() => onOpenHouse(h.houseId)} className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-surface-muted">
                                        <span className="truncate text-sm font-semibold text-ink">{h.houseName}</span>
                                        <span className="shrink-0 text-xs text-ink-muted">{h.approvals} to approve · {h.needsMapping} not linked</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>
            </div>
            <p className="text-xs text-ink-subtle">
                Updated {fmtRelative(o.generatedAt)}.{' '}
                {o.trackingSince ? `Usage is recorded from ${fmtDate(o.trackingSince)}.` : 'Usage tracking starts with the next sign-in or visit.'}
            </p>
        </div>
    );
}
