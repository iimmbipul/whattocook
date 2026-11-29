'use client';

import { useState } from 'react';
import { getAnalytics } from '@/lib/globalAdmin';
import type { RangeInput, RankedHouse } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { ColumnChart, RankedBars } from './charts';
import {
    ENGAGEMENT, Empty, ErrorState, LoadingPanels, Panel, RangeFilter, StatTile, TileGrid,
    currentTz, fmtDate, fmtDuration, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

function HouseList({ houses, onOpenHouse, empty }: { houses: RankedHouse[]; onOpenHouse: (id: string) => void; empty: string }) {
    if (!houses.length) return <Empty title={empty} />;
    return (
        <ul className="divide-y divide-line">
            {houses.map(h => (
                <li key={h.id}>
                    <button type="button" onClick={() => onOpenHouse(h.id)} className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-left hover:bg-surface-muted">
                        <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{h.name}</span>
                            <span className="block text-xs text-ink-muted">{h.activeUsers} of {h.people} active · last active {fmtRelative(h.lastActiveAt).toLowerCase()}</span>
                        </span>
                        <span className="shrink-0 text-[13px] font-semibold text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtNumber(h.sessions)} <span className="font-normal text-ink-muted">sessions</span></span>
                    </button>
                </li>
            ))}
        </ul>
    );
}

export default function AnalyticsTab({ onOpenHouse, onOpenUser }: { onOpenHouse: (id: string) => void; onOpenUser: (uid: string) => void }) {
    const [range, setRange] = useState<RangeInput>({ preset: '30d', tzOffsetMin: currentTz() });
    const q = useAdminQuery(() => getAnalytics(range), [JSON.stringify(range)]);
    if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <LoadingPanels />;
    const a = q.data;
    const s = a.series;
    const th = a.thresholds;

    return (
        <div className={cn('space-y-4 transition-opacity', q.loading && 'opacity-60')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] text-ink-muted">{a.trackingSince ? `Usage is recorded from ${fmtDate(a.trackingSince)}; registrations use account creation dates.` : 'No usage recorded yet; registrations use account creation dates.'}</p>
                <RangeFilter value={range} onChange={setRange} />
            </div>
            {q.error && <ErrorState message={q.error} onRetry={q.reload} />}

            <TileGrid>
                <StatTile label="Daily active (DAU)" value={fmtNumber(a.dau)} hint="Today" />
                <StatTile label="Weekly active (WAU)" value={fmtNumber(a.wau)} hint="Last 7 days" />
                <StatTile label="Monthly active (MAU)" value={fmtNumber(a.mau)} hint={a.mau ? `DAU/MAU ${Math.round((a.dau / a.mau) * 100)}%` : 'Last 30 days'} />
                <StatTile
                    label="Weekly retention"
                    value={a.retention.rate === null ? '—' : `${Math.round(a.retention.rate * 100)}%`}
                    hint={a.retention.previous ? `${a.retention.returned} of ${a.retention.previous} came back this week` : 'Nobody active the week before'}
                />
                <StatTile label="Active in period" value={fmtNumber(a.activeInRange)} hint={`${a.newVsReturning.newUsers} new · ${a.newVsReturning.returning} returning`} />
                <StatTile label="Sessions per person" value={a.usage.sessionsPerActiveUser ?? '—'} hint="Among people active in the period" />
                <StatTile label="Average session" value={fmtDuration(a.usage.avgDurationSec)} />
                <StatTile label="Time in app" value={`${fmtNumber(a.usage.totalActiveHours)} h`} hint="All people, since tracking began (approx.)" />
            </TileGrid>

            <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Active people" description={s.bucketDays === 1 ? 'Per day' : 'Per week'}>
                    <ColumnChart buckets={s.buckets} values={s.activeUsers} bucketDays={s.bucketDays} valueLabel="people" ariaLabel="Active people" />
                </Panel>
                <Panel title="Sessions" description={s.bucketDays === 1 ? 'Started per day' : 'Started per week'}>
                    <ColumnChart buckets={s.buckets} values={s.sessions} bucketDays={s.bucketDays} valueLabel="sessions" ariaLabel="Sessions" />
                </Panel>
                <Panel title="Households on the platform" description="Total at the end of each day or week">
                    <ColumnChart buckets={s.buckets} values={s.housesTotal} bucketDays={s.bucketDays} valueLabel="households" ariaLabel="Total households" />
                </Panel>
                <Panel title="New registrations" description="Accounts created">
                    <ColumnChart buckets={s.buckets} values={s.registrations} bucketDays={s.bucketDays} valueLabel="accounts" ariaLabel="New accounts" />
                </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
                <Panel title="Engagement" description="Everyone, by activity in the last 30 days">
                    <RankedBars items={a.engagement.map(e => ({ label: ENGAGEMENT[e.engagement].label, count: e.count }))} />
                    <details className="mt-3 text-xs text-ink-muted">
                        <summary className="cursor-pointer">How these are defined</summary>
                        <ul className="mt-2 list-disc space-y-1 pl-4">
                            <li>Highly active: used the app on {th.highlyActiveDays}+ of the last 30 days.</li>
                            <li>Active: {th.activeDays}–{th.highlyActiveDays - 1} days.</li>
                            <li>Occasional: 1–{th.activeDays - 1} days.</li>
                            <li>Inactive: not used for 30–{th.dormantAfterDays} days.</li>
                            <li>Dormant: not used for over {th.dormantAfterDays} days.</li>
                            <li>No activity yet: nothing recorded since tracking began.</li>
                        </ul>
                        <p className="mt-2">Change the numbers in Settings. Account status (suspended or not) is separate.</p>
                    </details>
                </Panel>
                <Panel title="Most active households"><HouseList houses={a.topHouses} onOpenHouse={onOpenHouse} empty="No activity in this period" /></Panel>
                <Panel title="Least active households"><HouseList houses={a.quietHouses} onOpenHouse={onOpenHouse} empty="No households" /></Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Most active people" description="By sessions in this period">
                    {a.topUsers.length === 0 ? <Empty title="No activity in this period" /> : (
                        <ul className="divide-y divide-line">
                            {a.topUsers.map(u => (
                                <li key={u.uid}>
                                    <button type="button" onClick={() => onOpenUser(u.uid)} className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-left hover:bg-surface-muted">
                                        <span className="min-w-0"><span className="block truncate text-sm font-semibold text-ink">{u.name}</span><span className="block truncate text-xs text-ink-muted">{u.houseName} · {u.activeDays} active day{u.activeDays === 1 ? '' : 's'}</span></span>
                                        <span className="shrink-0 text-[13px] font-semibold text-ink">{fmtNumber(u.sessions)} <span className="font-normal text-ink-muted">sessions</span></span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>
                <Panel title="Inactive and dormant accounts" description="Longest without activity first">
                    {a.dormantUsers.length === 0 ? <Empty title="None" body="Everyone with recorded activity has used the app in the last 30 days." /> : (
                        <ul className="divide-y divide-line">
                            {a.dormantUsers.map(u => (
                                <li key={u.uid}>
                                    <button type="button" onClick={() => onOpenUser(u.uid)} className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-left hover:bg-surface-muted">
                                        <span className="min-w-0"><span className="block truncate text-sm font-semibold text-ink">{u.name}</span><span className="block truncate text-xs text-ink-muted">{u.houseName}</span></span>
                                        <span className="shrink-0 text-xs text-ink-muted">last active {fmtRelative(u.lastActiveAt).toLowerCase()}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>
            </div>
        </div>
    );
}
