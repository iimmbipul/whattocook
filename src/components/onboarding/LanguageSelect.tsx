'use client';

import { Languages } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { localeLabels, supportedLocales, type SupportedLocale } from '@/lib/i18n';
import { cn } from '@/lib/cn';

/** Language choice for screens shown before the account menu exists. */
export default function LanguageSelect({ dark = false }: { dark?: boolean }) {
    const { t, locale, setLocale } = useLocale();
    return (
        <label
            className={cn(
                'relative inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold focus-within:outline-2 focus-within:outline-offset-2',
                dark ? 'bg-white/10 text-white focus-within:outline-white' : 'bg-surface-muted text-ink focus-within:outline-accent',
            )}
        >
            <Languages size={16} aria-hidden="true" />
            <span className="sr-only">{t('nav.language')}</span>
            <select
                value={locale}
                onChange={e => setLocale(e.target.value as SupportedLocale)}
                className="cursor-pointer appearance-none bg-transparent pr-1 outline-none"
            >
                {supportedLocales.map(loc => (
                    <option key={loc} value={loc} className="text-ink">{localeLabels[loc].replace('🌐 ', '')}</option>
                ))}
            </select>
        </label>
    );
}
