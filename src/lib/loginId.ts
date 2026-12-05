/**
 * Phone numbers, emails and passwords for signing in with a password.
 * Pure functions with no imports, so they can be unit-tested directly with
 * `node --test` (tests/loginId.test.mjs) and used on both sides.
 */

/** Shortest and longest password a new account may have. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

const NAME_MAX = 60;

/**
 * A phone number as kept for signing in: "+" and 8–15 digits. A number
 * without a country code is taken as Indian: 98765 43210, 098765 43210 and
 * 91 98765 43210 are all +919876543210. Null when it can't be a phone number.
 */
export function normalizePhone(input: unknown): string | null {
    if (typeof input !== 'string' || input.length > 32) return null;
    const text = input.trim();
    if (!/^\+?[\d\s\-().]+$/.test(text)) return null;
    let digits = text.replace(/\D/g, '');
    const international = (d: string) => (d.length >= 8 && d.length <= 15 && !d.startsWith('0') ? `+${d}` : null);
    if (text.startsWith('+')) return international(digits);
    if (digits.startsWith('00')) return international(digits.slice(2));
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10) return `+91${digits}`;
    if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
    return null;
}

/** An email as kept for signing in: trimmed and lower case. Null when it isn't one. */
export function normalizeEmail(input: unknown): string | null {
    if (typeof input !== 'string') return null;
    const email = input.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)) return null;
    return email;
}

export type LoginId = { kind: 'email' | 'phone'; value: string };

/** What someone typed in "Phone or email": an email if it has an @, else a phone number. */
export function parseLoginId(input: unknown): LoginId | null {
    if (typeof input !== 'string') return null;
    if (input.includes('@')) {
        const email = normalizeEmail(input);
        return email ? { kind: 'email', value: email } : null;
    }
    const phone = normalizePhone(input);
    return phone ? { kind: 'phone', value: phone } : null;
}

export type SignupField = 'name' | 'phone' | 'email' | 'password';

export interface SignupDetails {
    name: string;
    phone: string;
    email: string | null;
}

/**
 * Check a new account's details. Returns them cleaned, or the first field
 * that needs fixing.
 */
export function checkSignup(input: { name?: unknown; phone?: unknown; email?: unknown; password?: unknown }):
    { ok: true; details: SignupDetails } | { ok: false; field: SignupField } {
    const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > NAME_MAX) return { ok: false, field: 'name' };
    const phone = normalizePhone(input.phone);
    if (!phone) return { ok: false, field: 'phone' };
    const rawEmail = typeof input.email === 'string' ? input.email.trim() : '';
    const email = rawEmail ? normalizeEmail(rawEmail) : null;
    if (rawEmail && !email) return { ok: false, field: 'email' };
    if (!isAcceptablePassword(input.password)) return { ok: false, field: 'password' };
    return { ok: true, details: { name, phone, email } };
}

/** Long enough, not too long, and not only spaces. */
export function isAcceptablePassword(value: unknown): value is string {
    return typeof value === 'string' && value.length >= PASSWORD_MIN && value.length <= PASSWORD_MAX && value.trim().length > 0;
}

/** A phone number shown to people: +91 98765 43210 for Indian numbers, as kept otherwise. */
export function formatPhone(phone: string): string {
    const m = /^\+91(\d{5})(\d{5})$/.exec(phone);
    return m ? `+91 ${m[1]} ${m[2]}` : phone;
}
