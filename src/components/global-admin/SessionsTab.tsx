'use client';

import { useState } from 'react';
import { getSessionAnalytics } from '@/lib/globalAdmin';
import type { RangeInput } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { Card } from '@/components/ui/Card';
import { ColumnChart, RankedBars } from './charts';
import { SessionStatus } from './UserDetailDialog';
import {
    Empty, ErrorState, LoadingPanels, Pagination, Panel, RangeFilter, StatTile, TileGrid,
    currentTz, fmtDate, fmtDateTime, fmtDuration, fmtNumber, useAdminQuery,
} from './ui';

const DEVICE_LABEL: Record<string, string> = { mobile: 'Phone', tablet: 'Tablet', desktop: 'Computer', unknown: 'Unknown' };

export default function SessionsTab({ onOpenUser }: { onOpenUser: (uid: string) => void }) {
    const [range, setRange] = useState<RangeInput>({ preset: '30d', tzOffsetMin: currentTz() });
    const [page, setPage] = useState(1);
    const q = useAdminQuery(() => getSessionAnalytics(range, page), [JSON.stringify(range), page]);
    if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <LoadingPanels />;
    const s = q.data;
    const t = s.totals;

    return (
        <div className={cn('space-y-4 transition-opacity', q.loading && 'opacity-60')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] text-ink-muted">
                    A session is a stretch of use: it starts when someone opens the app or signs in, and ends at sign-out or after 30 minutes without activity.
                    {s.trackingSince ? ` Recorded from ${fmtDate(s.trackingSince)}.` : ' Nothing recorded yet.'}
                </p>
                <RangeFilter value={range} onChange={r => { setRange(r); setPage(1); }} />
            </div>
            {q.error && <ErrorState message={q.error} onRetry={q.reload} />}

            <TileGrid>
                <StatTile label="Sessions" value={fmtNumber(t.sessions)} hint="Started in this period" />
                <StatTile label="Unique people" value={fmtNumber(t.uniqueUsers)} hint={`${s.newVsReturning.newUsers} new · ${s.newVsReturning.returning} returning`} />
                <StatTile label="Online now" value={fmtNumber(t.activeNow)} hint="Heartbeat in the last 5 min" />
                <StatTile label="Average session" value={fmtDuration(t.avgDurationSec)} hint={`Median ${fmtDuration(t.medianDurationSec)}`} />
                <StatTile label="Sessions today" value={fmtNumber(t.today)} />
                <StatTile label="Last 7 days" value={fmtNumber(t.week)} />
                <StatTile label="Last 30 days" value={fmtNumber(t.month)} />
                <StatTile label="Sign-ins" value={fmtNumber(s.logins.success)} hint={`${fmtNumber(s.logins.failed)} failed · ${s.logins.perActiveUser ?? '—'} per active person`} tone={s.logins.failed > s.logins.success && s.logins.failed > 0 ? 'warning' : 'default'} />
            </TileGrid>

            <Panel title="Sessions over time" description={s.series.bucketDays === 1 ? 'Sessions started each day' : 'Sessions started each week'}>
                <ColumnChart buckets={s.series.buckets} values={s.series.sessions} bucketDays={s.series.bucketDays} valueLabel="sessions" ariaLabel="Sessions per day" />
            </Panel>

            <div className="grid gap-4 md:grid-cols-3">
                <Panel title="Devices"><RankedBars items={s.devices.map(d => ({ label: DEVICE_LABEL[d.label] ?? d.label, count: d.count }))} /></Panel>
                <Panel title="Browsers"><RankedBars items={s.browsers} /></Panel>
                <Panel title="Operating systems"><RankedBars items={s.os} /></Panel>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
                <Panel title="Sign-ins by method"><RankedBars items={s.logins.byMethod} emptyText="No sign-ins in this period." /></Panel>
                <Panel title="Failed sign-ins" description="Counted per day (UTC). Google popup problems are reported by the login page.">
                    <RankedBars items={s.logins.failures} emptyText="No failed sign-ins in this period." />
                </Panel>
            </div>

            <Panel title="Not signed in recently" description="By last recorded sign-in">
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[['Over 7 days', s.notSignedIn.d7], ['Over 30 days', s.notSignedIn.d30], ['Over 90 days', s.notSignedIn.d90], ['Never recorded', s.notSignedIn.never]].map(([label, n]) => (
                        <div key={label as string} className="rounded-xl bg-surface-muted px-3 py-2">
                            <dt className="text-xs text-ink-muted">{label}</dt>
                            <dd className="text-lg font-semibold text-ink">{fmtNumber(n as number)}</dd>
                        </div>
                    ))}
                </dl>
            </Panel>

            <Panel title="Sessions in this period" description="Newest first. Select a row to open the person.">
                {s.recent.total === 0 ? <Empty title="No sessions in this period" /> : (
                    <Card className="overflow-x-auto shadow-none">
                        <table className="w-full min-w-[680px] text-left text-[13px]">
                            <thead className="bg-surface-muted text-xs text-ink-muted">
                                <tr>
                                    <th className="px-3 py-2 font-medium">Person</th>
                                    <th className="px-3 py-2 font-medium">Started</th>
                                    <th className="px-3 py-2 font-medium">Length</th>
                                    <th className="px-3 py-2 font-medium">Device</th>
                                    <th className="px-3 py-2 font-medium">How</th>
                                    <th className="px-3 py-2 font-medium">Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {s.recent.items.map(r => (
                                    <tr key={r.id} className="cursor-pointer border-t border-line hover:bg-surface-muted" onClick={() => onOpenUser(r.uid)}>
                                        <td className="px-3 py-2">
                                            <button type="button" className="text-left font-semibold text-ink hover:underline" onClick={e => { e.stopPropagation(); onOpenUser(r.uid); }}>{r.name}</button>
                                            <span className="block text-xs text-ink-muted">{r.houseName}</span>
                                        </td>
                                        <td className="px-3 py-2 text-ink">{fmtDateTime(r.startedAt)}</td>
                                        <td className="px-3 py-2 text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(r.durationSec)}</td>
                                        <td className="px-3 py-2 text-ink-muted">{DEVICE_LABEL[r.device.type] ?? r.device.type} · {r.device.browser} · {r.device.os}</td>
                                        <td className="px-3 py-2 text-ink-muted">{r.startedWithLogin ? `Sign-in (${r.method === 'pin' ? 'PIN' : r.method === 'password' ? 'Password' : 'Google'})` : 'Returned'}</td>
                                        <td className="px-3 py-2"><SessionStatus row={r} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </Card>
                )}
                <Pagination page={s.recent.page} pages={s.recent.pages} total={s.recent.total} label="sessions" singular="session" onPage={setPage} />
            </Panel>
        </div>
    );
}
