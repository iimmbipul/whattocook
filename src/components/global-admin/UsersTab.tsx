'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { exportUsersCsv, getHouseOptions, listUsers } from '@/lib/globalAdmin';
import type { UserFilters } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import { SearchBox, useDebounced } from './HousesTab';
import {
    ENGAGEMENT, EngagementBadge, Empty, ErrorState, FilterSelect, Pagination, RoleBadge, StatusBadge,
    countOf, currentTz, fmtDate, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

export default function UsersTab({ onOpenUser, refreshKey, initialHouseId }: { onOpenUser: (uid: string) => void; refreshKey: number; initialHouseId?: string }) {
    const [text, setText] = useState('');
    const q = useDebounced(text);
    const [filters, setFilters] = useState<UserFilters>({
        houseId: initialHouseId ?? '', role: 'all', status: 'all', engagement: 'all', lastLogin: 'any', sort: 'last_active', dir: 'desc', page: 1, pageSize: 25,
    });
    const set = (patch: Partial<UserFilters>) => setFilters(f => ({ ...f, page: 1, ...patch }));
    const all = { ...filters, q, houseId: filters.houseId || undefined, tzOffsetMin: currentTz() };
    const query = useAdminQuery(() => listUsers(all), [JSON.stringify(filters), q, refreshKey]);
    const houses = useAdminQuery(() => getHouseOptions(), [refreshKey]);
    const [exporting, setExporting] = useState(false);
    const [exportMsg, setExportMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const exportCsv = async () => {
        setExporting(true);
        setExportMsg(null);
        const r = await exportUsersCsv(all).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setExporting(false);
        if (!r.ok) { setExportMsg({ ok: false, text: r.error }); return; }
        const url = URL.createObjectURL(new Blob([r.data.csv], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = r.data.filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setExportMsg({ ok: true, text: `Exported ${countOf(r.data.count, 'person', 'people')} (the current filters). Exports are recorded in the audit log.` });
    };

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
                <SearchBox value={text} onChange={v => { setText(v); setFilters(f => ({ ...f, page: 1 })); }} placeholder="Name, email or user ID" />
                <FilterSelect label="Household" className="max-w-[12rem]" value={filters.houseId ?? ''} onChange={v => set({ houseId: v })} options={[{ value: '', label: 'All households' }, ...(houses.data ?? []).map(h => ({ value: h.id, label: h.name }))]} />
                <FilterSelect label="Role" value={filters.role ?? 'all'} onChange={v => set({ role: v })} options={[{ value: 'all', label: 'All' }, { value: 'user', label: 'Owners' }, { value: 'member', label: 'Members' }, { value: 'cook', label: 'Cooks' }]} />
                <FilterSelect label="Account" value={filters.status ?? 'all'} onChange={v => set({ status: v })} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended' }, { value: 'locked', label: 'Locked' }]} />
                <FilterSelect label="Engagement" value={filters.engagement ?? 'all'} onChange={v => set({ engagement: v })} options={[{ value: 'all', label: 'All' }, ...Object.entries(ENGAGEMENT).map(([value, e]) => ({ value: value as UserFilters['engagement'] & string, label: e.label }))]} />
                <FilterSelect
                    label="Last sign-in"
                    value={filters.lastLogin ?? 'any'}
                    onChange={v => set({ lastLogin: v })}
                    options={[{ value: 'any', label: 'Any time' }, { value: 'today', label: 'Today' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: 'over30', label: 'Over 30 days ago' }, { value: 'over90', label: 'Over 90 days ago' }, { value: 'never', label: 'Never recorded' }]}
                />
                <FilterSelect
                    label="Sort by"
                    value={`${filters.sort}:${filters.dir}`}
                    onChange={v => { const [sort, dir] = v.split(':') as [UserFilters['sort'], UserFilters['dir']]; set({ sort, dir }); }}
                    options={[
                        { value: 'last_active:desc', label: 'Recently active' },
                        { value: 'last_active:asc', label: 'Least recently active' },
                        { value: 'sessions:desc', label: 'Most sessions' },
                        { value: 'logins:desc', label: 'Most sign-ins' },
                        { value: 'last_login:desc', label: 'Latest sign-in' },
                        { value: 'joined:desc', label: 'Newest' },
                        { value: 'joined:asc', label: 'Oldest' },
                        { value: 'name:asc', label: 'Name A–Z' },
                    ]}
                />
                <Button size="sm" variant="secondary" className="h-9" loading={exporting} leadingIcon={<Download size={15} aria-hidden="true" />} onClick={exportCsv}>Export CSV</Button>
            </div>
            {exportMsg && <Alert tone={exportMsg.ok ? 'success' : 'error'}>{exportMsg.text}</Alert>}

            {query.error && !query.data ? <ErrorState message={query.error} onRetry={query.reload} /> : (
                <Card className={cn('overflow-hidden transition-opacity', query.loading && query.data && 'opacity-60')}>
                    <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_120px_110px_80px_110px_130px] gap-3 border-b border-line bg-surface-muted px-4 py-2 text-xs font-medium text-ink-muted lg:grid">
                        <span>Person</span><span>Household</span><span>Role</span><span>Last sign-in</span><span className="text-right">Sessions</span><span>Last active</span><span>Engagement</span>
                    </div>
                    {!query.data ? (
                        <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>
                    ) : query.data.items.length === 0 ? (
                        <Empty title="No people match" body="Change the search or filters." />
                    ) : (
                        <ul className="divide-y divide-line">
                            {query.data.items.map(u => (
                                <li key={u.uid}>
                                    <button
                                        type="button"
                                        onClick={() => onOpenUser(u.uid)}
                                        className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-surface-muted lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_120px_110px_80px_110px_130px] lg:items-center"
                                    >
                                        <span className="min-w-0">
                                            <span className="block truncate text-sm font-semibold text-ink">{u.name}</span>
                                            <span className="block truncate text-xs text-ink-muted">{u.email ?? u.loginPhone ?? 'Phone + PIN'} · joined {fmtDate(u.createdAt)}</span>
                                        </span>
                                        <span className="text-right lg:hidden"><StatusBadge status={u.status} houseStatus={u.houseStatus} lockedUntil={u.lockedUntil} /></span>
                                        <span className="truncate text-xs text-ink-muted lg:text-[13px] lg:text-ink">{u.houseName}</span>
                                        <span className="text-right lg:text-left"><RoleBadge role={u.role} appAdmin={u.appAdmin} /></span>
                                        <span className="text-xs text-ink-muted lg:text-[13px]" title={u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : undefined}><span className="lg:hidden">Signed in </span>{fmtRelative(u.lastLoginAt).toLowerCase()}</span>
                                        <span className="text-right text-xs text-ink-muted lg:text-[13px] lg:text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtNumber(u.sessionCount)}<span className="lg:hidden"> sessions</span></span>
                                        <span className="text-xs text-ink-muted lg:text-[13px]"><span className="lg:hidden">Active </span>{fmtRelative(u.lastActiveAt).toLowerCase()}</span>
                                        <span className="flex flex-wrap justify-end gap-1 lg:justify-start">
                                            <EngagementBadge value={u.engagement} />
                                            <span className="hidden lg:inline"><StatusBadgeIfNotActive status={u.status} houseStatus={u.houseStatus} lockedUntil={u.lockedUntil} /></span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
            )}
            {query.data && (
                <Pagination page={query.data.page} pages={query.data.pages} total={query.data.total} label="people" singular="person" onPage={page => setFilters(f => ({ ...f, page }))} />
            )}
            <p className="text-xs text-ink-subtle">
                Engagement comes from activity (see Analytics for the thresholds); account status is set by admins. &ldquo;No activity yet&rdquo; means nothing has been recorded since tracking began.
            </p>
        </div>
    );
}

function StatusBadgeIfNotActive(props: { status: 'active' | 'suspended'; houseStatus: 'active' | 'suspended'; lockedUntil: number | null }) {
    if (props.status === 'active' && props.houseStatus === 'active' && !props.lockedUntil) return null;
    return <StatusBadge {...props} />;
}
