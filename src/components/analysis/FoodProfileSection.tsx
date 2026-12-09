'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { BarChart3, Salad, Trash2 } from 'lucide-react';
import { useLocale } from '@/context/LocaleContext';
import { Section } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClass } from '@/components/ui/Button';
import { Alert, Field, Select, TextInput } from '@/components/ui/Field';
import { Segmented } from '@/components/ui/Segmented';
import { Skeleton } from '@/components/ui/Spinner';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { cn } from '@/lib/cn';
import { loadFoodProfile } from '@/lib/analysis/client';
import { deleteMyFoodData, saveFoodProfile, setFoodReminder, setFoodSharing } from '@/lib/analysis/actions';
import {
    ACTIVITIES,
    ALLERGENS,
    FAT_SHARE,
    FIBER_PER_1000_KCAL,
    GOALS,
    MIN_CALORIES,
    OVERRIDE_KEYS,
    OVERRIDE_LIMITS,
    PERSONAL_DIETS,
    PROFILE_LIMITS,
    PROTEIN_PER_KG,
    SEXES,
    type Allergen,
    type FoodProfile,
    type OverrideKey,
    type ProfileField,
    type Target,
    type TargetOverrides,
} from '@/lib/analysis/targets';
import type { FoodProfileData } from '@/lib/analysis/types';
import { formatNumber, formatNutrient } from './format';

interface Form {
    birth_year: string;
    sex: string;
    height_cm: string;
    weight_kg: string;
    activity: string;
    goal: string;
    diet: string;
    allergies: Allergen[];
    overrides: Record<OverrideKey, string>;
}

const text = (v: number | string | undefined) => (v === undefined ? '' : String(v));

function toForm(profile: FoodProfile, overrides: TargetOverrides): Form {
    return {
        birth_year: text(profile.birth_year),
        sex: text(profile.sex),
        height_cm: text(profile.height_cm),
        weight_kg: text(profile.weight_kg),
        activity: text(profile.activity),
        goal: text(profile.goal),
        diet: text(profile.diet),
        allergies: profile.allergies ?? [],
        overrides: Object.fromEntries(OVERRIDE_KEYS.map(k => [k, text(overrides[k])])) as Record<OverrideKey, string>,
    };
}

/**
 * "My food profile" on the Profile page: the optional private profile, the
 * daily targets worked out from it (each can be typed in instead), how they
 * were worked out, and the person's food-data settings. Only the person sees
 * any of it.
 */
