'use client';

import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { resetMemberPassword } from '@/lib/auth';
import { formatPhone } from '@/lib/loginId';
import { useLocale } from '@/context/LocaleContext';
import type { HouseholdMember } from '@/types/meal';
import { Section } from '@/components/ui/Card';
import { Avatar } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Field';
import { CopyValue } from '@/components/ui/CopyValue';
import { useConfirm } from '@/components/ui/ConfirmDialog';

/**
 * Owner only (Admin page): members who sign in with a password. One who
 * forgot it gets a new one-time password here, shown once to pass on; they
 * can change it on their profile.
 */
export default function MemberPasswords({ members }: { members: HouseholdMember[] }) {
    const { t } = useLocale();
    const { confirm, dialog } = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [result, setResult] = useState<{ uid: string; name: string; password: string } | null>(null);
    const [error, setError] = useState('');

    const people = members.filter(m => m.role === 'member' && m.passwordLogin);
    if (people.length === 0) return null;

    const reset = async (m: HouseholdMember) => {
        const ok = await confirm({
            title: t('admin.passwords.confirmTitle', { name: m.label }),
            message: t('admin.passwords.confirmBody'),
            confirmLabel: t('admin.passwords.confirm'),
        });
        if (!ok) return;
        setBusy(m.uid);
        setError('');
        setResult(null);
        const r = await resetMemberPassword(m.uid).catch(() => null);
        setBusy(null);
        if (r?.success) setResult({ uid: m.uid, name: m.label, password: r.password });
        else setError(r?.error || t('admin.passwords.failed'));
    };

    return (
        <Section icon={<KeyRound size={18} />} title={t('admin.passwords.title')} description={t('admin.passwords.desc')}>
            {dialog}
            {error && <Alert tone="error" className="mb-3">{error}</Alert>}
            <ul className="divide-y divide-line">
                {people.map(m => (
                    <li key={m.uid} className="py-3">
                        <div className="flex items-center gap-3">
                            <Avatar name={m.label} size={36} />
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-[15px] font-medium text-ink">{m.label}</div>
                                <div className="truncate text-xs text-ink-muted">{m.email || (m.phoneNumber ? formatPhone(m.phoneNumber) : '')}</div>
                            </div>
                            <Button size="sm" variant="secondary" loading={busy === m.uid} disabled={busy !== null && busy !== m.uid} onClick={() => reset(m)}>
                                {t('admin.passwords.reset')}
                            </Button>
                        </div>
                        {result?.uid === m.uid && (
                            <div className="mt-3 space-y-2" role="status">
                                <CopyValue label={t('admin.passwords.newLabel')} value={result.password} size="lg" />
                                <p className="text-xs text-ink-muted">{t('admin.passwords.passOn', { name: result.name })}</p>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </Section>
    );
}
