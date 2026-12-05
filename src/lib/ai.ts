'use server';

import { generateText, Output } from 'ai';
import { z } from 'zod';
import { generationProviderOptions, runWithFallback } from './aiModels';
import { getSessionUser } from './server/currentUser';
import { authorizeHousehold, isValidMealId } from './server/guards';
import { readPendingSignup } from './server/session';
import { loadFoodRules, loadSwapContext, readSwapCache, swapCacheId, writeSwapCache } from './server/swapContext';
import {
    CONTAINS_TAGS,
    animalProductsIn,
    checkRecipe,
    cleanNames,
    cleanSuggestions,
    dishKey,
    ruleBreaks,
    type BaseDiet,
    type SwapSuggestion,
} from './swaps/rules';
import {
    SUGGESTIONS_TO_ASK,
    SUGGESTIONS_TO_SHOW,
    SWAP_PROMPT_VERSION,
    SWAP_SLOTS,
    SWAP_TABS,
    recipeRulesPrompt,
    swapSystemPrompt,
    swapUserPrompt,
    type DishBrief,
    type SwapSlot,
    type SwapTab,
} from './swaps/prompts';

/** These actions spend the AI provider quota, so they require a signed-in user. */
const MAX_MEAL_NAME_LENGTH = 120;

// Gemini 3.5 Flash-Lite is the primary model, with Groq gpt-oss-20b as the
// fallback (see ./aiModels). Both providers enforce these zod schemas through
// native structured output, so there is no hand-written JSON parsing.

// Short scalar fields come first: models sometimes close the object early
// after long arrays, so asking for the numbers up front is more reliable.
const mealSchema = z.object({
    calories: z.number(),
    prep_time_minutes: z.number(),
    is_vegetarian: z.boolean(),
    protein_g: z.number(),
    carbs_g: z.number(),
    fat_g: z.number(),
    fiber_g: z.number(),
    ingredients: z.array(z.string()),
    cooking_instructions: z.array(z.string())
});

export type GeneratedMealData = z.infer<typeof mealSchema>;

const MEAL_DETAILS_SYSTEM = `You are an expert chef and nutritionist. You will be given the name of a meal.
Provide the estimated total serving calories, prep/cook time in minutes, whether it is vegetarian,
estimated macronutrients in grams (protein_g, carbs_g, fat_g, fiber_g), the likely ingredients,
and step-by-step cooking instructions. Fill in every field.
Be concise and reasonably accurate regarding nutritional estimates.`;

async function writeMealDetails(mealName: string, extraRules?: string): Promise<GeneratedMealData> {
    return runWithFallback('meal details', async ({ model, maxRetries }) => {
        const { output } = await generateText({
            model,
            maxRetries,
            output: Output.object({ schema: mealSchema, name: 'meal_details' }),
            system: extraRules ? `${MEAL_DETAILS_SYSTEM}\n\n${extraRules}` : MEAL_DETAILS_SYSTEM,
            prompt: `Meal name: ${mealName}`,
            temperature: 0.2,
            providerOptions: generationProviderOptions,
        });
        return output;
    });
}

