import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    PASSWORD_MIN,
    checkSignup,
    formatPhone,
    isAcceptablePassword,
    normalizeEmail,
    normalizePhone,
    parseLoginId,
} from '../src/lib/loginId.ts';
import { hashSecret, temporaryPassword, verifySecret } from '../src/lib/server/password.ts';

const locales = Object.fromEntries(['en', 'hi', 'or'].map(l =>
    [l, JSON.parse(readFileSync(new URL(`../src/locale/${l}.json`, import.meta.url), 'utf8'))]));

test('Indian mobile numbers are kept as +91 and ten digits, however they are typed', () => {
    for (const typed of ['9876543210', '98765 43210', '098765-43210', '+91 98765 43210', '91 9876543210', '0091 98765 43210', ' (98765) 43210 ']) {
        assert.equal(normalizePhone(typed), '+919876543210', typed);
    }
});

test('numbers with another country code are kept as typed', () => {
    assert.equal(normalizePhone('+1 (415) 555-0100'), '+14155550100');
    assert.equal(normalizePhone('+44 20 7946 0958'), '+442079460958');
    assert.equal(normalizePhone('0044 20 7946 0958'), '+442079460958');
});

test('things that are not phone numbers are refused', () => {
    for (const typed of ['', '12345', '123456789', '+0123456789', '98765x43210', 'abc', '+1234567890123456', '5550100', null, 9876543210, '9'.repeat(40)]) {
        assert.equal(normalizePhone(typed), null, String(typed));
    }
});

test('emails are trimmed and lower-cased; others refused', () => {
    assert.equal(normalizeEmail('  Asha.K@Example.COM '), 'asha.k@example.com');
    for (const typed of ['', 'asha', 'asha@', '@example.com', 'asha@example', 'a b@example.com', 'a/b@example.com', `${'a'.repeat(250)}@example.com`, 42]) {
        assert.equal(normalizeEmail(typed), null, String(typed));
    }
});

test('"phone or email" is an email when it has an @, else a phone number', () => {
    assert.deepEqual(parseLoginId('Asha@Example.com'), { kind: 'email', value: 'asha@example.com' });
    assert.deepEqual(parseLoginId('98765 43210'), { kind: 'phone', value: '+919876543210' });
    assert.equal(parseLoginId('asha@'), null);
    assert.equal(parseLoginId('asha'), null);
    assert.equal(parseLoginId(undefined), null);
});

test('a sign-up needs a name, a phone number and a password; email is optional', () => {
    const good = { name: '  Asha   Kumari ', phone: '98765 43210', email: '', password: 'mangoes-and-tea' };
    assert.deepEqual(checkSignup(good), { ok: true, details: { name: 'Asha Kumari', phone: '+919876543210', email: null } });
    assert.deepEqual(checkSignup({ ...good, email: ' Asha@Example.com ' }), { ok: true, details: { name: 'Asha Kumari', phone: '+919876543210', email: 'asha@example.com' } });
    assert.deepEqual(checkSignup({ ...good, name: '   ' }), { ok: false, field: 'name' });
    assert.deepEqual(checkSignup({ ...good, name: 'x'.repeat(61) }), { ok: false, field: 'name' });
    assert.deepEqual(checkSignup({ ...good, phone: '12345' }), { ok: false, field: 'phone' });
    assert.deepEqual(checkSignup({ ...good, email: 'asha@' }), { ok: false, field: 'email' });
    assert.deepEqual(checkSignup({ ...good, password: 'short' }), { ok: false, field: 'password' });
    assert.deepEqual(checkSignup({}), { ok: false, field: 'name' });
});

test('passwords: at least eight characters, at most 128, not only spaces', () => {
    assert.equal(PASSWORD_MIN, 8);
    assert.equal(isAcceptablePassword('abcdefgh'), true);
    assert.equal(isAcceptablePassword('abcdefg'), false);
    assert.equal(isAcceptablePassword('        '), false);
    assert.equal(isAcceptablePassword('a'.repeat(129)), false);
    assert.equal(isAcceptablePassword(12345678), false);
});

test('Indian numbers are shown in two groups of five', () => {
    assert.equal(formatPhone('+919876543210'), '+91 98765 43210');
    assert.equal(formatPhone('+14155550100'), '+14155550100');
});

test('a one-time password is easy to read out, different each time, and works as a password', async () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
        const p = temporaryPassword();
        assert.match(p, /^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
        assert.equal(isAcceptablePassword(p), true);
        seen.add(p);
    }
    assert.equal(seen.size, 200);
    const p = temporaryPassword();
    const hash = await hashSecret(p);
    assert.equal((await verifySecret(p, hash)).ok, true);
    assert.equal((await verifySecret(`${p}x`, hash)).ok, false);
});

test('the new sign-in text exists in every language, with the same placeholders', () => {
    const flat = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) =>
        (v && typeof v === 'object' ? flat(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]));
    const placeholders = s => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
    const sections = [
        ['login', ['newHere', 'createAccount', 'passwordLink', 'cookLink', 'backToOptions']],
        ['login.pw'],
        ['login.signup'],
        ['admin.passwords'],
        ['account'],
    ];
    const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
    for (const [path, only] of sections) {
        const en = flat(at(locales.en, path)).filter(([k]) => !only || only.includes(k));
        assert.ok(en.length > 0, path);
        for (const locale of ['hi', 'or']) {
            const other = Object.fromEntries(flat(at(locales[locale], path) ?? {}));
            for (const [key, text] of en) {
                assert.equal(typeof other[key], 'string', `${locale}: ${path}.${key} is missing`);
                assert.equal(placeholders(other[key]), placeholders(text), `${locale}: ${path}.${key} placeholders`);
            }
        }
    }
    // Every sign-in and sign-up problem the server can return has a message.
    for (const key of ['invalid', 'user_suspended', 'house_suspended', 'failed']) assert.ok(locales.en.login.pw.errors[key], key);
    for (const key of ['name', 'phone', 'phone_taken', 'email', 'email_taken', 'password', 'failed']) assert.ok(locales.en.login.signup.errors[key], key);
});
