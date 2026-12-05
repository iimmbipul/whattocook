'use client';

import { forwardRef, useState, type InputHTMLAttributes } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { loginWithPassword, startPasswordSignup, type PasswordSignupResult } from '@/lib/auth';
import { checkSignup, PASSWORD_MIN, type SignupField } from '@/lib/loginId';
import { settleSignOut } from '@/lib/signOut';
import { useAuth } from '@/components/AuthProvider';
import { useLocale } from '@/context/LocaleContext';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { Alert, Field, TextInput, controlClass } from '@/components/ui/Field';

/** A password box with a Show/Hide button, so it can be checked on a phone. */
const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function PasswordInput({ className, ...rest }, ref) {
    const { t } = useLocale();
    const [shown, setShown] = useState(false);
    return (
        <div className="relative">
            <input ref={ref} type={shown ? 'text' : 'password'} className={cn(controlClass, 'h-11 pr-12', className)} {...rest} />
            <button
                type="button"
                onClick={() => setShown(s => !s)}
                aria-label={shown ? t('login.pw.hide') : t('login.pw.show')}
                aria-pressed={shown}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-ink-muted hover:text-ink"
            >
                {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
        </div>
    );
});

function BackButton({ onBack, disabled }: { onBack: () => void; disabled?: boolean }) {
    const { t } = useLocale();
    return (
        <Button variant="ghost" fullWidth leadingIcon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack} disabled={disabled}>
            {t('login.backToOptions')}
        </Button>
    );
}

/** Sign in with a phone number (or email) and password: owners and members who signed up that way. */
export function PasswordSignIn({ onBack, onCreate }: { onBack: () => void; onCreate: () => void }) {
    const { t } = useLocale();
    const router = useRouter();
    const { setUser } = useAuth();
    const [login, setLogin] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!login.trim() || !password) {
            setError(t('login.pw.missing'));
            return;
        }
        setLoading(true);
        setError('');
        try {
            await settleSignOut();
            const result = await loginWithPassword(login, password);
            if (result.status === 'ok') {
                setUser(result.user);
                router.replace('/');
                return;
            }
            setError(t(`login.pw.errors.${result.error}`));
        } catch {
            setError(t('login.pw.errors.failed'));
        }
        setLoading(false);
    };

    return (
        <form onSubmit={submit} className="space-y-4" noValidate>
            {error && <Alert tone="error">{error}</Alert>}
            <Field label={t('login.pw.idLabel')} required>
                <TextInput
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={login}
                    onChange={e => setLogin(e.target.value)}
                    placeholder={t('login.pw.idPlaceholder')}
                />
            </Field>
            <Field label={t('login.pw.passwordLabel')} required>
                <PasswordInput autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" size="lg" fullWidth loading={loading} loadingText={t('login.pw.submitting')}>
                {t('login.pw.submit')}
            </Button>
            <p className="text-sm text-ink-muted">{t('login.pw.forgot')}</p>
            <p className="text-sm text-ink-muted">
                {t('login.pw.noAccount')}{' '}
                <button type="button" onClick={onCreate} disabled={loading} className="font-semibold text-accent-strong underline-offset-2 hover:underline">
                    {t('login.createAccount')}
                </button>
            </p>
            <BackButton onBack={onBack} disabled={loading} />
        </form>
    );
}

type SignupError = Exclude<PasswordSignupResult, { status: 'ok' }>['error'];

/** Which field each sign-up problem belongs to; the rest are shown above the form. */
const FIELD_OF: Partial<Record<SignupError, SignupField>> = {
    name: 'name',
    phone: 'phone',
    phone_taken: 'phone',
    email: 'email',
    email_taken: 'email',
    password: 'password',
};

/**
 * Create an account with name, mobile number, an optional email and a
 * password. Nothing is saved until onboarding creates or joins a household.
 */
export function CreateAccount({ onBack, onSignIn }: { onBack: () => void; onSignIn: () => void }) {
    const { t } = useLocale();
    const router = useRouter();
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [problem, setProblem] = useState<SignupError | null>(null);

    const fieldError = (field: SignupField) =>
        problem && FIELD_OF[problem] === field ? t(`login.signup.errors.${problem}`) : undefined;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const checked = checkSignup({ name, phone, email, password });
        if (!checked.ok) {
            setProblem(checked.field);
            return;
        }
        setLoading(true);
        setProblem(null);
        try {
            await settleSignOut();
            const result = await startPasswordSignup({ name, phone, email, password });
            if (result.status === 'ok') {
                // Display only; onboarding reads who is signing up from a signed cookie.
                try {
                    localStorage.setItem('pendingRegistrationEmail', result.login);
                    localStorage.setItem('pendingRegistrationName', result.displayName);
                    localStorage.setItem('pendingRegistrationPhoto', '');
                } catch { /* storage unavailable */ }
                router.replace('/onboarding');
                return;
            }
            setProblem(result.error);
        } catch {
            setProblem('failed');
        }
        setLoading(false);
    };

    return (
        <form onSubmit={submit} className="space-y-4" noValidate>
            <p className="text-[15px] leading-snug text-ink-muted">{t('login.signup.intro')}</p>
            {problem && !FIELD_OF[problem] && <Alert tone="error">{t('login.signup.errors.failed')}</Alert>}
            <Field label={t('login.signup.nameLabel')} required error={fieldError('name')}>
                <TextInput autoComplete="name" value={name} onChange={e => setName(e.target.value)} maxLength={60} />
            </Field>
            <Field label={t('login.signup.phoneLabel')} required hint={t('login.signup.phoneHint')} error={fieldError('phone')}>
                <TextInput type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="98765 43210" />
            </Field>
            <Field label={t('login.signup.emailLabel')} hint={t('login.signup.emailHint')} error={fieldError('email')}>
                <TextInput type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} />
            </Field>
            <Field label={t('login.signup.passwordLabel')} required hint={t('login.signup.passwordHint', { count: PASSWORD_MIN })} error={fieldError('password') && t('login.signup.errors.password', { count: PASSWORD_MIN })}>
                <PasswordInput autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" size="lg" fullWidth loading={loading} loadingText={t('login.signup.submitting')}>
                {t('login.signup.submit')}
            </Button>
            <p className="text-sm text-ink-muted">
                {t('login.signup.haveAccount')}{' '}
                <button type="button" onClick={onSignIn} disabled={loading} className="font-semibold text-accent-strong underline-offset-2 hover:underline">
                    {t('login.pw.submit')}
                </button>
            </p>
            <BackButton onBack={onBack} disabled={loading} />
        </form>
    );
}
