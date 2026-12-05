'use client';

import { useState, useEffect, useRef } from 'react';
import { Flame, Scale, Pizza, Sparkles, ChevronRight, RefreshCw, SearchX, Clock, Leaf, Egg, Drumstick, Dumbbell } from 'lucide-react';
import { fetchSwapSuggestions, generateSwapMealDetails } from '@/lib/ai';
import type { BaseDiet, DishDiet, SwapSuggestion } from '@/lib/swaps/rules';
import type { SwapTab } from '@/lib/swaps/prompts';
import { updateMeal } from '@/lib/firestore';
import { translateTexts } from '@/lib/translate';
import { supportedLocales } from '@/lib/i18n';
import type { MealDocument, MealItem, MealItemTranslation } from '@/types/meal';
import { useAuth } from './AuthProvider';
import { actorFromUser } from '@/lib/actor';
import { useLocale } from '@/context/LocaleContext';
import { cn } from '@/lib/cn';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Alert } from './ui/Field';
import { Badge } from './ui/Badge';
import { Skeleton, Spinner } from './ui/Spinner';
import { EmptyState } from './ui/Card';
import MealScopeField from './MealScopeField';

interface AlternativeMealsModalProps {
    isOpen: boolean;
    onClose: () => void;
    currentMealName: string;
    /** The dish being replaced, for its numbers at the top of the dialog. */
    currentMeal?: MealItem;
    mealId: string;
    mealType: 'breakfast' | 'lunch' | 'dinner';
    householdId: string;
    onRefresh: () => void;
}

const TAB_IDS: readonly SwapTab[] = ['fancy', 'protein', 'balanced', 'treat'];

const EMPTY_MEALS: Record<SwapTab, SwapSuggestion[]> = {
    fancy: [],
    protein: [],
    balanced: [],
    treat: [],
};

const DIET_BADGE: Record<DishDiet, { key: string; tone: 'success' | 'warning' | 'neutral'; Icon: typeof Leaf }> = {
    vegan: { key: 'swap.diet.vegan', tone: 'success', Icon: Leaf },
    veg: { key: 'swap.diet.veg', tone: 'success', Icon: Leaf },
    egg: { key: 'swap.diet.egg', tone: 'warning', Icon: Egg },
    'non-veg': { key: 'swap.diet.nonVeg', tone: 'neutral', Icon: Drumstick },
};

async function buildTranslations(
    item_name: string,
    ingredients: string[],
    cooking_instructions: string[]
): Promise<Record<string, MealItemTranslation>> {
    const translations: Record<string, MealItemTranslation> = {};
    const nonEnglishLocales = supportedLocales.filter(l => l !== 'en');

    await Promise.all(
        nonEnglishLocales.map(async (locale) => {
            try {
                const allTexts = [item_name, ...ingredients, ...cooking_instructions];
                const results = await translateTexts(allTexts, locale);

                const translatedName = results[0];
                const translatedIngredients = results.slice(1, 1 + ingredients.length);
                const translatedInstructions =
                    cooking_instructions.length > 0
                        ? results.slice(1 + ingredients.length)
                        : undefined;

                translations[locale] = {
                    item_name: translatedName,
                    ingredients: translatedIngredients,
                    ...(translatedInstructions ? { cooking_instructions: translatedInstructions } : {}),
                };
            } catch (err) {
                console.warn(`[AlternativeMeals] Failed to translate to ${locale}:`, err);
            }
        })
    );
    return translations;
}

