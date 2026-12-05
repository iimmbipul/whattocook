'use client';

import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { changeMyPassword } from '@/lib/auth';
import { isAcceptablePassword, PASSWORD_MIN } from '@/lib/loginId';
import { useLocale } from '@/context/LocaleContext';
import { Section } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert, Field, TextInput } from '@/components/ui/Field';

/**
 * Change your own password: for people who sign in with a phone number or
 * email and password, for example after the owner set a one-time password.
 */
export default function ChangePassword() {
    const { t } = useLocale();
    const [open, setOpen] = useState(false);
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<'wrong' | 'weak' | 'failed' | null>(null);
    const [done, setDone] = useState(false);

    const close = () => {
        setOpen(false);
        setCurrent('');
        setNext('');
        setProblem(null);
    };

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!isAcceptablePassword(next)) {
            setProblem('weak');
            return;
        }
        setSaving(true);
        setProblem(null);
        const result = await changeMyPassword(current, next).catch(() => ({ success: false as const, error: 'failed' as const }));
        setSaving(false);
        if (result.success) {
            close();
            setDone(true);
        } else {
            setProblem(result.error);
        }
    };

    return (
        <Section
            icon={<KeyRound size={18} />}
            title={t('account.password.title')}
            description={t('account.password.desc')}
            action={!open ? (
                <Button variant="secondary" size="sm" onClick={() => { setOpen(true); setDone(false); }}>{t('account.password.change')}</Button>
            ) : undefined}
        >
            {done && <Alert tone="success">{t('account.password.saved')}</Alert>}
            {open && (
                <form onSubmit={save} className="space-y-4" noValidate>
                    {problem === 'failed' && <Alert tone="error">{t('account.password.failed')}</Alert>}
                    <Field label={t('account.password.current')} required error={problem === 'wrong' ? t('account.password.wrong') : undefined}>
                        <TextInput type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} />
                    </Field>
                    <Field
                        label={t('account.password.new')}
                        required
                        hint={t('login.signup.passwordHint', { count: PASSWORD_MIN })}
                        error={problem === 'weak' ? t('login.signup.errors.password', { count: PASSWORD_MIN }) : undefined}
                    >
                        <TextInput type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} />
                    </Field>
                    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <Button variant="secondary" onClick={close} disabled={saving}>{t('common.cancel')}</Button>
                        <Button type="submit" loading={saving}>{t('account.password.save')}</Button>
                    </div>
                </form>
            )}
        </Section>
    );
}
