'use client';

import { useState } from 'react';
import { Copy as CopyIcon, KeyRound, RefreshCw, Wrench } from 'lucide-react';
import { updateMealDatesToCurrentMonth } from '@/lib/firestore';
import { migrateStoredCredentials } from '@/lib/adminData';
import { useLocale } from '@/context/LocaleContext';
import { Section } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Field';
import { Button } from '@/components/ui/Button';
import { useConfirm } from '@/components/ui/ConfirmDialog';

/**
 * Tools that change data shared by every household (moved here from the house
 * Admin page). Each asks for confirmation; the server checks the caller is a
 * global admin and writes the audit log.
 */
export default function PlatformMaintenance() {
    const { t } = useLocale();
    const { confirm, dialog } = useConfirm();
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
    const [credentials, setCredentials] = useState<{ busy: boolean; message: string; ok?: boolean }>({ busy: false, message: '' });

    const run = async (task: () => Promise<{ ok: boolean; text: string }>) => {
        setBusy(true);
        setResult(null);
        try {
            setResult(await task());
        } catch (err) {
            setResult({ ok: false, text: err instanceof Error ? err.message : 'Failed' });
        } finally {
            setBusy(false);
        }
    };

    const updateDates = async () => {
        if (!(await confirm({ title: t('admin.updateDatesButton'), message: t('admin.confirmUpdateDates'), confirmLabel: t('admin.updateDatesButton'), tone: 'danger' }))) return;
        await run(async () => {
            const r = await updateMealDatesToCurrentMonth();
            return r.success ? { ok: true, text: `Updated ${r.updated} meals to the current month.` } : { ok: false, text: r.error || 'Failed to update meal dates' };
        });
    };

    const copyMenu = async () => {
        if (!(await confirm({ title: 'Copy daily menu to templates?', message: 'Existing templates with the same day IDs are overwritten.', confirmLabel: 'Copy to templates', tone: 'danger' }))) return;
        await run(async () => {
            const { copyDailyMenuToTemplates } = await import('@/lib/firestore');
            const r = await copyDailyMenuToTemplates();
            return r.success ? { ok: true, text: `Copied ${r.copied} meals to templates.` } : { ok: false, text: r.error || 'Failed to copy templates' };
        });
    };

    const hashCredentials = async () => {
        setCredentials({ busy: true, message: '' });
        try {
            const preview = await migrateStoredCredentials(true);
            if (!preview.ok) return setCredentials({ busy: false, ok: false, message: preview.error ?? 'Migration failed' });
            if (preview.migrated === 0) {
                return setCredentials({ busy: false, ok: true, message: `Nothing to migrate (${preview.alreadyHashed} already hashed, ${preview.skipped} skipped).` });
            }
            const ok = await confirm({
                title: `Hash ${preview.migrated} stored credential${preview.migrated === 1 ? '' : 's'}?`,
                message: 'Plaintext passwords and PINs are replaced with salted hashes and deleted. This cannot be undone.',
                confirmLabel: 'Hash credentials',
                tone: 'danger',
            });
            if (!ok) return setCredentials({ busy: false, message: '' });
            const r = await migrateStoredCredentials(false);
            setCredentials({
                busy: false,
                ok: r.ok,
                message: r.ok ? `Hashed ${r.migrated} record(s); ${r.alreadyHashed} were already hashed; ${r.skipped} skipped (no usable value).` : r.error ?? 'Migration failed',
            });
        } catch (err) {
            setCredentials({ busy: false, ok: false, message: err instanceof Error ? err.message : 'Migration failed' });
        }
    };

    const tool = (title: string, description: React.ReactNode, action: React.ReactNode) => (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
                <p className="text-sm font-semibold text-ink">{title}</p>
                <p className="text-sm text-ink-muted">{description}</p>
            </div>
            {action}
        </div>
    );

    return (
        <Section icon={<Wrench size={18} />} tone="danger" title="Maintenance" description="Tools that change data shared by every household. Each asks for confirmation and is recorded in the audit log.">
            {dialog}
            <div className="space-y-3">
                {result && <Alert tone={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
                {tool(t('admin.mealDateTitle'), t('admin.mealDateDesc'),
                    <Button variant="danger-soft" size="sm" className="shrink-0" loading={busy} leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={updateDates}>Update dates</Button>)}
                {tool('Copy daily menu to templates',
                    <>One-time copy of <code className="rounded bg-surface-muted px-1 text-[13px]">dailymenu</code> into <code className="rounded bg-surface-muted px-1 text-[13px]">menu_templates</code>.</>,
                    <Button variant="danger-soft" size="sm" className="shrink-0" loading={busy} leadingIcon={<CopyIcon size={14} aria-hidden="true" />} onClick={copyMenu}>Copy menu</Button>)}
                {tool('Hash stored passwords & PINs', 'Replaces any plaintext credentials with salted hashes. Accounts also migrate when they next sign in.',
                    <Button variant="danger-soft" size="sm" className="shrink-0" loading={credentials.busy} leadingIcon={<KeyRound size={14} aria-hidden="true" />} onClick={hashCredentials}>Hash credentials</Button>)}
                {credentials.message && <Alert tone={credentials.ok === false ? 'error' : 'info'}>{credentials.message}</Alert>}
            </div>
        </Section>
    );
}
