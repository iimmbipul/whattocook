'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarDays, ShieldCheck, UserPlus } from 'lucide-react';
import { createUser, getAllHouseholdMembers } from '@/lib/auth';
import type { HouseholdMember, UserRole } from '@/types/meal';
import BulkResponsibilityManager from '@/components/BulkResponsibilityManager';
import GroceryAdmin from '@/components/grocery/GroceryAdmin';
import MilkbasketAdmin from '@/components/milkbasket/MilkbasketAdmin';
import MemberPasswords from '@/components/admin/MemberPasswords';
import MultiDatePicker from '@/components/MultiDatePicker';
import { isSameDay } from 'date-fns';
import { useLocale } from '@/context/LocaleContext';
import { useAuth } from '@/components/AuthProvider';
import AppShell, { PageHeader } from '@/components/AppShell';
import { Section } from '@/components/ui/Card';
import { Alert, Field, Select, TextInput } from '@/components/ui/Field';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/ui/Spinner';

/**
 * House Admin: what the household owner manages for their own household —
 * people, cooking duties, grocery settings and Milkbasket. Platform-wide tools
 * (shared menu templates, the database editor, credential hashing, the default
 * grocery catalogue, creating other households) live in Global admin.
 */
export default function AdminPage() {
    const router = useRouter();
    const { t } = useLocale();
    const { user, loading: authLoading } = useAuth();

    const [formData, setFormData] = useState({
        email: '',
        password: '',
        role: 'member' as UserRole,
        phoneNumber: '',
    });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    const [selectedDates, setSelectedDates] = useState<Date[]>([new Date()]);
    const [members, setMembers] = useState<HouseholdMember[]>([]);

    // Only the owner ('user' role) manages the household. The server layout and
    // every server action enforce this; this just avoids rendering for others.
    useEffect(() => {
        if (authLoading) return; // wait for auth to resolve
        if (!user || user.role !== 'user') {
            router.push('/');
            return;
        }
        getAllHouseholdMembers().then((list) => {
            setMembers(list);
        });
    }, [user, authLoading, router]);

    const handleDateToggle = (date: Date) => {
        setSelectedDates(prev => {
            const exists = prev.some(d => isSameDay(d, date));
            if (exists) {
                return prev.filter(d => !isSameDay(d, date));
            } else {
                return [...prev, date];
            }
        });
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError('');
        setSuccess('');

        try {
            const result = await createUser(
                formData.email,
                formData.password,
                formData.role,
                formData.phoneNumber,
                user?.uid
            );

            if (result.success) {
                setSuccess(t('admin.userCreatedSuccess', { userId: result.userId ?? '' }));
                setFormData({
                    email: '',
                    password: '',
                    role: 'member',
                    phoneNumber: '',
                });
            } else {
                setError(result.error || 'Failed to create user');
            }
        } catch (err: unknown) {
            console.error('Error creating user:', err);
            setError(err instanceof Error ? err.message : 'Failed to create user');
        } finally {
            setLoading(false);
        }
    };

    if (authLoading || !user || user.role !== 'user') {
        return <PageLoader label={t('common.loading')} />;
    }

    const isCook = formData.role === 'cook';

    return (
        <AppShell>
            <PageHeader title={t('nav.admin')} subtitle={t('admin.userManagementDesc')} />

            <div className="space-y-4">
                {/* Add people to this household */}
                <Section icon={<UserPlus size={18} />} title={t('admin.userManagementTitle')}>
                    <form onSubmit={handleSubmit} className="space-y-4">
                        {error && <Alert tone="error">{error}</Alert>}
                        {success && <Alert tone="success">{success}</Alert>}

                        <Field label={t('admin.roleLabel')} required>
                            <Select value={formData.role} onChange={(e) => setFormData({ ...formData, role: e.target.value as UserRole })}>
                                <option value="member">{t('admin.roleMember')}</option>
                                <option value="cook">{t('admin.roleCook')}</option>
                            </Select>
                        </Field>

                        {!isCook ? (
                            <>
                                <Field label={t('admin.emailLabel')} required>
                                    <TextInput type="email" autoComplete="off" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} placeholder="name@example.com" />
                                </Field>
                                <Field label={t('admin.passwordLabel')} required hint={t('admin.passwordHint')}>
                                    <TextInput type="password" autoComplete="new-password" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} placeholder={t('admin.passwordPlaceholder')} minLength={6} />
                                </Field>
                                <Field label={t('admin.phoneLabel')} hint={t('admin.phoneHint')}>
                                    <TextInput type="tel" inputMode="tel" value={formData.phoneNumber} onChange={(e) => setFormData({ ...formData, phoneNumber: e.target.value })} placeholder={t('admin.phonePlaceholder')} />
                                </Field>
                            </>
                        ) : (
                            <>
                                <Field label="Cook’s phone number" required>
                                    <TextInput type="tel" inputMode="tel" value={formData.phoneNumber} onChange={(e) => setFormData({ ...formData, phoneNumber: e.target.value })} placeholder="+919876543210" />
                                </Field>
                                <Field label="Login PIN" required hint="4–6 digits, used with the phone number to log in.">
                                    <TextInput type="password" inputMode="numeric" autoComplete="new-password" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} placeholder="••••" />
                                </Field>
                            </>
                        )}

                        <div className="flex justify-end pt-1">
                            <Button type="submit" loading={loading} loadingText={t('admin.creatingButton')} className="w-full sm:w-auto">
                                {t('admin.createButton')}
                            </Button>
                        </div>
                    </form>
                </Section>

                {/* Members who forgot their password */}
                <MemberPasswords members={members} />

                {/* Assign duties */}
                <Section icon={<CalendarDays size={18} />} title={t('admin.assignTitle')} description={t('admin.assignDesc')}>
                    <div className="space-y-5">
                        <MultiDatePicker selectedDates={selectedDates} onDateToggle={handleDateToggle} />
                        <div className="border-t border-line pt-5">
                            <BulkResponsibilityManager
                                selectedDates={selectedDates}
                                members={members}
                                onSuccess={() => { }}
                                householdId={user.uid}
                            />
                        </div>
                    </div>
                </Section>

                {/* Grocery settings for this household */}
                <GroceryAdmin />

                {/* Milkbasket auto-order (households in MB_HOUSEHOLD_IDS) */}
                <MilkbasketAdmin />

                {/* Platform tools moved out of the house Admin page. */}
                {user.appAdmin && (
                    <Link
                        href="/global-admin"
                        className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-5 py-4 text-sm shadow-card transition-colors hover:bg-surface-muted"
                    >
                        <ShieldCheck size={18} className="shrink-0 text-accent-strong" aria-hidden="true" />
                        <span className="min-w-0">
                            <span className="block font-semibold text-ink">Global admin</span>
                            <span className="block text-ink-muted">Shared menu templates, the grocery catalogue, the database editor and every household are there now.</span>
                        </span>
                    </Link>
                )}
            </div>
        </AppShell>
    );
}
