import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { RevocationMemory, sessionIdOf } from '../src/lib/server/sessionId.ts';
import {
    SIGNED_OUT_KEY,
    USER_KEY,
    clearSignedOut,
    endServerSession,
    isSignedOutHere,
    markSignedOut,
    settleSignOut,
} from '../src/lib/signOut.ts';

const session = (uid, authAt, role = 'user') => ({ user: { uid, role }, authAt });

test('a session id stays the same across renewals and differs per sign-in, person and role', () => {
    const id = sessionIdOf(session('a', 100));
    assert.equal(id, sessionIdOf({ ...session('a', 100), issuedAt: 999, user: { uid: 'a', role: 'user', displayName: 'New name' } }));
    assert.notEqual(id, sessionIdOf(session('a', 101)));
    assert.notEqual(id, sessionIdOf(session('b', 100)));
    assert.notEqual(id, sessionIdOf(session('a', 100, 'member')));
    assert.match(id, /^[\w-]{43}$/); // safe as a Firestore document ID
});

test('an ended session stays ended; "not ended" is only trusted for a while', () => {
    const memory = new RevocationMemory(30_000);
    assert.equal(memory.get('x', 0), undefined);
    memory.setOk('x', 0);
    assert.equal(memory.get('x', 29_999), 'ok');
    assert.equal(memory.get('x', 30_000), undefined);
    memory.setOk('x', 40_000);
    memory.setEnded('x');
    assert.equal(memory.get('x', 40_001), 'ended');
    memory.setOk('x', 40_002); // a read that started before the sign-out
    assert.equal(memory.get('x', 40_003), 'ended');
});

let calls;
let answer;
beforeEach(() => {
    const data = new Map();
    globalThis.localStorage = {
        getItem: k => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => data.set(k, String(v)),
        removeItem: k => data.delete(k),
    };
    calls = [];
    globalThis.fetch = (url, init) => {
        calls.push({ url, body: JSON.parse(init.body), keepalive: init.keepalive, signal: init.signal });
        return answer(init);
    };
    answer = async () => ({ ok: true });
});
afterEach(async () => { await settleSignOut(1); });

test('signing out forgets the person at once and is confirmed by the server', async () => {
    localStorage.setItem(USER_KEY, JSON.stringify({ uid: 'a', sessionToken: 'T1' }));
    markSignedOut();
    assert.equal(localStorage.getItem(USER_KEY), null);
    assert.ok(isSignedOutHere());
    assert.equal(await endServerSession(), true);
    assert.deepEqual(calls.map(c => [c.url, c.body, c.keepalive]), [['/api/logout', { token: 'T1' }, true]]);
    assert.equal(isSignedOutHere(), false);
});

test('no internet or a server error: still signed out, and asked again', async () => {
    localStorage.setItem(USER_KEY, JSON.stringify({ uid: 'a', sessionToken: 'T1' }));
    markSignedOut();
    answer = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal(await endServerSession(), false);
    assert.ok(isSignedOutHere());
    answer = async () => ({ ok: false });
    assert.equal(await endServerSession(), false);
    assert.ok(isSignedOutHere());
    answer = async () => ({ ok: true });
    assert.equal(await endServerSession(), true);
    assert.equal(isSignedOutHere(), false);
    assert.ok(calls.every(c => c.body.token === 'T1'));
});

test('a second tap keeps the token and shares the request', async () => {
    localStorage.setItem(USER_KEY, JSON.stringify({ uid: 'a', sessionToken: 'T1' }));
    markSignedOut();
    markSignedOut();
    await Promise.all([endServerSession(), endServerSession()]);
    assert.deepEqual(calls.map(c => c.body), [{ token: 'T1' }]);
});

test('without a stored token the cookie decides', async () => {
    markSignedOut();
    assert.ok(isSignedOutHere());
    await endServerSession();
    assert.deepEqual(calls[0].body, {});
});

test('a late answer does not undo a newer sign-out', async () => {
    localStorage.setItem(USER_KEY, JSON.stringify({ uid: 'a', sessionToken: 'T1' }));
    markSignedOut();
    let release;
    answer = () => new Promise(resolve => { release = () => resolve({ ok: true }); });
    const first = endServerSession();
    clearSignedOut(); // signed in again, then out again
    localStorage.setItem(USER_KEY, JSON.stringify({ uid: 'a', sessionToken: 'T2' }));
    markSignedOut();
    release();
    await first;
    assert.equal(localStorage.getItem(SIGNED_OUT_KEY), 'T2');
});

test('signing in waits for a running sign-out, and drops one that takes too long', async () => {
    markSignedOut();
    let aborted = false;
    answer = init => new Promise((_, reject) => init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }));
    const request = endServerSession();
    await settleSignOut(20);
    assert.equal(await request, false);
    assert.ok(aborted);
    await settleSignOut(20); // nothing running: returns at once
});

test('works without storage', () => {
    globalThis.localStorage = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    markSignedOut();
    clearSignedOut();
    assert.equal(isSignedOutHere(), false);
});