export default function FoodProfileSection() {
    const { t, locale } = useLocale();
    const { confirm, dialog } = useConfirm();
    const [data, setData] = useState<FoodProfileData | null>(null);
    const [failed, setFailed] = useState(false);
    const [form, setForm] = useState<Form | null>(null);
    const [saving, setSaving] = useState(false);
    const [fieldError, setFieldError] = useState<ProfileField | OverrideKey | null>(null);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const [settingMessage, setSettingMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const [deleting, setDeleting] = useState(false);

    const show = (next: FoodProfileData) => {
        setData(next);
        setForm(toForm(next.profile, next.overrides));
    };

    useEffect(() => {
        let alive = true;
        loadFoodProfile().then(next => {
            if (!alive) return;
            if (next) show(next);
            else setFailed(true);
        });
        return () => {
            alive = false;
        };
    }, []);

    const set = <K extends keyof Form>(key: K, value: Form[K]) => {
        setForm(f => (f ? { ...f, [key]: value } : f));
        setMessage(null);
        if (fieldError === key) setFieldError(null);
    };
    const setOverride = (key: OverrideKey, value: string) => {
        setForm(f => (f ? { ...f, overrides: { ...f.overrides, [key]: value } } : f));
        setMessage(null);
        if (fieldError === key) setFieldError(null);
    };

    const save = async (e: FormEvent) => {
        e.preventDefault();
        if (!form) return;
        setSaving(true);
        setMessage(null);
        setFieldError(null);
        const { overrides, ...profile } = form;
        const result = await saveFoodProfile({ profile, overrides }).catch(() => null);
        setSaving(false);
        if (result?.ok) {
            show(result.data);
            setMessage({ ok: true, text: t('foodProfile.saved') });
        } else if (result && result.error === 'invalid') {
            setFieldError(result.field);
            setMessage({ ok: false, text: t('foodProfile.checkField') });
        } else setMessage({ ok: false, text: t('foodProfile.saveError') });
    };

    const changeSharing = async (on: boolean) => {
        if (!data || data.sharing.on === on) return;
        setSettingMessage(null);
        setData({ ...data, sharing: { ...data.sharing, on } });
        const ok = await setFoodSharing(on).catch(() => false);
        if (!ok) setData(d => (d ? { ...d, sharing: { ...d.sharing, on: !on } } : d));
        setSettingMessage({ ok, text: t(ok ? 'foodProfile.settingSaved' : 'foodProfile.saveError') });
    };

    const changeReminder = async (weekly: boolean) => {
        if (!data || data.reminder.weekly === weekly) return;
        setSettingMessage(null);
        setData({ ...data, reminder: { weekly } });
        const ok = await setFoodReminder(weekly).catch(() => false);
        if (!ok) setData(d => (d ? { ...d, reminder: { weekly: !weekly } } : d));
        setSettingMessage({ ok, text: t(ok ? 'foodProfile.settingSaved' : 'foodProfile.saveError') });
    };

    const remove = async () => {
        const ok = await confirm({
            title: t('foodProfile.delete.title'),
            message: t('foodProfile.delete.message'),
            confirmLabel: t('foodProfile.delete.confirm'),
            tone: 'danger',
        });
        if (!ok) return;
        setDeleting(true);
        setSettingMessage(null);
        const done = await deleteMyFoodData().catch(() => false);
        if (done) {
            const next = await loadFoodProfile();
            if (next) show(next);
        }
        setDeleting(false);
        setSettingMessage({ ok: done, text: t(done ? 'foodProfile.delete.done' : 'foodProfile.delete.error') });
    };

    const errorFor = (field: ProfileField | OverrideKey, range?: readonly [number, number]) =>
        fieldError === field
            ? range
                ? t('foodProfile.range', { min: formatNumber(range[0], locale), max: formatNumber(range[1], locale) })
                : t('foodProfile.checkField')
            : undefined;

    const year = data?.currentYear ?? new Date().getFullYear();

    return (
        <Section
            icon={<Salad size={18} />}
            title={t('foodProfile.title')}
            description={t('foodProfile.description')}
            action={
                <Link href="/analysis" className={buttonClass('soft', 'sm')}>
                    <BarChart3 size={15} aria-hidden="true" /> {t('foodProfile.openAnalysis')}
                </Link>
            }
        >
            {dialog}
            {!data || !form ? (
                failed ? (
                    <Alert tone="error">{t('foodProfile.loadError')}</Alert>
                ) : (
                    <div className="space-y-3" aria-busy="true">
                        <Skeleton className="h-11 w-full" />
                        <Skeleton className="h-11 w-full" />
                        <Skeleton className="h-24 w-full" />
                    </div>
                )
            ) : (
                <div className="space-y-6">
                    <form onSubmit={save} className="space-y-5" noValidate>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label={t('foodProfile.birthYear')} error={errorFor('birth_year', [year - 110, year - 2])}>
                                <TextInput
                                    inputMode="numeric"
                                    autoComplete="bday-year"
                                    value={form.birth_year}
                                    onChange={e => set('birth_year', e.target.value.replace(/\D/g, '').slice(0, 4))}
                                    placeholder={String(year - 30)}
                                />
                            </Field>
                            <Field label={t('foodProfile.sex')} error={errorFor('sex')}>
                                <Select value={form.sex} onChange={e => set('sex', e.target.value)}>
                                    <option value="">{t('foodProfile.notGiven')}</option>
                                    {SEXES.map(s => (
                                        <option key={s} value={s}>{t(`foodProfile.sexOption.${s}`)}</option>
                                    ))}
                                </Select>
                            </Field>
                            <Field label={t('foodProfile.height')} error={errorFor('height_cm', PROFILE_LIMITS.height_cm)}>
                                <TextInput
                                    inputMode="decimal"
                                    value={form.height_cm}
                                    onChange={e => set('height_cm', e.target.value.replace(/[^\d.]/g, '').slice(0, 5))}
                                    placeholder="160"
                                />
                            </Field>
                            <Field label={t('foodProfile.weight')} error={errorFor('weight_kg', PROFILE_LIMITS.weight_kg)}>
                                <TextInput
                                    inputMode="decimal"
                                    value={form.weight_kg}
                                    onChange={e => set('weight_kg', e.target.value.replace(/[^\d.]/g, '').slice(0, 5))}
                                    placeholder="60"
                                />
                            </Field>
                            <Field label={t('foodProfile.activity')} error={errorFor('activity')}>
                                <Select value={form.activity} onChange={e => set('activity', e.target.value)}>
                                    <option value="">{t('foodProfile.notGiven')}</option>
                                    {ACTIVITIES.map(a => (
                                        <option key={a} value={a}>{t(`foodProfile.activityOption.${a}`)}</option>
                                    ))}
                                </Select>
                            </Field>
                            <Field label={t('foodProfile.goal')} error={errorFor('goal')}>
                                <Select value={form.goal} onChange={e => set('goal', e.target.value)}>
                                    <option value="">{t('foodProfile.notGiven')}</option>
                                    {GOALS.map(g => (
                                        <option key={g} value={g}>{t(`foodProfile.goalOption.${g}`)}</option>
                                    ))}
                                </Select>
                            </Field>
                            <Field label={t('foodProfile.diet')} hint={t('foodProfile.dietHint')} error={errorFor('diet')} className="sm:col-span-2">
                                <Select value={form.diet || 'household'} onChange={e => set('diet', e.target.value === 'household' ? '' : e.target.value)}>
                                    {PERSONAL_DIETS.map(d => (
                                        <option key={d} value={d}>{t(`foodProfile.dietOption.${d}`)}</option>
                                    ))}
                                </Select>
                            </Field>
                        </div>

                        <fieldset>
                            <legend className="text-sm font-medium text-ink">{t('foodProfile.allergies')}</legend>
                            <p className="mt-0.5 text-xs text-ink-muted">{t('foodProfile.allergiesHint')}</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                                {ALLERGENS.map(a => {
                                    const on = form.allergies.includes(a);
                                    return (
                                        <button
                                            key={a}
                                            type="button"
                                            aria-pressed={on}
                                            onClick={() => set('allergies', on ? form.allergies.filter(x => x !== a) : [...form.allergies, a])}
                                            className={cn(
                                                'h-9 rounded-full border px-3.5 text-sm font-medium transition-colors',
                                                on ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line bg-surface text-ink-muted hover:text-ink',
                                            )}
                                        >
                                            {t(`foodProfile.allergen.${a}`)}
                                        </button>
                                    );
                                })}
                            </div>
                        </fieldset>

                        <div>
                            <h3 className="text-sm font-semibold text-ink">{t('foodProfile.targetsTitle')}</h3>
                            {data.targets.under18 ? (
                                <Alert tone="info" className="mt-2">{t('foodProfile.under18')}</Alert>
                            ) : (
                                <>
                                    <p className="mt-0.5 text-xs text-ink-muted">{t('foodProfile.targetsHint')}</p>
                                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                        {OVERRIDE_KEYS.map(key => (
                                            <TargetRow
                                                key={key}
                                                targetKey={key}
                                                target={data.targets.byKey[key]}
                                                typed={form.overrides[key]}
                                                onType={value => setOverride(key, value)}
                                                error={errorFor(key, OVERRIDE_LIMITS[key])}
                                            />
                                        ))}
                                    </div>
                                </>
                            )}
                            <p className="mt-3 text-xs text-ink-muted">{t('foodProfile.pregnancy')}</p>
                        </div>

                        {!data.targets.under18 && <Working data={data} />}

                        <div className="flex flex-wrap items-center gap-3">
                            <Button type="submit" loading={saving} loadingText={t('foodProfile.saving')}>
                                {t('foodProfile.save')}
                            </Button>
                            <p role="status" className={message ? `text-sm ${message.ok ? 'text-success' : 'text-danger'}` : 'sr-only'}>
                                {message?.text ?? ''}
                            </p>
                        </div>
                    </form>

                    <div className="space-y-5 border-t border-line pt-5">
                        {data.sharing.allowed && (
                            <div>
                                <h3 className="text-sm font-semibold text-ink">{t('foodProfile.share.title')}</h3>
                                <p className="mb-2 mt-0.5 text-xs text-ink-muted">{t('foodProfile.share.description')}</p>
                                <Segmented<'private' | 'shared'>
                                    label={t('foodProfile.share.title')}
                                    value={data.sharing.on ? 'shared' : 'private'}
                                    onChange={v => changeSharing(v === 'shared')}
                                    options={[
                                        { value: 'private', label: t('foodProfile.share.private') },
                                        { value: 'shared', label: t('foodProfile.share.shared') },
                                    ]}
                                />
                            </div>
                        )}
                        <div>
                            <h3 className="text-sm font-semibold text-ink">{t('foodProfile.reminder.title')}</h3>
                            <p className="mb-2 mt-0.5 text-xs text-ink-muted">{t('foodProfile.reminder.description')}</p>
                            <Segmented<'off' | 'weekly'>
                                label={t('foodProfile.reminder.title')}
                                value={data.reminder.weekly ? 'weekly' : 'off'}
                                onChange={v => changeReminder(v === 'weekly')}
                                options={[
                                    { value: 'off', label: t('foodProfile.reminder.off') },
                                    { value: 'weekly', label: t('foodProfile.reminder.weekly') },
                                ]}
                            />
                        </div>
                        <div>
                            <Button variant="danger-soft" size="sm" loading={deleting} leadingIcon={<Trash2 size={15} aria-hidden="true" />} onClick={remove}>
                                {t('foodProfile.delete.button')}
                            </Button>
                            <p className="mt-1.5 text-xs text-ink-muted">{t('foodProfile.delete.hint')}</p>
                        </div>
                        <p role="status" className={settingMessage ? `text-sm ${settingMessage.ok ? 'text-success' : 'text-danger'}` : 'sr-only'}>
                            {settingMessage?.text ?? ''}
                        </p>
                    </div>
                </div>
            )}
        </Section>
    );
}

/** One daily target: the value and how it was set, with a box to type your own. */
function TargetRow({
    targetKey,
    target,
    typed,
    onType,
    error,
}: {
    targetKey: OverrideKey;
    target: Target;
    typed: string;
    onType: (value: string) => void;
    error?: string;
}) {
    const { t, locale } = useLocale();
    const worked = target.source === 'worked_out' && target.value !== null;
    const needs = target.needs.map(f => t(`foodProfile.field.${f}`)).join(', ');
    const hint =
        target.source === 'typed'
            ? t('foodProfile.source.typed')
            : worked
              ? `${t('foodProfile.source.worked_out')}${target.approximate ? ` · ${t('foodProfile.source.approximate')}` : ''}`
              : needs
                ? t('foodProfile.needs', { fields: needs })
                : t('foodProfile.source.missing');
    return (
        <Field label={t(`foodProfile.target.${targetKey}`)} hint={hint} error={error}>
            <TextInput
                inputMode="numeric"
                value={typed}
                onChange={e => onType(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder={worked ? formatNutrient(targetKey, target.value as number, locale, false) : '–'}
            />
        </Field>
    );
}

/** "How this was worked out": each step of the calorie target and the rule behind every other one. */
function Working({ data }: { data: FoodProfileData }) {
    const { t, locale } = useLocale();
    const { working, profile, targets } = data;
    const kcal = targets.byKey.kcal;
    const protein = targets.byKey.protein_g;
    const n = (v: number, digits = 0) => formatNumber(v, locale, digits);
    const lines: string[] = [];

    if (kcal.source === 'typed' && kcal.value !== null) lines.push(t('foodProfile.how.kcalTyped', { kcal: n(kcal.value) }));
    else if (working && kcal.value !== null) {
        lines.push(
            t('foodProfile.how.resting', {
                weight: n(profile.weight_kg ?? 0, 1),
                height: n(profile.height_cm ?? 0, 1),
                age: n(working.age),
                resting: n(Math.round(working.restingKcal)),
            }),
        );
        if (!profile.sex || profile.sex === 'unspecified') lines.push(t('foodProfile.how.midpoint'));
        lines.push(t('foodProfile.how.activity', { factor: n(working.activityFactor, 3), activity: t(`foodProfile.activityOption.${profile.activity}`) }));
        if (working.goalFactor !== 1) lines.push(t('foodProfile.how.goal', { factor: n(working.goalFactor, 2), goal: t(`foodProfile.goalOption.${profile.goal}`) }));
        if (working.floorApplied) lines.push(t('foodProfile.how.floor', { min: n(MIN_CALORIES) }));
        lines.push(t('foodProfile.how.kcalResult', { kcal: n(kcal.value) }));
    }
    if (protein.source === 'typed' && protein.value !== null) lines.push(t('foodProfile.how.proteinTyped', { protein: n(protein.value) }));
    else if (protein.value !== null && profile.goal && profile.weight_kg) {
        lines.push(t('foodProfile.how.protein', { perKg: n(PROTEIN_PER_KG[profile.goal], 2), weight: n(profile.weight_kg, 1), protein: n(protein.value) }));
    }
    if (kcal.value !== null) {
        lines.push(t('foodProfile.how.fat', { share: n(FAT_SHARE * 100) }));
        lines.push(t('foodProfile.how.carbs'));
        lines.push(t('foodProfile.how.fiber', { perThousand: n(FIBER_PER_1000_KCAL) }));
    }
    lines.push(t('foodProfile.how.micros'));

    return (
        <details className="group rounded-xl border border-line bg-surface-muted/40 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-ink">{t('foodProfile.how.title')}</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-muted">
                {lines.map(line => (
                    <li key={line}>{line}</li>
                ))}
            </ul>
            <p className="mt-2 text-xs text-ink-subtle">{t('foodProfile.how.sources')}</p>
            {kcal.source !== 'missing' && <Badge tone="neutral" className="mt-2">{t('foodProfile.how.guide')}</Badge>}
        </details>
    );
}
