/**
 * Browser side of signing out (POST /api/logout, see src/app/api/logout).
 *
 * The session cookie can only be removed by the server, so this browser also
 * remembers that the person signed out until the server has confirmed it.
 * While that mark is there the app behaves as signed out and keeps asking:
 * tapping Log out counts even with no internet, a server error, or the app
 * closed a moment later.
 */

/** The last signed-in user this browser saw (with the signed session token). */
export const USER_KEY = 'meal_planner_user';
/** Set from tapping Log out until the server confirms; holds the token of the session to end. */
export const SIGNED_OUT_KEY = 'wtc_signed_out';

const NO_TOKEN = 'no-token';

function read(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}

export function isSignedOutHere(): boolean {
    return read(SIGNED_OUT_KEY) !== null;
}

/** Signed out on this device from now on. */
export function markSignedOut(): void {
    let token: string | undefined;
    try {
        token = (JSON.parse(read(USER_KEY) ?? 'null') as { sessionToken?: string } | null)?.sessionToken;
    } catch { /* unreadable copy */ }
    try {
        if (token || !isSignedOutHere()) localStorage.setItem(SIGNED_OUT_KEY, token || NO_TOKEN);
        localStorage.removeItem(USER_KEY);
    } catch { /* storage unavailable */ }
}

/** Someone signed in, or the server confirmed the sign-out. */
export function clearSignedOut(): void {
    try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* storage unavailable */ }
}

let running: { request: Promise<boolean>; abort: () => void } | null = null;

/** Ask the server to end the session. True once it has; calls at the same time share one request. */
export function endServerSession(): Promise<boolean> {
    if (running) return running.request;
    const mark = read(SIGNED_OUT_KEY);
    const controller = new AbortController();
    const request = fetch('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mark && mark !== NO_TOKEN ? { token: mark } : {}),
        cache: 'no-store',
        keepalive: true, // finishes even if the app is closed now
        signal: controller.signal,
    })
        .then(res => res.ok, () => false)
        .then(ended => {
            running = null;
            if (ended && read(SIGNED_OUT_KEY) === mark) clearSignedOut();
            return ended;
        });
    running = { request, abort: () => controller.abort() };
    return request;
}

/**
 * Call before signing in: lets a sign-out that is still running finish (or
 * drops it), so its answer can't remove the new session's cookie.
 */
export async function settleSignOut(waitMs = 5000): Promise<void> {
    const current = running;
    if (!current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), waitMs); });
    if (await Promise.race([current.request, late]) === 'late') current.abort();
    clearTimeout(timer);
}
