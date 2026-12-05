'use client';

import { useEffect, useState } from 'react';
import { getAuditLog } from '@/lib/globalAdmin';
import type { AuditEntry } from '@/lib/platform/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Spinner';
import { Empty, ErrorState, FilterSelect, fmtDateTime } from './ui';

const ACTIONS: Record<string, { label: string; tone: 'neutral' | 'warning' | 'danger' | 'success' | 'accent' }> = {
    'house.suspend': { label: 'Suspended household', tone: 'danger' },
    'house.reactivate': { label: 'Reactivated household', tone: 'success' },
    'house.create': { label: 'Created household', tone: 'accent' },
    'house.view': { label: 'Viewed household', tone: 'neutral' },
    'user.suspend': { label: 'Suspended person', tone: 'danger' },
    'user.reactivate': { label: 'Reactivated person', tone: 'success' },
    'user.unlock': { label: 'Unlocked account', tone: 'accent' },
    'user.password_reset': { label: 'Reset password', tone: 'warning' },
    'user.view': { label: 'Viewed personal details', tone: 'neutral' },
    'users.export': { label: 'Exported people (CSV)', tone: 'warning' },
    'settings.engagement': { label: 'Changed engagement thresholds', tone: 'accent' },
    'settings.announcement': { label: 'Changed announcement', tone: 'accent' },
    'maintenance.meal_dates': { label: 'Updated template dates', tone: 'warning' },
    'maintenance.copy_menu': { label: 'Copied daily menu', tone: 'warning' },
    'maintenance.hash_credentials': { label: 'Hashed credentials', tone: 'warning' },
    'maintenance.json_replace': { label: 'Replaced collection (JSON)', tone: 'danger' },
    'catalog.save': { label: 'Edited grocery catalogue', tone: 'accent' },
    'catalog.change': { label: 'Hid/showed grocery item', tone: 'accent' },
};

function Change({ before, after }: { before: Record<string, unknown> | null; after: Record<string, unknown> | null }) {
    const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
    if (!keys.length) return null;
    const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    return (
        <dl className="mt-1.5 space-y-0.5 text-xs">
            {keys.map(k => (
                <div key={k} className="flex flex-wrap gap-x-1.5">
                    <dt className="text-ink-muted">{k}:</dt>
                    <dd className="text-ink"><span className="text-ink-muted line-through">{show(before?.[k])}</span> → {show(after?.[k])}</dd>
                </div>
            ))}
        </dl>
    );
}

export default function AuditTab({ onOpenHouse, onOpenUser }: { onOpenHouse: (id: string) => void; onOpenUser: (uid: string) => void }) {
    const [action, setAction] = useState('');
    const [entries, setEntries] = useState<AuditEntry[] | null>(null);
    const [next, setNext] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);

    const load = async (before?: number) => {
        const r = await getAuditLog({ action: action || undefined, before }).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        if (!r.ok) { setError(r.error); return; }
        setError(null);
        setEntries(prev => (before && prev ? [...prev, ...r.data.entries] : r.data.entries));
        setNext(r.data.next);
    };
    useEffect(() => {
        setEntries(null);
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the filter changes
    }, [action]);

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
                <p className="max-w-xl text-[13px] text-ink-muted">Every change made here, and every look at someone&apos;s personal details, with who did it and when. Kept for a year. Secrets are never recorded.</p>
                <FilterSelect label="Action" value={action} onChange={setAction} options={[{ value: '', label: 'All actions' }, ...Object.entries(ACTIONS).map(([value, a]) => ({ value, label: a.label }))]} />
            </div>
            {error && !entries ? <ErrorState message={error} onRetry={() => load()} /> : !entries ? (
                <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
            ) : entries.length === 0 ? (
                <Card><Empty title="Nothing recorded yet" body="Admin actions appear here as they happen." /></Card>
            ) : (
                <Card>
                    <ul className="divide-y divide-line">
                        {entries.map(e => {
                            const meta = ACTIONS[e.action] ?? { label: e.action, tone: 'neutral' as const };
                            const open = e.targetType === 'house' && e.targetId ? () => onOpenHouse(e.targetId!) : e.targetType === 'user' && e.targetId ? () => onOpenUser(e.targetId!) : null;
                            return (
                                <li key={e.id} className="px-4 py-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Badge tone={meta.tone}>{meta.label}</Badge>
                                        {e.targetLabel && (open ? (
                                            <button type="button" onClick={open} className="text-[13px] font-semibold text-accent-strong underline-offset-2 hover:underline">{e.targetLabel}</button>
                                        ) : <span className="text-[13px] font-semibold text-ink">{e.targetLabel}</span>)}
                                        <time className="ml-auto text-xs text-ink-muted" dateTime={new Date(e.at).toISOString()}>{fmtDateTime(e.at)}</time>
                                    </div>
                                    <p className="mt-1 text-xs text-ink-muted">by {e.actorEmail ?? e.actorName ?? e.actorUid}{e.note ? ` · ${e.note}` : ''}</p>
                                    <Change before={e.before} after={e.after} />
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            )}
            {error && entries && <p className="text-[13px] text-danger">{error}</p>}
            {next && (
                <div className="flex justify-center">
                    <Button size="sm" variant="secondary" loading={loadingMore} onClick={async () => { setLoadingMore(true); await load(next); setLoadingMore(false); }}>Show older</Button>
                </div>
            )}
        </div>
    );
}
