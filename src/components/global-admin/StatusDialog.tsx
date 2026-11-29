'use client';

import { useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Alert, Field, TextArea } from '@/components/ui/Field';
import type { AdminResult } from '@/lib/platform/types';

/**
 * Confirm suspending (with a required reason) or reactivating a household or
 * a person. The change is made and audit-logged on the server.
 */
export default function StatusDialog({
    open,
    onClose,
    target,
    next,
    consequence,
    submit,
    onDone,
}: {
    open: boolean;
    onClose: () => void;
    /** e.g. "Asha Verma's household". */
    target: string;
    next: 'active' | 'suspended';
    /** What happens, shown above the reason. */
    consequence: string;
    submit: (reason: string) => Promise<AdminResult<unknown>>;
    onDone: () => void;
}) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const suspend = next === 'suspended';
    const valid = !suspend || reason.trim().length >= 3;

    const confirm = async () => {
        setBusy(true);
        setError(null);
        const result = await submit(reason.trim()).catch(() => ({ ok: false as const, error: 'Could not reach the server.' }));
        setBusy(false);
        if (!result.ok) { setError(result.error); return; }
        setReason('');
        onDone();
    };

    return (
        <Dialog
            open={open}
            onClose={() => { if (!busy) { setError(null); onClose(); } }}
            dismissible={!busy}
            size="sm"
            title={suspend ? `Suspend ${target}?` : `Reactivate ${target}?`}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
                    <Button variant={suspend ? 'danger' : 'primary'} loading={busy} disabled={!valid} onClick={confirm}>
                        {suspend ? 'Suspend' : 'Reactivate'}
                    </Button>
                </>
            }
        >
            <div className="space-y-3">
                <p className="text-[15px] leading-relaxed text-ink-muted">{consequence}</p>
                {suspend && (
                    <Field label="Reason" required hint="Kept in the audit log. Not shown to them.">
                        <TextArea value={reason} onChange={e => setReason(e.target.value)} maxLength={300} rows={3} placeholder="e.g. Reported misuse; paused while we check" />
                    </Field>
                )}
                {error && <Alert tone="error">{error}</Alert>}
            </div>
        </Dialog>
    );
}
