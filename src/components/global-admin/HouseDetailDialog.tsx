'use client';

import { useState } from 'react';
import { getHouseDetail, setHouseStatus } from '@/lib/globalAdmin';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import StatusDialog from './StatusDialog';
import Timeline from './Timeline';
import {
    EngagementBadge, ErrorState, RoleBadge, StatusBadge,
    fmtDate, fmtDateTime, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="rounded-xl bg-surface-muted px-3 py-2">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">{label}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-ink">{children}</dd>
        </div>
    );
}

export default function HouseDetailDialog({ houseId, onClose, onOpenUser, onChanged }: { houseId: string | null; onClose: () => void; onOpenUser: (uid: string) => void; onChanged: () => void }) {
    const q = useAdminQuery(() => (houseId ? getHouseDetail(houseId) : Promise.resolve({ ok: false as const, error: '' })), [houseId]);
    const [statusOpen, setStatusOpen] = useState(false);
    const d = houseId && q.data && q.data.house.id === houseId ? q.data : null;
    const h = d?.house;

    return (
        <Dialog open={!!houseId} onClose={onClose} size="lg" title={h?.name ?? 'Household'} description={h ? `Owner ${h.ownerEmail ?? h.ownerName} · since ${fmtDate(h.createdAt)}` : undefined}>
            {!d ? (q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <div className="space-y-3"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>) : (
                <div className="space-y-5">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={d.house.status} />
                        <EngagementBadge value={d.house.engagement} />
                        {d.house.milkbasket && <span className="text-xs text-ink-muted">Milkbasket auto-order on</span>}
                        <div className="ml-auto">
                            {d.house.status === 'suspended' ? (
                                <Button size="sm" onClick={() => setStatusOpen(true)}>Reactivate</Button>
                            ) : (
                                <Button size="sm" variant="danger-soft" disabled={d.house.isOwnHouse} title={d.house.isOwnHouse ? 'You can\'t suspend your own household' : undefined} onClick={() => setStatusOpen(true)}>Suspend household</Button>
                            )}
                        </div>
                    </div>
                    {d.house.status === 'suspended' && (
                        <Alert tone="warning">
                            Suspended{d.house.statusChangedAt ? ` ${fmtDateTime(d.house.statusChangedAt)}` : ''}{d.house.statusChangedBy ? ` by ${d.house.statusChangedBy}` : ''}.
                            {d.house.statusReason ? ` Reason: ${d.house.statusReason}` : ''} Nobody in it can sign in.
                        </Alert>
                    )}

                    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <Fact label="People">{d.house.people} <span className="text-xs font-normal text-ink-muted">({d.house.members} members, {d.house.cooks} cooks)</span></Fact>
                        <Fact label="Active (30 days)">{d.house.activeUsers30}</Fact>
                        <Fact label="Sessions (30 days)">{fmtNumber(d.house.sessions30)}</Fact>
                        <Fact label="Last active">{fmtRelative(d.house.lastActiveAt)}</Fact>
                        <Fact label="House code">{d.house.houseCode ?? '—'}</Fact>
                        <Fact label="Diet plan">{d.house.dietCategory ?? '—'}</Fact>
                        <Fact label="Waiting approval">{d.pending.approvals}</Fact>
                        <Fact label="Household ID"><span className="break-all font-mono text-xs">{d.house.id}</span></Fact>
                    </dl>

                    <section>
                        <h3 className="mb-2 text-sm font-semibold text-ink">People</h3>
                        <ul className="divide-y divide-line rounded-xl border border-line">
                            {d.people.map(p => (
                                <li key={p.uid}>
                                    <button type="button" onClick={() => onOpenUser(p.uid)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-muted">
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-sm font-semibold text-ink">{p.name}</span>
                                            <span className="block truncate text-xs text-ink-muted">{p.email ?? p.loginPhone ?? 'Phone + PIN'} · last active {fmtRelative(p.lastActiveAt).toLowerCase()}</span>
                                        </span>
                                        <RoleBadge role={p.role} appAdmin={p.appAdmin} />
                                        <StatusBadge status={p.status} lockedUntil={p.lockedUntil} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>

                    <section>
                        <h3 className="mb-2 text-sm font-semibold text-ink">Recent activity</h3>
                        <p className="mb-3 text-xs text-ink-muted">Menu and grocery changes (the household keeps its latest 50), sign-ins, joins and admin actions.</p>
                        <Timeline items={d.activity} empty="No activity recorded yet" />
                    </section>
                </div>
            )}
            {d && (
                <StatusDialog
                    open={statusOpen}
                    onClose={() => setStatusOpen(false)}
                    target={d.house.name}
                    next={d.house.status === 'suspended' ? 'active' : 'suspended'}
                    consequence={d.house.status === 'suspended'
                        ? 'Everyone in the household can sign in again.'
                        : `All ${d.house.people} people in it are signed out within a few minutes and can't sign in until you reactivate it. Their data is kept.`}
                    submit={reason => setHouseStatus(d.house.id, d.house.status === 'suspended' ? 'active' : 'suspended', reason)}
                    onDone={() => { setStatusOpen(false); q.reload(); onChanged(); }}
                />
            )}
        </Dialog>
    );
}
