import 'server-only';

import { randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { FieldValue, type DocumentData } from 'firebase-admin/firestore';
import { adminFirestore } from './firebaseAdmin';
import type { UserRole } from '@/types/meal';
import type { AuthMethod } from './session';
import {
    HEARTBEAT_INTERVAL_MS,
    parseUserAgent,
    visitDecision,
    visitDurationSec,
    type DeviceInfo,
} from '../platform/logic';

/**
 * Usage tracking for the global admin: sign-ins, visits and account events.
 *
 * Firestore (server-only; security rules keep the browser out):
 *   user_sessions/{id}         One visit: uid, household, role, start, last heartbeat,
 *                              end and why, whether it began with a sign-in, device.
 *   user_activity/{uid}        Running totals per person: sign-ins, visits, last
 *                              sign-in / activity, approximate time in the app.
 *   activity_events/{id}       Sign-ins, sign-outs, failed sign-ins of known
 *                              accounts, and household joins/leaves.
 *   platform_auth_stats/{day}  Daily (UTC) counters of sign-ins and failures,
 *                              including failures with no known account.
 *   platform/tracking          When tracking started.
 *
 * Stored per visit: device type, browser and OS names only (never the raw
 * user agent, IP address, tokens or cookies). Everything here is best-effort:
 * a tracking failure is logged and never blocks sign-in or the app.
 */

export const VISITS = 'user_sessions';
export const ACTIVITY = 'user_activity';
export const EVENTS = 'activity_events';
export const AUTH_STATS = 'platform_auth_stats';
export const PLATFORM = 'platform';

const VISIT_COOKIE = 'wtc_visit';

export interface Identity {
    uid: string;
    role: UserRole;
    householdId: string;
}

export type LoginFailureReason =
    | 'verify_failed'
    | 'unknown_account'
    | 'bad_credentials'
    | 'locked'
    | 'suspended'
    | 'server_error';

export type HouseEventType = 'house_created' | 'house_joined' | 'member_added' | 'member_removed';

async function safely(label: string, task: () => Promise<void>): Promise<void> {
    try {
        await task();
    } catch (err) {
        console.error(`[tracking] ${label} failed`, err);
    }
}

export async function requestDevice(): Promise<DeviceInfo> {
    try {
        const h = await headers();
        return parseUserAgent(h.get('user-agent'), h.get('sec-ch-ua-mobile'));
    } catch {
        return parseUserAgent(null);
    }
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function visitCookieOptions() {
    return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: 12 * 60 * 60 };
}

async function readVisitId(): Promise<string | null> {
    try {
        const value = (await cookies()).get(VISIT_COOKIE)?.value;
        return value && /^[A-Za-z0-9_-]{16,40}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}

let trackingMarked = false;
async function markTrackingStarted(now: number): Promise<void> {
    if (trackingMarked) return;
    trackingMarked = true;
    await adminFirestore().doc(`${PLATFORM}/tracking`).create({ startedAt: now }).catch(() => { /* already set */ });
}

function identityFields(who: Identity) {
    return { uid: who.uid, role: who.role, householdId: who.householdId };
}

/** Start a visit and keep its ID in the browser's visit cookie. */
async function startVisit(who: Identity, now: number, opts: { withLogin: boolean; method: AuthMethod | null; device: DeviceInfo }): Promise<void> {
    const fs = adminFirestore();
    const id = randomBytes(15).toString('base64url');
    await fs.collection(VISITS).doc(id).set({
        ...identityFields(who),
        startedAt: now,
        lastSeenAt: now,
        endedAt: null,
        endReason: null,
        durationSec: 0,
        startedWithLogin: opts.withLogin,
        method: opts.method,
        device: opts.device,
    });
    try {
        (await cookies()).set(VISIT_COOKIE, id, visitCookieOptions());
    } catch { /* not in an action or route: the next heartbeat starts a visit */ }

    const activityRef = fs.collection(ACTIVITY).doc(who.uid);
    const existing = await activityRef.get();
    const update: DocumentData = {
        ...identityFields(who),
        lastActiveAt: now,
        lastVisitStartedAt: now,
        lastVisitDurationSec: 0,
        visitCount: FieldValue.increment(1),
        lastDevice: opts.device,
    };
    if (!existing.exists || typeof existing.data()?.firstSeenAt !== 'number') update.firstSeenAt = now;
    await activityRef.set(update, { merge: true });
    await markTrackingStarted(now);
}

/** End the visit in the visit cookie, if it belongs to `uid` and is still open. */
async function endCurrentVisit(uid: string, now: number, reason: string): Promise<void> {
    const id = await readVisitId();
    if (!id) return;
    const ref = adminFirestore().collection(VISITS).doc(id);
    const snap = await ref.get();
    const v = snap.data();
    if (!v || v.uid !== uid || v.endedAt) return;
    await ref.update({ endedAt: now, endReason: reason, durationSec: visitDurationSec({ startedAt: v.startedAt, lastSeenAt: now }) });
}

/** A real sign-in (Google, cook PIN or password). Session renewals must not call this. */
export async function recordLogin(who: Identity, method: AuthMethod): Promise<void> {
    await safely('recordLogin', async () => {
        const now = Date.now();
        const fs = adminFirestore();
        const device = await requestDevice();
        await endCurrentVisit(who.uid, now, 'signed_in_again');
        await startVisit(who, now, { withLogin: true, method, device });
        await fs.collection(ACTIVITY).doc(who.uid).set({
            lastLoginAt: now,
            lastLoginMethod: method,
            loginCount: FieldValue.increment(1),
            ...(method === 'google' ? { googleVerified: true } : {}),
        }, { merge: true });
        await fs.collection(EVENTS).add({ type: 'login', at: now, ...identityFields(who), method, device });
        await fs.collection(AUTH_STATS).doc(utcDay(now)).set({ day: utcDay(now), [`ok_${method}`]: FieldValue.increment(1) }, { merge: true });
    });
}

/**
 * A sign-in that didn't succeed. Counted per day by method and reason; when
 * the account is known (wrong PIN, suspended) it is also kept on its timeline.
 * Nothing typed by the person (email, phone, PIN) is stored.
 */
export async function recordLoginFailure(method: AuthMethod | 'google_popup', reason: string, who?: Identity): Promise<void> {
    await safely('recordLoginFailure', async () => {
        const now = Date.now();
        const fs = adminFirestore();
        const key = `fail_${method}_${reason}`.replace(/[^a-z_-]/gi, '_').slice(0, 80);
        await fs.collection(AUTH_STATS).doc(utcDay(now)).set({ day: utcDay(now), [key]: FieldValue.increment(1) }, { merge: true });
        if (who) {
            await fs.collection(EVENTS).add({ type: 'login_failed', at: now, ...identityFields(who), method, reason, device: await requestDevice() });
        }
    });
}

/** Sign-out: ends the visit and records the event. */
export async function recordLogout(who: Identity | null): Promise<void> {
    await safely('recordLogout', async () => {
        const now = Date.now();
        if (who) {
            await endCurrentVisit(who.uid, now, 'logout');
            await adminFirestore().collection(EVENTS).add({ type: 'logout', at: now, ...identityFields(who) });
        }
        try {
            (await cookies()).delete(VISIT_COOKIE);
        } catch { /* read-only context */ }
    });
}

/** Joining or leaving a household (and who did it, when it was the owner). */
export async function recordHouseEvent(type: HouseEventType, who: Identity, by?: { uid: string; name: string }): Promise<void> {
    await safely('recordHouseEvent', async () => {
        await adminFirestore().collection(EVENTS).add({
            type,
            at: Date.now(),
            ...identityFields(who),
            byUid: by?.uid ?? null,
            byName: by?.name?.slice(0, 80) ?? null,
        });
    });
}

/**
 * Heartbeat from an open app: extends the current visit, or starts a new one
 * when there is none or the last went idle (closing the idle one at its last
 * heartbeat). Writes at most once a minute per visit.
 */
export async function touchVisit(who: Identity, method: AuthMethod | null): Promise<void> {
    await safely('touchVisit', async () => {
        const now = Date.now();
        const fs = adminFirestore();
        const id = await readVisitId();
        const snap = id ? await fs.collection(VISITS).doc(id).get() : null;
        const v = snap?.exists ? snap.data() ?? null : null;
        const state = v ? { uid: String(v.uid), startedAt: Number(v.startedAt), lastSeenAt: Number(v.lastSeenAt), endedAt: v.endedAt ?? null } : null;
        const decision = visitDecision(state, who.uid, now);
        if (decision === 'skip') return;

        if (decision === 'extend' && snap && state) {
            const durationSec = visitDurationSec({ startedAt: state.startedAt, lastSeenAt: now });
            await snap.ref.update({ lastSeenAt: now, durationSec });
            // Time in the app: gaps longer than a heartbeat and a half were spent
            // elsewhere (tab hidden, phone locked), so credit at most that much.
            const credited = Math.round(Math.min(now - state.lastSeenAt, HEARTBEAT_INTERVAL_MS * 1.5) / 1000);
            await fs.collection(ACTIVITY).doc(who.uid).set({
                ...identityFields(who),
                lastActiveAt: now,
                lastVisitDurationSec: durationSec,
                totalActiveSec: FieldValue.increment(credited),
            }, { merge: true });
            return;
        }

        if (snap && state && state.uid === who.uid && !state.endedAt) {
            await snap.ref.update({ endedAt: state.lastSeenAt, endReason: 'timeout', durationSec: visitDurationSec(state) });
        }
        await startVisit(who, now, { withLogin: false, method, device: await requestDevice() });
    });
}
