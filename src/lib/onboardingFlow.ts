/**
 * Onboarding's screens, the answers kept on this device, and the invite text.
 * Pure functions with no imports, so they can be unit-tested directly with
 * `node --test` (tests/onboarding.test.mjs).
 */

export type OnboardingStep = 'start' | 'plan' | 'join';

/** The screen named in the address (?step=plan); anything else is the first one. */
export function stepFromParam(value: string | null | undefined): OnboardingStep {
    return value === 'plan' || value === 'join' ? value : 'start';
}

export const DRAFT_KEY = 'wtc_onboarding_draft';
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Answers given so far, so closing the app or signing in again doesn't lose
 * them. The House PIN is never kept: with the code, it opens the household.
 */
export interface OnboardingDraft {
    email: string;
    step: OnboardingStep;
    plan?: string;
    houseCode?: string;
    at: number;
}

export function serializeDraft(draft: OnboardingDraft): string {
    const { email, step, plan, houseCode, at } = draft;
    return JSON.stringify({
        email,
        step,
        ...(plan ? { plan } : {}),
        ...(houseCode ? { houseCode } : {}),
        at,
    });
}

/** The stored draft, if it is readable, recent and this person's. */
export function readDraft(raw: string | null | undefined, email: string, now: number): OnboardingDraft | null {
    if (!raw || !email) return null;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const d = value as Record<string, unknown>;
    if (typeof d.email !== 'string' || d.email.toLowerCase() !== email.toLowerCase()) return null;
    if (typeof d.at !== 'number' || !Number.isFinite(d.at) || d.at > now + 60_000 || now - d.at > DRAFT_MAX_AGE_MS) return null;
    return {
        email: d.email,
        step: stepFromParam(typeof d.step === 'string' ? d.step : null),
        ...(typeof d.plan === 'string' && d.plan.length <= 40 ? { plan: d.plan } : {}),
        ...(typeof d.houseCode === 'string' ? { houseCode: cleanHouseCode(d.houseCode) } : {}),
        at: d.at,
    };
}

/** A House code as typed: letters and digits only, upper case, at most six. */
export function cleanHouseCode(value: string): string {
    return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/** A House PIN as typed: digits only, at most six. */
export function cleanHousePin(value: string): string {
    return value.replace(/\D/g, '').slice(0, 6);
}

/** The message an owner shares; parseInvite reads it back. */
export function inviteMessage(lines: { intro: string; codeLabel: string; pinLabel: string }, code: string, pin: string, link: string): string {
    return `${lines.intro}\n\n${lines.codeLabel}: ${code}\n${lines.pinLabel}: ${pin}\n\n${link}`;
}

/**
 * The code and PIN inside a pasted invite, in any of the app's languages: a
 * line ending in six letters, and a line ending in six digits. Null when the
 * text isn't an invite (for example just the code), so it is pasted as usual.
 */
export function parseInvite(text: string): { code: string; pin: string } | null {
    if (text.length > 2000) return null;
    const code = text.match(/:\s*([A-Z]{6})\s*$/m)?.[1];
    const pin = text.match(/:\s*(\d{6})\s*$/m)?.[1];
    return code && pin ? { code, pin } : null;
}

/** Why a sign-up didn't finish. */
export type OnboardingProblem = 'offline' | 'network' | 'slow' | 'expired' | 'failed';

/** Local YYYY-MM-DD dates from `from`, for the first week. */
export function weekFrom(from: Date, days = 7): string[] {
    return Array.from({ length: days }, (_, i) => {
        const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
}
