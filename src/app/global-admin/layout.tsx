import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { SESSION_COOKIE } from '@/lib/server/session';
import { isAppAdmin } from '@/lib/server/guards';

export const metadata: Metadata = {
    title: 'Global admin · WhatToCook',
    robots: { index: false, follow: false },
};

/**
 * Route guard for /global-admin. Signed-in people who aren't global admins get
 * a 404, so typing the address reveals nothing. With no session cookie the
 * client page decides: an iOS home-screen app may still restore its session,
 * and every server action re-checks the caller anyway.
 */
export default async function GlobalAdminLayout({ children }: { children: ReactNode }) {
    const store = await cookies();
    if (store.get(SESSION_COOKIE)?.value && !(await isAppAdmin())) notFound();
    return children;
}
