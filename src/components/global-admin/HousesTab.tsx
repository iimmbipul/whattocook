'use client';

import { useEffect, useState } from 'react';
import { Home, Plus, Search } from 'lucide-react';
import { createHouse, listHouses } from '@/lib/globalAdmin';
import type { HouseFilters } from '@/lib/platform/types';
import { cn } from '@/lib/cn';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Alert, Field, TextInput } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import {
    EngagementBadge, Empty, ErrorState, FilterSelect, Pagination, StatusBadge,
    fmtDate, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

/** Search text that only applies after typing pauses. */
export function useDebounced<T>(value: T, ms = 300): T {
    const [v, setV] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setV(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return v;
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
    return (
        <label className="relative flex min-w-0 flex-1 basis-56 flex-col gap-1 text-xs font-medium text-ink-muted">
            Search
            <span className="relative">
                <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-subtle" aria-hidden="true" />
                <input
                    type="search"
                    value={value}
                    onChange={e => onChange(e.target.value)}
                    placeholder={placeholder}
                    className="h-9 w-full rounded-lg border border-line bg-surface pl-8 pr-2 text-[13px] font-normal text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15"
                />
            </span>
        </label>
    );
}

export default function HousesTab({ onOpenHouse, refreshKey }: { onOpenHouse: (id: string) => void; refreshKey: number }) {
    const [text, setText] = useState('');
    const q = useDebounced(text);
    const [filters, setFilters] = useState<HouseFilters>({ status: 'all', activity: 'all', sort: 'created', dir: 'desc', page: 1, pageSize: 20 });
    const set = (patch: Partial<HouseFilters>) => setFilters(f => ({ ...f, page: 1, ...patch }));
    const query = useAdminQuery(() => listHouses({ ...filters, q }), [JSON.stringify(filters), q, refreshKey]);
    const [adding, setAdding] = useState(false);

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
                <SearchBox value={text} onChange={v => { setText(v); setFilters(f => ({ ...f, page: 1 })); }} placeholder="Owner name, email, house code" />
                <FilterSelect label="Status" value={filters.status ?? 'all'} onChange={v => set({ status: v })} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended' }]} />
                <FilterSelect label="Activity" value={filters.activity ?? 'all'} onChange={v => set({ activity: v })} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'Used in 30 days' }, { value: 'inactive', label: 'Not used in 30 days' }]} />
                <FilterSelect
                    label="Sort by"
                    value={`${filters.sort}:${filters.dir}`}
                    onChange={v => { const [sort, dir] = v.split(':') as [HouseFilters['sort'], HouseFilters['dir']]; set({ sort, dir }); }}
                    options={[
                        { value: 'created:desc', label: 'Newest' },
                        { value: 'created:asc', label: 'Oldest' },
                        { value: 'last_active:desc', label: 'Recently active' },
                        { value: 'last_active:asc', label: 'Least recently active' },
                        { value: 'sessions:desc', label: 'Most sessions (30 days)' },
                        { value: 'people:desc', label: 'Most people' },
                        { value: 'name:asc', label: 'Name A–Z' },
                    ]}
                />
                <Button size="sm" variant="secondary" className="h-9" leadingIcon={<Plus size={15} aria-hidden="true" />} onClick={() => setAdding(true)}>Add household</Button>
            </div>

            {query.error && !query.data ? <ErrorState message={query.error} onRetry={query.reload} /> : (
                <Card className={cn('overflow-hidden transition-opacity', query.loading && query.data && 'opacity-60')}>
                    <div className="hidden grid-cols-[minmax(0,2.2fr)_90px_110px_130px_110px_100px] gap-3 border-b border-line bg-surface-muted px-4 py-2 text-xs font-medium text-ink-muted md:grid">
                        <span>Household</span><span>People</span><span>Status</span><span>Engagement</span><span>Last active</span><span className="text-right">Sessions 30d</span>
                    </div>
                    {!query.data ? (
                        <div className="space-y-2 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>
                    ) : query.data.items.length === 0 ? (
                        <Empty title="No households match" body="Change the search or filters." />
                    ) : (
                        <ul className="divide-y divide-line">
                            {query.data.items.map(h => (
                                <li key={h.id}>
                                    <button
                                        type="button"
                                        onClick={() => onOpenHouse(h.id)}
                                        className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 px-4 py-3 text-left transition-colors hover:bg-surface-muted md:grid-cols-[minmax(0,2.2fr)_90px_110px_130px_110px_100px] md:items-center"
                                    >
                                        <span className="min-w-0">
                                            <span className="flex items-center gap-2">
                                                <Home size={14} className="shrink-0 text-ink-subtle" aria-hidden="true" />
                                                <span className="truncate text-sm font-semibold text-ink">{h.name}</span>
                                                {h.isOwnHouse && <Badge tone="accent">Yours</Badge>}
                                            </span>
                                            <span className="block truncate text-xs text-ink-muted">{h.ownerEmail ?? 'No owner email'}{h.houseCode ? ` · ${h.houseCode}` : ''} · since {fmtDate(h.createdAt)}</span>
                                        </span>
                                        <span className="text-right text-[13px] text-ink md:text-left" title={`${h.members} members, ${h.cooks} cooks`}>{h.people} <span className="text-ink-muted md:hidden">people</span></span>
                                        <span><StatusBadge status={h.status} /></span>
                                        <span className="text-right md:text-left"><EngagementBadge value={h.engagement} /></span>
                                        <span className="text-xs text-ink-muted md:text-[13px]">{fmtRelative(h.lastActiveAt)}</span>
                                        <span className="text-right text-xs text-ink-muted md:text-[13px] md:text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtNumber(h.sessions30)}<span className="md:hidden"> sessions</span></span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
            )}
            {query.data && (
                <Pagination page={query.data.page} pages={query.data.pages} total={query.data.total} label="households" singular="household" onPage={page => setFilters(f => ({ ...f, page }))} />
            )}

            <AddHouseDialog open={adding} onClose={() => setAdding(false)} onCreated={id => { setAdding(false); query.reload(); onOpenHouse(id); }} />
        </div>
    );
}

function AddHouseDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const submit = async () => {
        setBusy(true);
        setError(null);
        const r = await createHouse(email).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setBusy(false);
        if (!r.ok) { setError(r.error); return; }
        setEmail('');
        onCreated(r.data.id);
    };
    return (
        <Dialog
            open={open}
            onClose={() => !busy && onClose()}
            size="sm"
            title="Add a household"
            description="Creates an empty household owned by this Google account. They sign in with Google to start using it."
            footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button loading={busy} disabled={!email.includes('@')} onClick={submit}>Create household</Button></>}
        >
            <form onSubmit={e => { e.preventDefault(); if (email.includes('@')) submit(); }} className="space-y-3">
                <Field label="Owner's Google email" required>
                    <TextInput type="email" autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com" />
                </Field>
                {error && <Alert tone="error">{error}</Alert>}
            </form>
        </Dialog>
    );
}
