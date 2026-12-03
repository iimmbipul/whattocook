'use client';

import React, { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { refreshSession, restoreSession } from '@/lib/auth';
import { sendHeartbeat } from '@/lib/activityClient';
import { clearDashboardCache } from '@/lib/dashboardCache';
import { HEARTBEAT_INTERVAL_MS, type Announcement } from '@/lib/platform/logic';
import { clearSignedOut, endServerSession, isSignedOutHere, markSignedOut, SIGNED_OUT_KEY, USER_KEY } from '@/lib/signOut';
import { useLocale } from '@/context/LocaleContext';
import { Button } from './ui/Button';
import { PageLoader } from './ui/Spinner';
import { User } from '@/types/meal';

interface AuthContextType {
    user: User | null;
    loading: boolean;
    setUser: (user: User | null) => void;
    /** Sign out of this device and go to the login page. */
    signOut: () => Promise<void>;
    /** The platform announcement from global admins, if one is live. */
    announcement: Announcement | null;
}

const AuthContext = createContext<AuthContextType>({
    user: null,
    loading: true,
    setUser: () => { },
    signOut: async () => { },
    announcement: null,
});

export function useAuth() {
    return useContext(AuthContext);
}

/** Pages for people who aren't signed in; every other page sends them to /login. */
const PUBLIC_PAGES = ['/login', '/onboarding'];

/** How long the sign-out screen waits for the server before moving on (it is asked again if need be). */
const SIGN_OUT_WAIT_MS = 3000;

/**
 * The last session this browser saw, used only to render straight away while
 * the server verifies it below. Only copies written by the current version
 * (they carry the server-signed session token) are used. This is display
 * state: every server action still authorizes against the session cookie.
 */
function readStoredUser(): User | null {
    try {
        const stored = localStorage.getItem(USER_KEY);
        if (!stored) return null;
        const parsed = JSON.parse(stored) as Partial<User>;
        if (!parsed?.uid || !parsed.role || !parsed.householdId || !parsed.sessionToken) return null;
        return parsed as User;
    } catch {
        return null;
    }
}

/** Same account data, ignoring the session token (which the server may roll forward). */
function sameUser(a: User, b: User): boolean {
    const { sessionToken: _a, ...restA } = a;
    const { sessionToken: _b, ...restB } = b;
    void _a; void _b;
    return JSON.stringify(restA) === JSON.stringify(restB);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);
    const [restored, setRestored] = useState(false);
    // Signing out: 'now' while it runs, 'offline' when there is no internet to
    // show the login page with. Replaces the whole page, so nothing stays visible.
    const [leaving, setLeaving] = useState<'now' | 'offline' | null>(null);
    // Changed to make the current page load its data again.
    const [pageKey, setPageKey] = useState(0);
    const router = useRouter();
    const pathname = usePathname();
    const { t } = useLocale();
    // Bumped whenever a page sets the user (sign-in, onboarding, sign-out). The
    // start-up session check below drops its answer if this changed meanwhile,
    // so a slow check can't sign out someone who has just signed in.
    const userSetByPage = useRef(0);
    /** Whose account this page is showing. */
    const shownUid = useRef<string | null>(null);
    const setUserFromPage = useCallback((next: User | null) => {
        userSetByPage.current += 1;
        if (next) clearSignedOut();
        setUser(next);
    }, []);

    const signOut = useCallback(async () => {
        userSetByPage.current += 1;
        // On this device first, so it counts whatever happens to the request.
        markSignedOut();
        setLeaving('now');
        setUser(null);
        clearDashboardCache();
        // The Auth SDK is loaded on demand so it isn't part of the initial
        // bundle of every page with a header.
        const firebaseSignOut = Promise.all([import('firebase/auth'), import('@/lib/firebaseAuth')])
            .then(([sdk, { auth }]) => sdk.signOut(auth))
            .catch(() => { });
        await Promise.race([
            Promise.all([endServerSession(), firebaseSignOut]),
            new Promise(resolve => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
        ]);
        // A full page load, so nothing of this person stays in memory.
        const toLogin = () => window.location.replace('/login');
        if (navigator.onLine) {
            toLogin();
        } else {
            setLeaving('offline');
            window.addEventListener('online', toLogin, { once: true });
        }
    }, []);

    // Keep the same object when the server confirms an unchanged account, so
    // effects keyed on `user` don't refetch their data a second time. The fresh
    // token is still written to localStorage by checkAuth below.
    const commitUser = useCallback((next: User) =>
        setUser(prev => (prev && sameUser(prev, next) ? prev : next)), []);

    // 1) Render straight away with the last known session instead of blocking
    //    every page behind a server round trip; it is verified in step 2.
    useEffect(() => {
        const cached = isSignedOutHere() ? null : readStoredUser();
        if (cached) {
            setUser(cached);
            setLoading(false);
        }
        setRestored(true);
    }, []);

    // 2) Verify the session with the server. This runs in the commit after
    //    step 1, after child effects, so pages that just received the cached user
    //    dispatch their own data request first. Server Actions run one at a time,
    //    so the page data is no longer queued behind this check.
    useEffect(() => {
        if (!restored) return;

        // Signed out here, but the server hasn't confirmed it: stay signed out
        // and ask again, now and when the connection is back.
        if (isSignedOutHere()) {
            try { localStorage.removeItem(USER_KEY); } catch { /* storage unavailable */ }
            setUser(null);
            setLoading(false);
            endServerSession();
            const retry = () => { if (isSignedOutHere()) endServerSession(); };
            window.addEventListener('online', retry);
            return () => window.removeEventListener('online', retry);
        }

        const checkAuth = async () => {
            const startedAt = userSetByPage.current;
            const overtaken = () => userSetByPage.current !== startedAt;
            try {
                // 1. The httpOnly session cookie — verified and rolled forward by the server.
                const refreshedUser = await refreshSession();
                if (overtaken()) return;
                if (refreshedUser) {
                    commitUser(refreshedUser);
                    localStorage.setItem(USER_KEY, JSON.stringify(refreshedUser));
                    return;
                }

                // 2. iOS PWAs can drop cookies while keeping localStorage. The stored
                //    copy carries the server-signed session token; only that token is
                //    sent back, and the server verifies it (and re-checks the account)
                //    before restoring the cookie. Unsigned data from older versions is
                //    ignored, so those users simply sign in again once.
                let token: string | undefined;
                try {
                    const stored = localStorage.getItem(USER_KEY);
                    token = stored ? (JSON.parse(stored) as Partial<User>).sessionToken : undefined;
                } catch {
                    token = undefined;
                }

                const restoredUser = token ? await restoreSession(token) : null;
                if (overtaken()) return;
                if (restoredUser) {
                    commitUser(restoredUser);
                    localStorage.setItem(USER_KEY, JSON.stringify(restoredUser));
                    // The page asked for its data before the cookie was back.
                    clearDashboardCache();
                    setPageKey(k => k + 1);
                } else {
                    localStorage.removeItem(USER_KEY);
                    setUser(null);
                }
            } catch (err) {
                // Network/server error: keep the stored token for the next attempt.
                console.error('Session check failed', err);
                if (!overtaken()) setUser(null);
            } finally {
                setLoading(false);
            }
        };

        checkAuth();
    }, [restored, commitUser]);

    // Sync user state changes to localStorage
    useEffect(() => {
        if (user) {
            localStorage.setItem(USER_KEY, JSON.stringify(user));
        }
        shownUid.current = user?.uid ?? null;
    }, [user]);

    // Signed out, or signed in as someone else, in another tab or while this
    // page was asleep: start again with what is true now.
    useEffect(() => {
        const check = () => {
            if (!shownUid.current) return;
            let stored: string | null;
            try { stored = localStorage.getItem(USER_KEY); } catch { return; }
            if (!isSignedOutHere() && readStoredUser()?.uid === shownUid.current) return;
            if (stored && !isSignedOutHere() && !readStoredUser()) return; // unreadable copy: leave it to the server check
            userSetByPage.current += 1;
            clearDashboardCache();
            setUser(null);
            if (!navigator.onLine) return;
            setLeaving('now');
            window.location.reload();
        };
        const onStorage = (e: StorageEvent) => {
            if (e.key === null || e.key === USER_KEY || e.key === SIGNED_OUT_KEY) check();
        };
        const onVisible = () => { if (document.visibilityState === 'visible') check(); };
        window.addEventListener('storage', onStorage);
        window.addEventListener('pageshow', check);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('pageshow', check);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    // Nobody signed in: every page but these asks to sign in.
    useEffect(() => {
        if (!restored || loading || user || leaving || PUBLIC_PAGES.includes(pathname)) return;
        router.replace('/login');
    }, [restored, loading, user, leaving, pathname, router]);

    // 3) While signed in and the app is visible, send a heartbeat every few
    //    minutes: it measures visits for the global admin, signs out someone
    //    who was removed, suspended or signed out, and brings the platform announcement.
    //    It is a plain fetch (POST /api/activity), not a server action, so it
    //    can't cancel the navigation that follows a sign-in.
    const [announcement, setAnnouncement] = useState<Announcement | null>(null);
    const uid = user?.uid;
    useEffect(() => {
        if (!uid || loading) return;
        let stopped = false;
        const beat = async () => {
            if (document.visibilityState !== 'visible') return;
            const result = await sendHeartbeat();
            if (stopped || !result) return;
            setAnnouncement(result.announcement);
            if (result.signedOut) {
                localStorage.removeItem(USER_KEY);
                setUser(null);
            }
        };
        beat();
        const timer = window.setInterval(beat, HEARTBEAT_INTERVAL_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') beat(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            stopped = true;
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [uid, loading]);

    return (
        <AuthContext.Provider value={{ user, loading, setUser: setUserFromPage, signOut, announcement }}>
            {leaving === 'offline' ? (
                <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
                    <h1 className="text-xl font-bold text-ink">{t('nav.loggedOut')}</h1>
                    <p role="status" className="max-w-xs text-sm text-ink-muted">{t('nav.loggedOutOffline')}</p>
                    <Button onClick={() => window.location.replace('/login')}>{t('nav.toLogin')}</Button>
                </main>
            ) : leaving ? (
                <PageLoader label={t('nav.loggingOut')} />
            ) : (
                <Fragment key={pageKey}>{children}</Fragment>
            )}
        </AuthContext.Provider>
    );
}