export async function generateMealDetails(mealName: string): Promise<GeneratedMealData | null> {
    try {
        if (!(await getSessionUser())) return null;
        if (typeof mealName !== 'string' || !mealName.trim() || mealName.length > MAX_MEAL_NAME_LENGTH) return null;
        return await writeMealDetails(mealName);
    } catch (error) {
        console.error('Error generating meal details:', error);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Meal swaps
// ---------------------------------------------------------------------------

// Numbers first, then short text, then the arrays (see the note on mealSchema).
const swapSuggestionsSchema = z.object({
    suggestions: z.array(z.object({
        name: z.string(),
        kcal: z.number(),
        protein_g: z.number(),
        carbs_g: z.number(),
        fat_g: z.number(),
        fiber_g: z.number(),
        prep_minutes: z.number(),
        cuisine: z.string(),
        description: z.string(),
        contains: z.array(z.enum(CONTAINS_TAGS)),
        main_ingredients: z.array(z.string()),
    })),
});

export interface SwapSuggestionsRequest {
    mealId: string;
    mealType: SwapSlot;
    tab: SwapTab;
    /** The name shown in the dialog; used only when the date has no dish stored. */
    currentMealName: string;
    /** Names already shown in the dialog's other tabs. */
    exclude?: string[];
}

export interface SwapSuggestionsResult {
    diet: BaseDiet;
    suggestions: SwapSuggestion[];
}

const positive = (v: unknown, max = 5000): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : null;

/**
 * Replacement ideas for one meal, for one tab of the swap dialog.
 *
 * The household's food rules are read on the server, never taken from the
 * browser. Every AI answer is checked against them (its label and the word
 * list) before it is cached or shown, and dishes already planned for the
 * coming week are left out. Checked answers are cached for 7 days, so
 * reopening the dialog costs no AI call. Null when the AI couldn't answer,
 * so the dialog can offer a retry.
 */
export async function fetchSwapSuggestions(request: SwapSuggestionsRequest): Promise<SwapSuggestionsResult | null> {
    try {
        const access = await authorizeHousehold('fetchSwapSuggestions');
        if (!access) return null;
        const { mealId, mealType, tab } = request ?? ({} as Partial<SwapSuggestionsRequest>);
        if (!isValidMealId(mealId) || !SWAP_SLOTS.includes(mealType as SwapSlot) || !SWAP_TABS.includes(tab as SwapTab)) {
            return null;
        }
        const slot = mealType as SwapSlot;
        const swapTab = tab as SwapTab;

        const ctx = await loadSwapContext(access.householdId, mealId, slot);
        const { rules, current } = ctx;
        const name = current?.item_name.trim() || cleanNames([request.currentMealName], 1, MAX_MEAL_NAME_LENGTH)[0];
        if (!name) return { diet: rules.diet, suggestions: [] };
        const dish: DishBrief = current
            ? {
                name,
                kcal: positive(current.calories),
                protein_g: positive(current.nutrients?.protein_g),
                carbs_g: positive(current.nutrients?.carbs_g),
                fat_g: positive(current.nutrients?.fat_g),
                ingredients: cleanNames(current.ingredients, 8, 40),
                minutes: positive(current.prep_time_minutes, 600),
            }
            : { name };

        // Keyed by everything the prompt depends on; the "like our menu" tab
        // depends on the household's own menu, so it isn't shared.
        const cacheId = swapCacheId([
            SWAP_PROMPT_VERSION, swapTab, slot, rules.diet, dishKey(name),
            Math.round((dish.kcal ?? 0) / 50), Math.round((dish.protein_g ?? 0) / 5),
            swapTab === 'fancy' ? ctx.menu : null,
        ]);
        let checked = await readSwapCache(cacheId);
        if (!checked) {
            const raw = await runWithFallback('swap suggestions', async ({ model, maxRetries }) => {
                const { output } = await generateText({
                    model,
                    maxRetries,
                    output: Output.object({ schema: swapSuggestionsSchema, name: 'swap_suggestions' }),
                    system: swapSystemPrompt({ tab: swapTab, slot, diet: rules.diet, dish, menu: ctx.menu }),
                    prompt: swapUserPrompt(swapTab, slot, dish),
                    temperature: swapTab === 'fancy' || swapTab === 'treat' ? 0.9 : 0.7,
                    providerOptions: generationProviderOptions,
                });
                return output.suggestions;
            });
            const kept = cleanSuggestions(raw, rules, { exclude: [name], limit: SUGGESTIONS_TO_ASK });
            console.info(`[swaps] ${swapTab} ${slot}: ${raw.length} suggested, ${kept.length} fit the ${rules.diet} rules`);
            if (kept.length > 0) {
                await writeSwapCache(cacheId, { v: SWAP_PROMPT_VERSION, tab: swapTab, slot, diet: rules.diet, dish: dishKey(name) }, kept);
            }
            checked = kept;
        }

        // Checked again on the way out: a cached answer meets today's rules too.
        const exclude = [name, ...ctx.week, ...cleanNames(request.exclude)];
        return { diet: rules.diet, suggestions: cleanSuggestions(checked, rules, { exclude, limit: SUGGESTIONS_TO_SHOW }) };
    } catch (error) {
        console.error('Error generating swap suggestions:', error);
        return null;
    }
}

export interface SwapRecipeRequest {
    name: string;
    mealType: SwapSlot;
    /** The numbers the suggestion card showed, so the recipe matches them. */
    kcal?: number | null;
    protein_g?: number | null;
}

export type SwapRecipeResult =
    | { ok: true; meal: GeneratedMealData; changes: string[] }
    | { ok: false; reason: 'rules' | 'failed' };

/**
 * The recipe for a dish picked in the swap dialog, written within the
 * household's food rules and checked afterwards. For a vegan home, dairy and
 * honey are swapped for plant versions (ghee to oil); a recipe that still
 * breaks a rule is refused rather than saved.
 */
export async function generateSwapMealDetails(request: SwapRecipeRequest): Promise<SwapRecipeResult> {
    try {
        const access = await authorizeHousehold('generateSwapMealDetails', undefined, ['user', 'member']);
        if (!access) return { ok: false, reason: 'failed' };
        const name = typeof request?.name === 'string' ? request.name.replace(/\s+/g, ' ').trim() : '';
        if (!name || name.length > MAX_MEAL_NAME_LENGTH || !SWAP_SLOTS.includes(request.mealType)) {
            return { ok: false, reason: 'failed' };
        }

        const rules = await loadFoodRules(access.householdId);
        if (ruleBreaks(rules, { name }).length > 0) return { ok: false, reason: 'rules' };

        const target = { kcal: positive(request.kcal), protein_g: positive(request.protein_g) };
        const meal = await writeMealDetails(name, recipeRulesPrompt(rules.diet, request.mealType, target));
        const check = checkRecipe(rules, { name, ingredients: meal.ingredients, cooking_instructions: meal.cooking_instructions });
        if (check.breaks.length > 0) {
            console.warn(`[swaps] recipe for a ${rules.diet} home still needs ${check.breaks.join(', ')}; not saved`);
            return { ok: false, reason: 'rules' };
        }
        if (check.changes.length > 0) console.info(`[swaps] recipe kept ${rules.diet}: ${check.changes.join(', ')}`);

        const found = animalProductsIn({ name, ingredients: check.ingredients });
        const vegetarian = !found.some(p => p === 'meat' || p === 'fish' || p === 'egg') &&
            (rules.diet === 'vegan' || rules.diet === 'vegetarian' || meal.is_vegetarian);
        return {
            ok: true,
            meal: { ...meal, ingredients: check.ingredients, cooking_instructions: check.cooking_instructions, is_vegetarian: vegetarian },
            changes: check.changes,
        };
    } catch (error) {
        console.error('Error generating swap recipe:', error);
        return { ok: false, reason: 'failed' };
    }
}

const monthlyPlanSchema = z.object({
    days: z.array(z.object({
        day: z.number(),
        breakfast_name: z.string(),
        lunch_name: z.string(),
        dinner_name: z.string(),
        breakfast_cal: z.number(),
        lunch_cal: z.number(),
        dinner_cal: z.number()
    }))
});

export type MonthlyPlanDay = z.infer<typeof monthlyPlanSchema>['days'][0];

export async function generate30DayPlan(category: string): Promise<MonthlyPlanDay[]> {
    try {
        // Signed-in owners (diet change) or a sign-up in progress (onboarding), Google or phone alike.
        if (!(await getSessionUser()) && !(await readPendingSignup())) return [];
        if (typeof category !== 'string' || !category.trim() || category.length > 40) return [];
        return await runWithFallback('30-day plan', async ({ model, maxRetries }) => {
            const { output } = await generateText({
                model,
                maxRetries,
                output: Output.object({ schema: monthlyPlanSchema, name: 'monthly_meal_plan' }),
                system: `You are an expert nutritionist. Create a 30-day meal plan specifically for a ${category} diet.
Keep meal names descriptive but concise (max 5 words).
Provide estimated reasonable calories for each meal.
The days array must contain exactly 30 items, with "day" numbered 1 to 30.`,
                prompt: `Generate a 30-day ${category} meal plan.`,
                temperature: 0.5,
                providerOptions: generationProviderOptions,
            });
            return output.days;
        });
    } catch (error) {
        console.error('Error generating 30-day plan:', error);
        return [];
    }
}
