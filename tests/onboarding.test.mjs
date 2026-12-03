import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
    cleanHouseCode,
    cleanHousePin,
    inviteMessage,
    parseInvite,
    readDraft,
    serializeDraft,
    stepFromParam,
    weekFrom,
} from '../src/lib/onboardingFlow.ts';
import { DEFAULT_DIET_PLAN, DIET_PLANS, isDietPlanId } from '../src/lib/dietPlans.ts';

const locales = Object.fromEntries(['en', 'hi', 'or'].map(l =>
    [l, JSON.parse(readFileSync(new URL(`../src/locale/${l}.json`, import.meta.url), 'utf8'))]));

const NOW = Date.parse('2026-12-03T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

test('the address names the screen; anything unknown is the first one', () => {
    assert.equal(stepFromParam('plan'), 'plan');
    assert.equal(stepFromParam('join'), 'join');
    for (const v of ['start', 'admin', '', null, undefined]) assert.equal(stepFromParam(v), 'start');
});

test('answers are kept for the same person for a week', () => {
    const raw = serializeDraft({ email: 'Asha@Example.com', step: 'plan', plan: 'Vegan', houseCode: 'ABCDEF', at: NOW });
    assert.deepEqual(readDraft(raw, 'asha@example.com', NOW + DAY), { email: 'Asha@Example.com', step: 'plan', plan: 'Vegan', houseCode: 'ABCDEF', at: NOW });
    assert.equal(readDraft(raw, 'other@example.com', NOW), null);
    assert.equal(readDraft(raw, '', NOW), null);
    assert.equal(readDraft(raw, 'asha@example.com', NOW + 8 * DAY), null, 'too old');
    assert.equal(readDraft(raw, 'asha@example.com', NOW - DAY), null, 'from the future');
});

test('a House PIN is never written to the device', () => {
    const raw = serializeDraft({ email: 'a@b.c', step: 'join', houseCode: 'ABCDEF', at: NOW, housePin: '123456' });
    assert.ok(!raw.includes('123456'));
});

test('a damaged draft is ignored', () => {
    for (const raw of [null, undefined, '', '{', '[]', 'null', '"x"', '{"email":1,"at":1}', `{"email":"a@b.c","at":"${NOW}"}`]) {
        assert.equal(readDraft(raw, 'a@b.c', NOW), null, String(raw));
    }
    assert.deepEqual(readDraft(`{"email":"a@b.c","at":${NOW},"step":"admin","houseCode":"<b>abc12345678"}`, 'a@b.c', NOW),
        { email: 'a@b.c', step: 'start', houseCode: 'BABC12', at: NOW });
});

test('code and PIN are tidied as they are typed', () => {
    assert.equal(cleanHouseCode(' ab-cd ef9 '), 'ABCDEF');
    assert.equal(cleanHousePin('12 34-56 78'), '123456');
    assert.equal(cleanHousePin('abc'), '');
});

test('a shared invite fills both fields, in every language', () => {
    for (const [locale, s] of Object.entries(locales)) {
        const text = inviteMessage({ intro: s.welcome.inviteIntro, codeLabel: s.nav.houseCode, pinLabel: s.nav.housePin }, 'QWERTY', '042195', 'https://example.test');
        assert.deepEqual(parseInvite(text), { code: 'QWERTY', pin: '042195' }, locale);
        assert.deepEqual(parseInvite(text.replace(/\n/g, '\r\n')), { code: 'QWERTY', pin: '042195' }, `${locale} with CRLF`);
        assert.deepEqual(parseInvite(`Forwarded\n${text}\nSee you!`), { code: 'QWERTY', pin: '042195' }, `${locale} forwarded`);
    }
    for (const text of ['QWERTY', '042195', '', 'House code: QWERTY', 'x'.repeat(5000)]) assert.equal(parseInvite(text), null);
});

test('the six plans keep the names the plans are stored under', () => {
    assert.deepEqual(DIET_PLANS.map(p => p.id).sort(), ['Balanced', 'Flexible', 'Healthy', 'Indian', 'Protein-Heavy', 'Vegan']);
    assert.ok(isDietPlanId(DEFAULT_DIET_PLAN));
    for (const v of ['indian', 'Keto', '', null, undefined, 3]) assert.equal(isDietPlanId(v), false);
});

test('every onboarding text exists in every language, with the same placeholders', () => {
    const flat = (o, prefix = '') => Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'string' ? [[prefix + k, v]] : flat(v, `${prefix}${k}.`));
    const holes = s => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join();
    for (const section of ['onboarding', 'welcome']) {
        const en = flat(locales.en[section]);
        for (const locale of ['hi', 'or']) {
            const other = Object.fromEntries(flat(locales[locale][section]));
            for (const [key, value] of en) {
                assert.ok(other[key], `${locale}.${section}.${key}`);
                assert.equal(holes(other[key]), holes(value), `${locale}.${section}.${key} placeholders`);
            }
        }
    }
    for (const plan of DIET_PLANS) assert.ok(locales.en.onboarding.plans[plan.key].name);
});

test('every text the onboarding screens ask for exists in English', () => {
    const src = new URL('../src/', import.meta.url);
    const files = ['app/login/page.tsx', 'app/onboarding/page.tsx', 'app/welcome/page.tsx',
        ...readdirSync(new URL('components/onboarding/', src)).map(f => `components/onboarding/${f}`)];
    let checked = 0;
    for (const file of files) {
        for (const [, key] of readFileSync(new URL(file, src), 'utf8').matchAll(/['"`]((?:onboarding|welcome|login|common|nav|mealCard|dashboard)\.[\w.]+)['"`]/g)) {
            const text = key.split('.').reduce((o, k) => o?.[k], locales.en);
            assert.equal(typeof text, 'string', `${file}: ${key}`);
            checked++;
        }
    }
    assert.ok(checked > 50);
});

test('the first week is seven local days, across a month end', () => {
    assert.deepEqual(weekFrom(new Date(2026, 11, 28)), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    assert.equal(weekFrom(new Date(2026, 1, 27, 23, 59))[2], '2026-03-01');
});
