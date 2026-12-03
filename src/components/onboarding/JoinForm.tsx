'use client';

import { useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { cleanHouseCode, cleanHousePin, parseInvite } from '@/lib/onboardingFlow';
import { Alert, Field, TextInput } from '@/components/ui/Field';

export const JOIN_FORM_ID = 'join-household';

/** House code and PIN; pasting the whole invite message fills both. */
export default function JoinForm({
    code,
    pin,
    onCode,
    onPin,
    onSubmit,
    invalid,
}: {
    code: string;
    pin: string;
    onCode: (value: string) => void;
    onPin: (value: string) => void;
    onSubmit: () => void;
    /** The server didn't recognise this code and PIN. */
    invalid: boolean;
}) {
    const { t } = useLocale();
    const [tried, setTried] = useState(false);
    const [pasted, setPasted] = useState(false);
    const codeRef = useRef<HTMLInputElement>(null);
    const pinRef = useRef<HTMLInputElement>(null);

    const submit = (e: FormEvent) => {
        e.preventDefault();
        setTried(true);
        setPasted(false);
        if (!code) codeRef.current?.focus();
        else if (!pin) pinRef.current?.focus();
        else onSubmit();
    };

    const paste = (e: ClipboardEvent<HTMLInputElement>) => {
        const invite = parseInvite(e.clipboardData.getData('text'));
        if (!invite) return;
        e.preventDefault();
        onCode(invite.code);
        onPin(invite.pin);
        setPasted(true);
    };

    return (
        <form id={JOIN_FORM_ID} onSubmit={submit} noValidate className="space-y-5">
            {invalid && <Alert tone="error">{t('onboarding.joinInvalid')}</Alert>}
            {pasted && !invalid && <Alert tone="success">{t('onboarding.pasted')}</Alert>}
            <Field label={t('nav.houseCode')} hint={t('onboarding.codeHint')} error={tried && !code ? t('onboarding.codeMissing') : undefined} required>
                <TextInput
                    ref={codeRef}
                    value={code}
                    onChange={e => onCode(cleanHouseCode(e.target.value))}
                    onPaste={paste}
                    className="!h-14 font-mono !text-xl uppercase tracking-[0.35em]"
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="next"
                />
            </Field>
            <Field label={t('nav.housePin')} hint={t('onboarding.pinHint')} error={tried && !pin ? t('onboarding.pinMissing') : undefined} required>
                <TextInput
                    ref={pinRef}
                    value={pin}
                    onChange={e => onPin(cleanHousePin(e.target.value))}
                    onPaste={paste}
                    className="!h-14 font-mono !text-xl tracking-[0.35em]"
                    inputMode="numeric"
                    autoComplete="off"
                    enterKeyHint="go"
                />
            </Field>
        </form>
    );
}
