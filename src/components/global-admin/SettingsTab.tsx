'use client';

import { useState } from 'react';
import { CheckCircle2, Megaphone, SlidersHorizontal, XCircle } from 'lucide-react';
import { getPlatformConfig, saveAnnouncement, saveEngagementThresholds } from '@/lib/globalAdmin';
import type { EngagementThresholds } from '@/lib/platform/types';
import { Section } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert, Field, Select, TextArea, TextInput } from '@/components/ui/Field';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import AdminJsonEditor from '@/components/AdminJsonEditor';
import { GroceryCatalogAdmin } from '@/components/grocery/GroceryAdmin';
import PlatformMaintenance from './PlatformMaintenance';
import { ErrorState, LoadingPanels, Panel, fmtDate, fmtDateTime, useAdminQuery } from './ui';

function ThresholdsForm({ value, onSaved }: { value: EngagementThresholds; onSaved: () => void }) {
    const [form, setForm] = useState({ highlyActiveDays: String(value.highlyActiveDays), activeDays: String(value.activeDays), dormantAfterDays: String(value.dormantAfterDays) });
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const save = async () => {
        setBusy(true);
        const r = await saveEngagementThresholds({
            highlyActiveDays: Number(form.highlyActiveDays), activeDays: Number(form.activeDays), dormantAfterDays: Number(form.dormantAfterDays),
        }).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setBusy(false);
        setMsg(r.ok ? { ok: true, text: 'Saved. Lists use the new thresholds now.' } : { ok: false, text: r.error });
        if (r.ok) onSaved();
    };
    const num = (key: keyof typeof form, label: string, hint: string) => (
        <Field label={label} hint={hint}>
            <TextInput type="number" inputMode="numeric" min={1} max={365} value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} />
        </Field>
    );
    return (
        <Section icon={<SlidersHorizontal size={18} />} title="Engagement thresholds" description="How people are classified from their activity. Account status is separate.">
            <div className="grid gap-3 sm:grid-cols-3">
                {num('highlyActiveDays', 'Highly active from', 'Active days out of the last 30')}
                {num('activeDays', 'Active from', 'Active days out of the last 30; fewer is occasional')}
                {num('dormantAfterDays', 'Dormant after', 'Days without activity (30 days or more is inactive)')}
            </div>
            {msg && <Alert tone={msg.ok ? 'success' : 'error'} className="mt-3">{msg.text}</Alert>}
            <div className="mt-3 flex justify-end"><Button size="sm" loading={busy} onClick={save}>Save thresholds</Button></div>
        </Section>
    );
}

function AnnouncementForm({ current, onSaved }: { current: { text: string; tone: 'info' | 'warning'; expiresAt: number | null } | null; onSaved: () => void }) {
    const { confirm, dialog } = useConfirm();
    const [text, setText] = useState(current?.text ?? '');
    const [tone, setTone] = useState<'info' | 'warning'>(current?.tone ?? 'info');
    const [until, setUntil] = useState(current?.expiresAt ? new Date(current.expiresAt).toISOString().slice(0, 10) : '');
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const publish = async (remove: boolean) => {
        if (!remove && !(await confirm({ title: 'Publish to everyone?', message: 'Everyone who is signed in sees this at the top of every page within a few minutes, until it ends or you remove it.', confirmLabel: 'Publish' }))) return;
        setBusy(true);
        const expiresAt = until ? new Date(`${until}T23:59:59`).getTime() : null;
        const r = await saveAnnouncement(remove ? null : { text, tone, expiresAt }).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setBusy(false);
        setMsg(r.ok ? { ok: true, text: remove ? 'Announcement removed.' : 'Published.' } : { ok: false, text: r.error });
        if (r.ok) { if (remove) setText(''); onSaved(); }
    };

    return (
        <Section icon={<Megaphone size={18} />} title="Announcement" description="A short message shown to everyone signed in, on every page. Each person can dismiss it.">
            {dialog}
            {current && <Alert tone="info" className="mb-3">Live now{current.expiresAt ? ` until ${fmtDate(current.expiresAt)}` : ''}: “{current.text}”</Alert>}
            <div className="space-y-3">
                <Field label="Message" hint={`${text.trim().length}/280 characters`}>
                    <TextArea value={text} maxLength={280} rows={2} onChange={e => setText(e.target.value)} placeholder="e.g. Sign-in with Google is being upgraded tonight; please reopen the app if it asks you to sign in again." />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Style">
                        <Select value={tone} onChange={e => setTone(e.target.value as 'info' | 'warning')}>
                            <option value="info">Information</option>
                            <option value="warning">Warning</option>
                        </Select>
                    </Field>
                    <Field label="Show until" hint="Optional; leave empty to show until removed">
                        <TextInput type="date" value={until} onChange={e => setUntil(e.target.value)} />
                    </Field>
                </div>
                {msg && <Alert tone={msg.ok ? 'success' : 'error'}>{msg.text}</Alert>}
                <div className="flex flex-wrap justify-end gap-2">
                    {current && <Button size="sm" variant="secondary" loading={busy} onClick={() => publish(true)}>Remove</Button>}
                    <Button size="sm" loading={busy} disabled={text.trim().length < 3} onClick={() => publish(false)}>{current ? 'Publish changes' : 'Publish'}</Button>
                </div>
            </div>
        </Section>
    );
}

export default function SettingsTab() {
    const q = useAdminQuery(() => getPlatformConfig(), []);
    if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <LoadingPanels count={4} />;
    const c = q.data;
    return (
        <div className="space-y-4">
            <Panel title="Platform health" description="Configuration checks. Values and secrets are never shown.">
                <ul className="divide-y divide-line">
                    {c.checks.map(check => (
                        <li key={check.name} className="flex items-start gap-3 py-2.5">
                            {check.ok
                                ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" aria-label="OK" />
                                : <XCircle size={18} className="mt-0.5 shrink-0 text-warning" aria-label="Needs attention" />}
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-ink">{check.name}</p>
                                <p className="text-[13px] text-ink-muted">{check.detail}</p>
                            </div>
                        </li>
                    ))}
                </ul>
            </Panel>

            <Panel title="Data kept" description="Usage records are deleted automatically.">
                <ul className="list-disc space-y-1 pl-5 text-[13px] text-ink-muted">
                    <li>Sessions, sign-in events and daily sign-in counts: {c.retentionDays} days. The audit log: a year.</li>
                    <li>Per session only the device type, browser and operating system are kept: no IP address, raw browser string, tokens or cookies.</li>
                    <li>{c.trackingSince ? `Tracking started ${fmtDateTime(c.trackingSince)}.` : 'Tracking starts with the next sign-in or visit.'} Earlier activity isn&apos;t known.</li>
                </ul>
            </Panel>

            {/* Not keyed by value: saving reloads the config without resetting the form or its message. */}
            <ThresholdsForm value={c.thresholds} onSaved={q.reload} />
            <AnnouncementForm current={c.announcement} onSaved={q.reload} />
            <PlatformMaintenance />
            <GroceryCatalogAdmin />
            <AdminJsonEditor />
        </div>
    );
}
