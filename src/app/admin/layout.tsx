import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from '@/lib/server/session';
import { getSessionUser } from '@/lib/server/currentUser';

/**
 * Route guard for the house Admin page: only the household owner. Members and
 * cooks who type the address are sent home before anything renders (the page's
 * server actions check the role again). Without a session cookie the client
 * page sends people to sign in.
 */
export default async function HouseAdminLayout({ children }: { children: ReactNode }) {
    const store = await cookies();
    if (store.get(SESSION_COOKIE)?.value) {
        const user = await getSessionUser();
        if (user && user.role !== 'user') redirect('/');
    }
    return children;
}
