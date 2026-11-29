'use client';

import { useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { useAuth } from './AuthProvider';
import { useLocale } from '@/context/LocaleContext';
import { cn } from '@/lib/cn';

const DISMISSED_KEY = 'wtc_dismissed_announcement';

/** The platform announcement set by a global admin; each one can be dismissed once. */
export default function AnnouncementBanner() {
    const { announcement } = useAuth();
    const { t } = useLocale();
    // Announcements arrive with the first heartbeat (client-side), so reading
    // storage here can't change the server-rendered output.
    const [dismissed, setDismissed] = useState<string | null>(() => {
        try { return typeof window === 'undefined' ? null : localStorage.getItem(DISMISSED_KEY); } catch { return null; }
    });

    if (!announcement || dismissed === announcement.id) return null;
    const dismiss = () => {
        setDismissed(announcement.id);
        try { localStorage.setItem(DISMISSED_KEY, announcement.id); } catch { /* storage unavailable */ }
    };
    return (
        <div
            role="status"
            className={cn(
                'mb-4 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm',
                announcement.tone === 'warning' ? 'border-warning/20 bg-warning-soft text-warning' : 'border-line bg-surface-muted text-ink',
            )}
        >
            <Megaphone size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0 flex-1 font-medium">{announcement.text}</p>
            <button
                type="button"
                onClick={dismiss}
                className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-black/5"
                aria-label={t('common.close')}
            >
                <X size={16} aria-hidden="true" />
            </button>
        </div>
    );
}
