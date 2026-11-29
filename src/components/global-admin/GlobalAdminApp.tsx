'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Activity, BarChart3, Home, LayoutDashboard, ScrollText, Settings, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import AppShell, { PageHeader } from '@/components/AppShell';
import { PageLoader } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/Card';
import { getGlobalAdminAccess } from '@/lib/globalAdmin';
import { cn } from '@/lib/cn';
import OverviewTab from './OverviewTab';
import HousesTab from './HousesTab';
import UsersTab from './UsersTab';
import SessionsTab from './SessionsTab';
import AnalyticsTab from './AnalyticsTab';
import AuditTab from './AuditTab';
import SettingsTab from './SettingsTab';
import HouseDetailDialog from './HouseDetailDialog';
import UserDetailDialog from './UserDetailDialog';
import { useAdminQuery } from './ui';

type TabId = 'overview' | 'houses' | 'people' | 'sessions' | 'analytics' | 'audit' | 'settings';

const TABS: Array<{ id: TabId; label: string; icon: LucideIcon }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'houses', label: 'Households', icon: Home },
    { id: 'people', label: 'People', icon: Users },
    { id: 'sessions', label: 'Sessions', icon: Activity },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'audit', label: 'Audit log', icon: ScrollText },
    { id: 'settings', label: 'Settings', icon: Settings },
];

const isTab = (v: string): v is TabId => TABS.some(t => t.id === v);

/**
 * /global-admin: the platform control centre for global admins (ADMIN_EMAILS).
 * The route's server layout already returns 404 to signed-in non-admins; every
 * piece of data comes from server actions that check again.
 */
export default function GlobalAdminApp() {
    const { user, loading } = useAuth();
    const router = useRouter();
    const access = useAdminQuery(() => getGlobalAdminAccess(), [user?.uid]);
    const [tab, setTab] = useState<TabId>('overview');
    const [detail, setDetail] = useState<{ kind: 'house' | 'user'; id: string } | null>(null);
    const [refreshKey, setRefreshKey] = useState(0);

    useEffect(() => {
        if (!loading && !user) router.replace('/login');
    }, [loading, user, router]);

    // Keep the tab in the address (#people), so reloads and Back keep it.
    useEffect(() => {
        const read = () => {
            const h = window.location.hash.slice(1);
            if (isTab(h)) setTab(h);
        };
        read();
        window.addEventListener('hashchange', read);
        return () => window.removeEventListener('hashchange', read);
    }, []);
    const choose = (id: TabId) => {
        setTab(id);
        history.replaceState(null, '', `#${id}`);
    };

    const openHouse = useCallback((id: string) => setDetail({ kind: 'house', id }), []);
    const openUser = useCallback((id: string) => setDetail({ kind: 'user', id }), []);
    const changed = useCallback(() => setRefreshKey(k => k + 1), []);

    if (loading || !user || (access.loading && !access.data && !access.error)) {
        return <PageLoader label="Loading" />;
    }
    if (!access.data) {
        return (
            <AppShell>
                <EmptyState
                    icon={<ShieldCheck size={22} />}
                    title="This page isn't available"
                    body={access.error === 'Only global admins can do this.' ? 'Global admin is limited to the accounts set up as platform administrators.' : access.error ?? undefined}
                />
            </AppShell>
        );
    }

    return (
        <AppShell wide>
            <PageHeader title="Global admin" subtitle="Every household and person on WhatToCook: usage, access and platform settings." />
            <div role="tablist" aria-label="Global admin sections" className="-mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-line px-4 scrollbar-hide sm:mx-0 sm:px-0">
                {TABS.map(t => {
                    const Icon = t.icon;
                    const active = t.id === tab;
                    return (
                        <button
                            key={t.id}
                            role="tab"
                            id={`tab-${t.id}`}
                            aria-selected={active}
                            aria-controls={`panel-${t.id}`}
                            type="button"
                            onClick={() => choose(t.id)}
                            className={cn(
                                '-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors',
                                active ? 'border-accent text-accent-strong' : 'border-transparent text-ink-muted hover:text-ink',
                            )}
                        >
                            <Icon size={16} aria-hidden="true" />
                            {t.label}
                        </button>
                    );
                })}
            </div>

            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
                {tab === 'overview' && <OverviewTab key={refreshKey} onOpenHouse={openHouse} onOpenUser={openUser} />}
                {tab === 'houses' && <HousesTab onOpenHouse={openHouse} refreshKey={refreshKey} />}
                {tab === 'people' && <UsersTab onOpenUser={openUser} refreshKey={refreshKey} />}
                {tab === 'sessions' && <SessionsTab onOpenUser={openUser} />}
                {tab === 'analytics' && <AnalyticsTab onOpenHouse={openHouse} onOpenUser={openUser} />}
                {tab === 'audit' && <AuditTab key={refreshKey} onOpenHouse={openHouse} onOpenUser={openUser} />}
                {tab === 'settings' && <SettingsTab />}
            </div>

            <HouseDetailDialog houseId={detail?.kind === 'house' ? detail.id : null} onClose={() => setDetail(null)} onOpenUser={openUser} onChanged={changed} />
            <UserDetailDialog uid={detail?.kind === 'user' ? detail.id : null} onClose={() => setDetail(null)} onOpenHouse={openHouse} onChanged={changed} />
        </AppShell>
    );
}
