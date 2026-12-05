'use client';

import { useState } from 'react';
import { Laptop, Smartphone, Tablet, HelpCircle } from 'lucide-react';
import { getUserDetail, resetUserPassword, setUserStatus, unlockUser } from '@/lib/globalAdmin';
import type { SessionRow } from '@/lib/platform/types';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Spinner';
import StatusDialog from './StatusDialog';
import Timeline from './Timeline';
import {
    EngagementBadge, ErrorState, RoleBadge, StatusBadge,
    currentTz, fmtDate, fmtDateTime, fmtDuration, fmtNumber, fmtRelative, useAdminQuery,
} from './ui';

const DEVICE_ICON = { mobile: Smartphone, tablet: Tablet, desktop: Laptop, unknown: HelpCircle };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-[13px] last:border-0">
            <dt className="shrink-0 text-ink-muted">{label}</dt>
            <dd className="min-w-0 break-words text-right font-medium text-ink">{children}</dd>
        </div>
    );
}

const methodName = (method: string | null | undefined) =>
    method === 'pin' ? 'PIN' : method === 'password' ? 'Password' : method === 'google' ? 'Google' : (method ?? 'Other');

/** A password set by a reset, shown once to pass on. */
function OneTimePassword({ password, who }: { password: string; who: string }) {
    const [copied, setCopied] = useState(false);
    const copy = () => {
        navigator.clipboard?.writeText(password).then(() => setCopied(true), () => { });
    };
    return (
        <Alert tone="success">
            <p>New password for {who}. Pass it on now: it won&apos;t be shown again. They can change it on their profile.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="rounded-lg bg-surface px-3 py-1.5 font-mono text-base font-semibold tracking-wider text-ink">{password}</code>
                <Button size="sm" variant="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
            </div>
        </Alert>
    );
}

export function SessionStatus({ row }: { row: SessionRow }) {
    if (row.status === 'active') return <Badge tone="success">Online</Badge>;
    if (row.status === 'idle') return <Badge tone="neutral">Idle</Badge>;
    return <span className="text-xs text-ink-muted">{row.endReason === 'logout' ? 'Signed out' : row.endReason === 'timeout' ? 'Timed out' : row.endReason === 'signed_in_again' ? 'Signed in again' : 'Ended'}</span>;
}