/** "420 kcal · 22 g protein · 25 min · Veg": whatever is known. */
function DishFacts({ kcal, protein, minutes, diet, className }: {
    kcal?: number | null;
    protein?: number | null;
    minutes?: number | null;
    diet?: DishDiet;
    className?: string;
}) {
    const { t } = useLocale();
    const badge = diet ? DIET_BADGE[diet] : null;
    return (
        <span className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted', className)}>
            {!!kcal && (
                <span className="inline-flex items-center gap-1">
                    <Flame size={14} aria-hidden="true" /> {kcal} kcal
                </span>
            )}
            {!!protein && (
                <span className="inline-flex items-center gap-1">
                    <Dumbbell size={14} aria-hidden="true" /> {t('swap.proteinG', { grams: protein })}
                </span>
            )}
            {!!minutes && (
                <span className="inline-flex items-center gap-1">
                    <Clock size={14} aria-hidden="true" /> {t('mealCard.prepTime', { minutes })}
                </span>
            )}
            {badge && (
                <Badge tone={badge.tone}><badge.Icon size={12} aria-hidden="true" /> {t(badge.key)}</Badge>
            )}
        </span>
    );
}

export default function AlternativeMealsModal({
    isOpen,
    onClose,
    currentMealName,
    currentMeal,
    mealId,
    mealType,
    householdId,
    onRefresh
}: AlternativeMealsModalProps) {
    const { user: authUser } = useAuth();
    const { t } = useLocale();
    const [activeTab, setActiveTab] = useState<SwapTab>('fancy');
    const [mealsMap, setMealsMap] = useState<Record<SwapTab, SwapSuggestion[]>>(EMPTY_MEALS);
    // Mirrors mealsMap so a tab can leave out what the others already show.
    const mealsRef = useRef<Record<SwapTab, SwapSuggestion[]>>(EMPTY_MEALS);
    const fetchedTabs = useRef<Set<string>>(new Set());
    const [diet, setDiet] = useState<BaseDiet | null>(null);
    const [isLoadingMeals, setIsLoadingMeals] = useState<boolean>(false);
    const [loadError, setLoadError] = useState(false);
    const [reloadToken, setReloadToken] = useState(0);
    // A suggestion the user picked but hasn't confirmed yet.
    const [pending, setPending] = useState<SwapSuggestion | null>(null);
    const [everyMonth, setEveryMonth] = useState(false);
    const [updatingMealName, setUpdatingMealName] = useState<string | null>(null);
    const [swapError, setSwapError] = useState<'failed' | 'rules' | null>(null);

    // Reset fetched tabs when the modal closes or meal name changes
    useEffect(() => {
        if (!isOpen) {
            fetchedTabs.current.clear();
            mealsRef.current = EMPTY_MEALS;
            setMealsMap(EMPTY_MEALS);
            setActiveTab('fancy');
            setPending(null);
            setEveryMonth(false);
            setSwapError(null);
            setLoadError(false);
        }
    }, [isOpen, currentMealName]);

    useEffect(() => {
        if (!isOpen) return;

        const cacheKey = `${currentMealName}-${activeTab}`;
        if (fetchedTabs.current.has(cacheKey)) return;

        let cancelled = false;
        const loadMeals = async () => {
            setIsLoadingMeals(true);
            setLoadError(false);
            try {
                const shownElsewhere = TAB_IDS
                    .filter(tab => tab !== activeTab)
                    .flatMap(tab => mealsRef.current[tab].map(m => m.item_name));
                const result = await fetchSwapSuggestions({
                    mealId,
                    mealType,
                    tab: activeTab,
                    currentMealName,
                    exclude: shownElsewhere,
                });
                if (cancelled) return;
                if (!result) {
                    setLoadError(true);
                    return;
                }
                setDiet(result.diet);
                mealsRef.current = { ...mealsRef.current, [activeTab]: result.suggestions };
                setMealsMap(mealsRef.current);
                fetchedTabs.current.add(cacheKey);
            } catch (err) {
                console.error("Failed to load alternatives:", err);
                if (!cancelled) setLoadError(true);
            } finally {
                if (!cancelled) setIsLoadingMeals(false);
            }
        };

        loadMeals();
        return () => { cancelled = true; };
    }, [isOpen, activeTab, currentMealName, mealId, mealType, householdId, reloadToken]);

    const mealLabel = t(`mealCard.${mealType}`);
    const tabs = [
        { id: 'fancy' as SwapTab, label: t('swap.tabFancy'), icon: Sparkles },
        { id: 'protein' as SwapTab, label: t('swap.tabProtein'), icon: Flame },
        { id: 'balanced' as SwapTab, label: t('swap.tabBalanced'), icon: Scale },
        { id: 'treat' as SwapTab, label: t('swap.tabTreat'), icon: Pizza },
    ];

    const currentMeals = mealsMap[activeTab];

    const handleSelectMeal = async (selectedMeal: SwapSuggestion) => {
        if (updatingMealName) return; // Prevent multiple clicks
        setUpdatingMealName(selectedMeal.item_name);
        setSwapError(null);

        try {
            // 1. Write the recipe within the household's food rules (checked on the server)
            const result = await generateSwapMealDetails({
                name: selectedMeal.item_name,
                mealType,
                kcal: selectedMeal.kcal,
                protein_g: selectedMeal.protein_g,
            });
            if (!result.ok) {
                setSwapError(result.reason);
                return;
            }
            const data = result.meal;

            // 2. Build translations
            const translations = await buildTranslations(
                selectedMeal.item_name,
                data.ingredients,
                data.cooking_instructions
            );

            // 3. Create updated meal object
            const updatedMeal: MealItem = {
                item_name: selectedMeal.item_name,
                ingredients: data.ingredients,
                recipe_url: "",
                image_url: "",
                calories: data.calories,
                prep_time_minutes: data.prep_time_minutes,
                is_vegetarian: data.is_vegetarian,
                cooking_instructions: data.cooking_instructions,
                nutrients: {
                    protein_g: data.protein_g,
                    carbs_g: data.carbs_g,
                    fat_g: data.fat_g,
                    fiber_g: data.fiber_g,
                },
                translations: Object.keys(translations).length > 0 ? translations : undefined,
            };

            // 4. Update in Firestore
            const changes: Partial<MealDocument> = {};
            changes[mealType] = updatedMeal;
            const saved = await updateMeal(mealId, changes, householdId, everyMonth, actorFromUser(authUser));
            if (!saved) throw new Error('The swap was not saved');

            if (onRefresh) onRefresh();
            onClose();

        } catch (error) {
            console.error("Error updating meal:", error);
            setSwapError('failed');
        } finally {
            setUpdatingMealName(null);
        }
    };

    const busy = !!updatingMealName;

    // Step 2: confirm the chosen dish before anything is overwritten.
    const confirmFooter = pending ? (
        <>
            <Button variant="secondary" onClick={() => { setPending(null); setSwapError(null); }} disabled={busy}>
                {t('common.back')}
            </Button>
            <Button onClick={() => handleSelectMeal(pending)} loading={busy} loadingText={t('swap.updating', { name: pending.item_name })}>
                {t('swap.confirmButton')}
            </Button>
        </>
    ) : undefined;

    const baseline = currentMeal && currentMeal.calories > 0 ? currentMeal : null;

    return (
        <Dialog
            open={isOpen}
            onClose={onClose}
            dismissible={!busy}
            title={pending ? t('swap.confirmTitle', { name: pending.item_name }) : t('swap.title', { meal: mealLabel.toLowerCase() })}
            description={pending ? undefined : t('swap.subtitle', { name: currentMealName })}
            closeLabel={t('common.close')}
            footer={confirmFooter}
        >
            {pending ? (
                <div className="space-y-4">
                    {pending.description && <p className="text-[15px] leading-relaxed text-ink">{pending.description}</p>}
                    <DishFacts kcal={pending.kcal} protein={pending.protein_g} minutes={pending.prep_minutes} diet={pending.diet} />
                    <p className="text-sm text-ink-muted">
                        {t('swap.confirmBody', { name: pending.item_name, meal: mealLabel.toLowerCase() })}
                    </p>
                    <MealScopeField mealId={mealId} everyMonth={everyMonth} onChange={setEveryMonth} disabled={busy} />
                    {swapError && (
                        <Alert tone="error">
                            {swapError === 'rules' ? t('swap.breaksRules', { name: pending.item_name }) : t('swap.failed')}
                        </Alert>
                    )}
                    {busy && (
                        <div className="flex items-center gap-2 text-sm text-ink-muted" role="status">
                            <Spinner size={16} /> {t('editMeal.aiWriting')}
                        </div>
                    )}
                </div>
            ) : (
                <>
                    {baseline && (
                        <p className="-mt-1 mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted">
                            <span className="font-semibold text-ink">{t('swap.nowLabel')}</span>
                            <DishFacts kcal={baseline.calories} protein={baseline.nutrients?.protein_g} minutes={baseline.prep_time_minutes} />
                        </p>
                    )}
                    <div role="group" aria-label={t('swap.title', { meal: mealLabel.toLowerCase() })} className="-mx-5 mb-4 flex gap-2 overflow-x-auto px-5 pb-1 scrollbar-hide sm:-mx-6 sm:px-6">
                        {tabs.map((tab) => {
                            const Icon = tab.icon;
                            const isActive = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setActiveTab(tab.id)}
                                    aria-pressed={isActive}
                                    className={cn(
                                        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors duration-150',
                                        isActive ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink',
                                    )}
                                >
                                    <Icon size={15} aria-hidden="true" />
                                    {tab.label}
                                </button>
                            );
                        })}
                    </div>

                    {diet && diet !== 'non-veg' && (
                        <p className="mb-3 flex items-start gap-1.5 text-sm text-ink-muted">
                            <Leaf size={15} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
                            {t(`swap.dietNote.${diet}`)}
                        </p>
                    )}

                    {isLoadingMeals ? (
                        <div className="space-y-2" role="status" aria-label={activeTab === 'fancy' ? t('swap.loadingMenu') : t('swap.loading')}>
                            <p className="mb-3 flex items-center gap-2 text-sm text-ink-muted">
                                <Spinner size={14} />
                                {activeTab === 'fancy' ? t('swap.loadingMenu') : t('swap.loading')}
                            </p>
                            {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-[96px] w-full rounded-2xl" />)}
                        </div>
                    ) : loadError ? (
                        <EmptyState
                            icon={<SearchX size={22} />}
                            title={t('swap.error')}
                            action={
                                <Button variant="secondary" size="sm" leadingIcon={<RefreshCw size={15} aria-hidden="true" />} onClick={() => setReloadToken(n => n + 1)}>
                                    {t('common.retry')}
                                </Button>
                            }
                        />
                    ) : currentMeals.length === 0 ? (
                        <EmptyState icon={<SearchX size={22} />} title={t('swap.empty')} />
                    ) : (
                        <div className="space-y-2">
                            {activeTab === 'fancy' && <p className="mb-3 text-sm text-ink-muted">{t('swap.fancyIntro')}</p>}
                            <ul className="space-y-2">
                                {currentMeals.map((m) => (
                                    <li key={m.item_name}>
                                        <button
                                            type="button"
                                            onClick={() => setPending(m)}
                                            className="group flex w-full items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-colors hover:border-accent/50 hover:bg-accent-soft/40"
                                        >
                                            <div className="min-w-0 flex-1">
                                                <p className="font-semibold text-ink">{m.item_name}</p>
                                                {m.description && <p className="mt-0.5 line-clamp-2 text-sm leading-relaxed text-ink-muted">{m.description}</p>}
                                                <DishFacts className="mt-2" kcal={m.kcal} protein={m.protein_g} minutes={m.prep_minutes} diet={m.diet} />
                                            </div>
                                            <ChevronRight size={18} className="shrink-0 text-ink-subtle transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </>
            )}
        </Dialog>
    );
}
