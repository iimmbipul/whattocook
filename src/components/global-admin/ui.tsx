'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Segmented } from '@/components/ui/Segmented';
import { Skeleton } from '@/components/ui/Spinner';
import type { AdminResult, Engagement, RangeInput } from '@/lib/platform/types';
import type { RangePreset } from '@/lib/platform/logic';

// ─── Formatting ─────────────────────────────────────────────────────────────

export const fmtNumber = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString());

export function fmtDate(ms: number | null | undefined): string {
    return ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

export function fmtDateTime(ms: number | null | undefined): string {
    return ms ? new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
}

/** "3 min ago", "yesterday", "12 days ago"; the exact time is in the title. */
export function fmtRelative(ms: number | null | undefined, now = Date.now()): string {
    if (!ms) return 'Never';
    const s = Math.round((now - ms) / 1000);
    if (s < 60) return 'Just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const d = Math.round(s / 86400);
    if (d === 1) return 'Yesterday';
    if (d < 60) return `${d} days ago`;
    return fmtDate(ms);
}

export function fmtDuration(sec: number | null | undefined): string {
    if (sec === null || sec === undefined) return '—';
    if (sec < 60) return sec <= 0 ? '< 1 min' : `${sec}s`;
    const m = Math.round(sec / 60);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    return `${h} h ${m % 60} min`;
}

/** "28 Nov" from YYYY-MM-DD. */
export function fmtDay(key: string): string {
    const d = new Date(`${key}T00:00:00`);
    return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export const roleLabel = (role: string) => (role === 'user' ? 'Owner' : role === 'member' ? 'Member' : role === 'cook' ? 'Cook' : role);

// ─── Data loading ───────────────────────────────────────────────────────────

/**
 * Load from a global admin action and reload when `deps` change. The last
 * data stays on screen while a reload runs (no flash of skeletons).
 */
export function useAdminQuery<T>(load: () => Promise<AdminResult<T>>, deps: unknown[]) {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [nonce, setNonce] = useState(0);
    const loadRef = useRef(load);
    useEffect(() => { loadRef.current = load; });
    useEffect(() => {
        let alive = true;
        setLoading(true);
        setError(null);
        loadRef.current()
            .then(r => {
                if (!alive) return;
                if (r.ok) setData(r.data);
                else setError(r.error);
            })
            .catch(() => { if (alive) setError('Could not reach the server. Check your connection and try again.'); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on the caller's deps
    }, [...deps, nonce]);
    const reload = useCallback(() => setNonce(n => n + 1), []);
    return { data, error, loading, reload, setData };
}

export function currentTz(): number {
    return new Date().getTimezoneOffset();
}

// ─── Layout pieces ──────────────────────────────────────────────────────────

export function Panel({ title, description, action, children, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
    return (
        <Card className={cn('p-4 sm:p-5', className)}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
                    {description && <p className="mt-0.5 text-[13px] text-ink-muted">{description}</p>}
                </div>
                {action}
            </div>
            {children}
        </Card>
    );
}

export function StatTile({ label, value, hint, tone = 'default' }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'default' | 'warning' | 'danger' }) {
    return (
        <Card className="p-4">
            <p className="text-[13px] font-medium text-ink-muted">{label}</p>
            <p className={cn('mt-1 text-2xl font-semibold tracking-tight', tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-ink')}>{value}</p>
            {hint && <p className="mt-0.5 text-xs text-ink-subtle">{hint}</p>}
        </Card>
    );
}

export function TileGrid({ children }: { children: ReactNode }) {
    return <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{children}</div>;
}

export function LoadingPanels({ count = 4 }: { count?: number }) {
    return (
        <div className="space-y-4" aria-busy="true" aria-label="Loading">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {Array.from({ length: count }, (_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
            </div>
            <Skeleton className="h-56 rounded-2xl" />
            <Skeleton className="h-40 rounded-2xl" />
        </div>
    );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
    return (
        <Card className="flex flex-col items-center px-6 py-10 text-center" role="alert">
            <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-danger-soft text-danger" aria-hidden="true">
                <AlertTriangle size={20} />
            </span>
            <p className="text-[15px] font-semibold text-ink">Couldn&apos;t load this</p>
            <p className="mt-1 max-w-sm text-sm text-ink-muted">{message}</p>
            {onRetry && <Button size="sm" variant="secondary" className="mt-4" leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={onRetry}>Try again</Button>}
        </Card>
    );
}

export function Empty({ title, body }: { title: string; body?: string }) {
    return (
        <div className="flex flex-col items-center px-4 py-8 text-center">
            <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted text-ink-muted" aria-hidden="true">
                <Inbox size={18} />
            </span>
            <p className="text-sm font-semibold text-ink">{title}</p>
            {body && <p className="mt-0.5 max-w-sm text-[13px] text-ink-muted">{body}</p>}
        </div>
    );
}

/** "1 person", "5 people". */
export const countOf = (n: number, singular: string, plural: string) => `${fmtNumber(n)} ${n === 1 ? singular : plural}`;

export function Pagination({ page, pages, total, onPage, label = 'results', singular = 'result' }: { page: number; pages: number; total: number; onPage: (page: number) => void; label?: string; singular?: string }) {
    if (total === 0) return null;
    return (
        <nav className="mt-3 flex items-center justify-between gap-3 text-[13px] text-ink-muted" aria-label="Pages">
            <span>{countOf(total, singular, label)} · page {page} of {pages}</span>
            <div className="flex gap-1">
                <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft size={16} aria-hidden="true" /></Button>
                <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight size={16} aria-hidden="true" /></Button>
            </div>
        </nav>
    );
}

// ─── Filters ────────────────────────────────────────────────────────────────

const PRESETS: Array<{ value: RangePreset; label: string }> = [
    { value: 'today', label: 'Today' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
    { value: '90d', label: '90 days' },
    { value: 'custom', label: 'Custom' },
];

const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Date range presets, plus a custom from–to; applies the browser's timezone. */
export function RangeFilter({ value, onChange }: { value: RangeInput; onChange: (value: RangeInput) => void }) {
    const [from, setFrom] = useState(value.from ?? '');
    const [to, setTo] = useState(value.to ?? todayKey());
    const [custom, setCustom] = useState(value.preset === 'custom');
    const valid = !!from && !!to && from <= to && to <= todayKey();
    return (
        <div className="flex flex-wrap items-center gap-2">
            <Segmented
                label="Date range"
                size="sm"
                options={PRESETS}
                value={custom ? 'custom' : value.preset}
                onChange={preset => {
                    if (preset === 'custom') { setCustom(true); return; }
                    setCustom(false);
                    onChange({ preset, tzOffsetMin: currentTz() });
                }}
            />
            {custom && (
                <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={e => { e.preventDefault(); if (valid) onChange({ preset: 'custom', from, to, tzOffsetMin: currentTz() }); }}
                >
                    <label className="sr-only" htmlFor="range-from">From</label>
                    <input id="range-from" type="date" value={from} max={to || todayKey()} onChange={e => setFrom(e.target.value)} className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink" />
                    <span className="text-[13px] text-ink-muted" aria-hidden="true">to</span>
                    <label className="sr-only" htmlFor="range-to">To</label>
                    <input id="range-to" type="date" value={to} min={from} max={todayKey()} onChange={e => setTo(e.target.value)} className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink" />
                    <Button type="submit" size="sm" variant="secondary" disabled={!valid}>Apply</Button>
                </form>
            )}
        </div>
    );
}

export function FilterSelect<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; className?: string }) {
    return (
        <label className={cn('flex flex-col gap-1 text-xs font-medium text-ink-muted', className)}>
            {label}
            <select
                value={value}
                onChange={e => onChange(e.target.value as T)}
                className="h-9 min-w-0 cursor-pointer rounded-lg border border-line bg-surface px-2 text-[13px] font-normal text-ink focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15"
            >
                {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
        </label>
    );
}

// ─── Badges ─────────────────────────────────────────────────────────────────

export const ENGAGEMENT: Record<Engagement, { label: string; tone: BadgeTone; help: string }> = {
    highly_active: { label: 'Highly active', tone: 'success', help: 'Active on many of the last 30 days' },
    active: { label: 'Active', tone: 'accent', help: 'Active on several of the last 30 days' },
    occasional: { label: 'Occasional', tone: 'neutral', help: 'Active on a few of the last 30 days' },
    inactive: { label: 'Inactive', tone: 'warning', help: 'No activity for over 30 days' },
    dormant: { label: 'Dormant', tone: 'danger', help: 'No activity for a long time' },
    no_data: { label: 'No activity yet', tone: 'neutral', help: 'Nothing recorded since tracking began' },
};

export function EngagementBadge({ value }: { value: Engagement }) {
    const e = ENGAGEMENT[value];
    return <Badge tone={e.tone} title={e.help}>{e.label}</Badge>;
}

export function StatusBadge({ status, houseStatus, lockedUntil }: { status: 'active' | 'suspended'; houseStatus?: 'active' | 'suspended'; lockedUntil?: number | null }) {
    if (status === 'suspended') return <Badge tone="danger">Suspended</Badge>;
    if (houseStatus === 'suspended') return <Badge tone="danger" title="The household is suspended">House suspended</Badge>;
    if (lockedUntil) return <Badge tone="warning" title={`Until ${fmtDateTime(lockedUntil)}`}>Locked</Badge>;
    return <Badge tone="success">Active</Badge>;
}

export function RoleBadge({ role, appAdmin }: { role: string; appAdmin?: boolean }) {
    return (
        <span className="inline-flex flex-wrap gap-1">
            <Badge tone={role === 'user' ? 'accent' : 'neutral'}>{roleLabel(role)}</Badge>
            {appAdmin && <Badge tone="warning">Global admin</Badge>}
        </span>
    );
}