export default function UserDetailDialog({ uid, onClose, onOpenHouse, onChanged }: { uid: string | null; onClose: () => void; onOpenHouse: (id: string) => void; onChanged: () => void }) {
    const q = useAdminQuery(() => (uid ? getUserDetail(uid, currentTz()) : Promise.resolve({ ok: false as const, error: '' })), [uid]);
    const [statusOpen, setStatusOpen] = useState(false);
    const [unlocking, setUnlocking] = useState(false);
    const [confirmReset, setConfirmReset] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [newPassword, setNewPassword] = useState<string | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const d = uid && q.data && q.data.user.uid === uid ? q.data : null;
    const u = d?.user;

    const unlock = async () => {
        if (!u) return;
        setUnlocking(true);
        const r = await unlockUser(u.uid).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setUnlocking(false);
        setMessage(r.ok ? `Unlocked. They can try their ${u.role === 'cook' ? 'PIN' : 'password'} again now.` : r.error);
        if (r.ok) { q.reload(); onChanged(); }
    };

    const resetPassword = async () => {
        if (!u) return;
        setResetting(true);
        const r = await resetUserPassword(u.uid).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setResetting(false);
        setConfirmReset(false);
        if (r.ok) {
            setNewPassword(r.data.password);
            setMessage(null);
            q.reload();
            onChanged();
        } else {
            setMessage(r.error);
        }
    };

    const close = () => {
        setMessage(null);
        setNewPassword(null);
        setConfirmReset(false);
        onClose();
    };

    return (
        <Dialog open={!!uid} onClose={close} size="lg" title={u?.name ?? 'Person'} description={u ? `${u.email ?? u.loginPhone ?? 'Signs in with phone + PIN'} · ${u.houseName}` : undefined}>
            {!d || !u ? (q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <div className="space-y-3"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>) : (
                <div className="space-y-5">
                    <div className="flex flex-wrap items-center gap-2">
                        <RoleBadge role={u.role} appAdmin={u.appAdmin} />
                        <StatusBadge status={u.status} houseStatus={u.houseStatus} lockedUntil={u.lockedUntil} />
                        <EngagementBadge value={u.engagement} />
                        <div className="ml-auto flex flex-wrap gap-2">
                            {u.lockedUntil && <Button size="sm" variant="secondary" loading={unlocking} onClick={unlock}>Unlock</Button>}
                            {u.loginPhone && !confirmReset && (
                                <Button size="sm" variant="secondary" onClick={() => { setConfirmReset(true); setNewPassword(null); setMessage(null); }}>Reset password</Button>
                            )}
                            {u.status === 'suspended' ? (
                                <Button size="sm" onClick={() => setStatusOpen(true)}>Reactivate</Button>
                            ) : (
                                <Button size="sm" variant="danger-soft" disabled={u.appAdmin} title={u.appAdmin ? 'Global admins are managed in ADMIN_EMAILS' : undefined} onClick={() => setStatusOpen(true)}>Suspend</Button>
                            )}
                        </div>
                    </div>
                    {message && <Alert tone="info">{message}</Alert>}
                    {confirmReset && (
                        <Alert tone="warning">
                            <p>Give {u.name} a new one-time password? Their current password stops working at once. You&apos;ll see the new one here once, to pass on to them.</p>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <Button size="sm" loading={resetting} onClick={resetPassword}>Set new password</Button>
                                <Button size="sm" variant="secondary" disabled={resetting} onClick={() => setConfirmReset(false)}>Cancel</Button>
                            </div>
                        </Alert>
                    )}
                    {newPassword && <OneTimePassword password={newPassword} who={u.name} />}
                    {u.status === 'suspended' && <Alert tone="warning">Suspended{u.statusReason ? `: ${u.statusReason}` : ''}. They can&apos;t sign in.</Alert>}
                    {u.houseStatus === 'suspended' && u.status !== 'suspended' && <Alert tone="warning">Their household is suspended, so they can&apos;t sign in.</Alert>}

                    <div className="grid gap-5 md:grid-cols-2">
                        <section>
                            <h3 className="mb-1 text-sm font-semibold text-ink">Profile</h3>
                            <dl>
                                <Row label="User ID"><span className="font-mono text-xs">{u.uid}</span></Row>
                                <Row label="Email">{u.email ?? '—'}</Row>
                                <Row label="Phone">{u.phone ?? '—'}</Row>
                                {u.loginPhone && <Row label="Signs in with">{u.loginPhone} + password</Row>}
                                <Row label="Household">
                                    <button type="button" className="font-medium text-accent-strong underline-offset-2 hover:underline" onClick={() => onOpenHouse(u.householdId)}>{u.houseName}</button>
                                </Row>
                                {u.houseCode && <Row label="House code">{u.houseCode}</Row>}
                                <Row label="Joined">{fmtDate(u.createdAt)}</Row>
                                <Row label="Verification">{u.role === 'cook' ? 'Phone + PIN' : u.loginPhone ? 'Phone + password (not verified)' : u.googleVerified ? 'Google-verified email' : 'Not seen signing in with Google yet'}</Row>
                            </dl>
                        </section>
                        <section>
                            <h3 className="mb-1 text-sm font-semibold text-ink">Usage</h3>
                            <dl>
                                <Row label="Last sign-in">{u.lastLoginAt ? `${fmtDateTime(u.lastLoginAt)}${u.lastLoginMethod ? ` (${methodName(u.lastLoginMethod)})` : ''}` : 'Never recorded'}</Row>
                                <Row label="Last active">{fmtDateTime(u.lastActiveAt)}</Row>
                                <Row label="Sign-ins">{fmtNumber(u.loginCount)}</Row>
                                <Row label="Sessions">{fmtNumber(u.sessionCount)} total · {u.sessions7d} in 7 days · {u.sessions30} in 30 days</Row>
                                <Row label="Active days (30 days)">{u.activeDays30}</Row>
                                <Row label="Last session">{fmtDuration(u.lastVisitDurationSec)}</Row>
                                <Row label="Average session">{fmtDuration(u.avgDurationSec)}</Row>
                                <Row label="Time in app (approx.)">{fmtDuration(u.sessionCount ? u.totalActiveSec : null)}</Row>
                                <Row label="First seen">{fmtDate(u.firstSeenAt)}</Row>
                            </dl>
                        </section>
                    </div>

                    <section>
                        <h3 className="mb-2 text-sm font-semibold text-ink">Devices</h3>
                        {d.devices.length === 0 ? <p className="text-[13px] text-ink-muted">No sessions recorded yet.</p> : (
                            <ul className="flex flex-wrap gap-2">
                                {d.devices.map(dev => {
                                    const Icon = DEVICE_ICON[dev.type] ?? HelpCircle;
                                    return (
                                        <li key={`${dev.type}-${dev.browser}-${dev.os}`} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-[13px]">
                                            <Icon size={16} className="text-ink-muted" aria-hidden="true" />
                                            <span><span className="font-semibold text-ink">{dev.browser}</span> on {dev.os} <span className="text-ink-muted">· {dev.sessions} session{dev.sessions === 1 ? '' : 's'} · {fmtRelative(dev.lastUsedAt).toLowerCase()}</span></span>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section>
                        <h3 className="mb-2 text-sm font-semibold text-ink">Sessions <span className="font-normal text-ink-muted">(latest {d.sessions.length})</span></h3>
                        {d.sessions.length === 0 ? <p className="text-[13px] text-ink-muted">No sessions recorded yet.</p> : (
                            <div className="max-h-72 overflow-auto rounded-xl border border-line">
                                <table className="w-full min-w-[520px] text-left text-[13px]">
                                    <thead className="sticky top-0 bg-surface-muted text-xs text-ink-muted">
                                        <tr><th className="px-3 py-2 font-medium">Started</th><th className="px-3 py-2 font-medium">Length</th><th className="px-3 py-2 font-medium">Device</th><th className="px-3 py-2 font-medium">How</th><th className="px-3 py-2 font-medium">Status</th></tr>
                                    </thead>
                                    <tbody>
                                        {d.sessions.map(s => (
                                            <tr key={s.id} className="border-t border-line">
                                                <td className="px-3 py-2 text-ink">{fmtDateTime(s.startedAt)}</td>
                                                <td className="px-3 py-2 text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(s.durationSec)}</td>
                                                <td className="px-3 py-2 text-ink-muted">{s.device.browser} · {s.device.os}</td>
                                                <td className="px-3 py-2 text-ink-muted">{s.startedWithLogin ? `Sign-in (${methodName(s.method)})` : 'Returned'}</td>
                                                <td className="px-3 py-2"><SessionStatus row={s} /></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="mt-1.5 text-xs text-ink-subtle">Session IDs, tokens and IP addresses are never stored or shown. Lengths are measured from heartbeats every few minutes.</p>
                    </section>

                    <section>
                        <h3 className="mb-3 text-sm font-semibold text-ink">Activity</h3>
                        <Timeline items={d.timeline} empty="No activity recorded yet" />
                    </section>
                    <p className="text-xs text-ink-subtle">Opening this page is recorded in the audit log.</p>
                </div>
            )}
            {u && (
                <StatusDialog
                    open={statusOpen}
                    onClose={() => setStatusOpen(false)}
                    target={u.name}
                    next={u.status === 'suspended' ? 'active' : 'suspended'}
                    consequence={u.status === 'suspended'
                        ? 'They can sign in again.'
                        : `${u.name} is signed out within a few minutes and can't sign in until you reactivate them. ${u.role === 'user' ? 'Only this account is blocked; to block the whole household, suspend the household.' : 'The rest of the household is not affected.'}`}
                    submit={reason => setUserStatus(u.uid, u.status === 'suspended' ? 'active' : 'suspended', reason)}
                    onDone={() => { setStatusOpen(false); q.reload(); onChanged(); }}
                />
            )}
        </Dialog>
    );
}
