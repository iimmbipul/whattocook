/**
 * Prompts for swap suggestions and swap recipes. Pure (type-only imports),
 * so `node --test` can check what each tab asks for (tests/swapRules.test.mjs).
 *
 * Every prompt carries the household's food rules, the meal slot and the
 * dish being replaced with its numbers. The server still checks every answer
 * (rules.ts): the prompt makes good answers likely, the check makes bad ones
 * impossible.
 */
import type { BaseDiet } from './rules';

export type SwapTab = 'fancy' | 'protein' | 'balanced' | 'treat';
export const SWAP_TABS: readonly SwapTab[] = ['fancy', 'protein', 'balanced', 'treat'];

export type SwapSlot = 'breakfast' | 'lunch' | 'dinner';
export const SWAP_SLOTS: readonly SwapSlot[] = ['breakfast', 'lunch', 'dinner'];

/** Bump when a prompt changes, so cached answers from the old prompt aren't reused. */
export const SWAP_PROMPT_VERSION = 1;

/** Asked for more than are shown, so dropped and already-planned dishes leave enough. */
export const SUGGESTIONS_TO_ASK = 8;
export const SUGGESTIONS_TO_SHOW = 5;

export interface DishBrief {
    name: string;
    kcal?: number | null;
    protein_g?: number | null;
    carbs_g?: number | null;
    fat_g?: number | null;
    ingredients?: readonly string[];
    minutes?: number | null;
}

export const DIET_RULE: Record<BaseDiet, string> = {
    vegan: 'Vegan: no meat, fish or egg, no dairy of any kind (milk, paneer, ghee, butter, curd, cream, cheese, khoya) and no honey.',
    vegetarian: 'Vegetarian: no meat, fish or egg in any form (that includes mayonnaise). Dairy is fine.',
    eggetarian: 'Eggetarian: no meat or fish. Eggs and dairy are fine.',
    'non-veg': 'Non-vegetarian: meat, fish, eggs and dairy are all fine.',
};

const PROTEIN_SOURCES: Record<BaseDiet, string> = {
    vegan: 'soy chunks, tofu, chana, rajma, moong, masoor, peanuts, sattu',
    vegetarian: 'paneer, curd, dals, chana, rajma, soy chunks, tofu',
    eggetarian: 'eggs, paneer, curd, dals, chana, rajma, soy chunks',
    'non-veg': 'chicken, fish, eggs, paneer, dals, chana',
};

const known = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

function dishLines(dish: DishBrief): string[] {
    const numbers = [
        known(dish.kcal) && `${Math.round(dish.kcal)} kcal`,
        known(dish.protein_g) && `${Math.round(dish.protein_g)} g protein`,
        known(dish.carbs_g) && `${Math.round(dish.carbs_g)} g carbs`,
        known(dish.fat_g) && `${Math.round(dish.fat_g)} g fat`,
    ].filter(Boolean);
    const lines = [`Replacing: "${dish.name}"${numbers.length ? `, about ${numbers.join(', ')} per serving` : ''}.`];
    if (dish.ingredients?.length) lines.push(`Its main ingredients: ${dish.ingredients.slice(0, 8).join(', ')}.`);
    if (known(dish.minutes)) lines.push(`Ready in about ${Math.round(dish.minutes)} minutes.`);
    return lines;
}

function calorieWindow(dish: DishBrief): string {
    return known(dish.kcal) ? ` Keep calories within 15% of ${Math.round(dish.kcal)} kcal.` : '';
}

/** "at least 22 g": 5 g or 20% more than today, whichever is more. */
export function proteinTarget(protein: number | null | undefined): number {
    return known(protein) ? Math.max(Math.round(protein) + 5, Math.round(protein * 1.2)) : 15;
}

function goal(tab: SwapTab, diet: BaseDiet, dish: DishBrief): string {
    switch (tab) {
        case 'protein':
            return (
                `Goal: more protein. Each dish has at least ${proteinTarget(dish.protein_g)} g protein per serving, ` +
                `from ${PROTEIN_SOURCES[diet]}.${calorieWindow(dish)}`
            );
        case 'balanced':
            return (
                'Goal: a balanced plate: whole grains or millets, a protein ' +
                `(${PROTEIN_SOURCES[diet]}), vegetables and a little healthy fat.` +
                `${calorieWindow(dish)} Protein the same or higher.`
            );
        case 'treat':
            return diet === 'vegan'
                ? 'Goal: a treat-day dish: festive and indulgent, rich without dairy (coconut, nuts, oil and jaggery work well). Still home-cookable.'
                : 'Goal: a treat-day dish: festive and indulgent; fried, rich or sweet is fine. Still home-cookable.';
        case 'fancy':
            return (
                'Goal: something special in the style of their usual dishes: restaurant-style, festive, or an upgrade ' +
                'of a dish they already eat, cookable at home with ingredients they already use. ' +
                'Do not repeat any dish from their menu.'
            );
    }
}

export interface SwapPromptInput {
    tab: SwapTab;
    slot: SwapSlot;
    diet: BaseDiet;
    dish: DishBrief;
    /** Their 30-day menu per slot; only the "like our menu" tab uses it. */
    menu?: Partial<Record<SwapSlot, readonly string[]>>;
}

export function swapSystemPrompt({ tab, slot, diet, dish, menu }: SwapPromptInput): string {
    const lines = [
        `You suggest replacement dishes for an Indian household's ${slot}.`,
        ...dishLines(dish),
        '',
        'Food rules. Never break these:',
        `- ${DIET_RULE[diet]}`,
        '',
    ];
    if (tab === 'fancy' && menu) {
        lines.push('Their usual dishes, for style only:');
        for (const s of SWAP_SLOTS) {
            const names = menu[s] ?? [];
            lines.push(`${s[0].toUpperCase()}${s.slice(1)}: ${names.length ? names.join('; ') : '(none listed)'}`);
        }
        lines.push('');
    }
    lines.push(
        goal(tab, diet, dish),
        '',
        `Suggest ${SUGGESTIONS_TO_ASK} different home-style dishes that Indian families actually cook. No fusion, no made-up names.`,
        `Each must work as ${slot}. Prefer the regional cuisine of "${dish.name}" unless the goal says otherwise.`,
        'Give realistic numbers for one adult serving.',
        '"contains" lists every animal product in the dish (meat, fish, egg, dairy, honey), plus onion, garlic, root_veg, nuts, gluten and soy when present.',
        '"main_ingredients" lists up to 6 main ingredients. "cuisine" is the regional cuisine, such as "Punjabi" or "South Indian".',
        '"description" is one short sentence on why it is a good swap. Never mention an ingredient the food rules forbid.',
    );
    return lines.join('\n');
}

export function swapUserPrompt(tab: SwapTab, slot: SwapSlot, dish: DishBrief): string {
    return tab === 'fancy'
        ? `Today's ${slot} is "${dish.name}". Suggest ${SUGGESTIONS_TO_ASK} special dishes like the ones we eat.`
        : `Suggest ${SUGGESTIONS_TO_ASK} dishes to replace "${dish.name}" for ${slot}.`;
}

/** Added to the recipe prompt when a swap is saved. */
export function recipeRulesPrompt(diet: BaseDiet, slot: SwapSlot, target?: { kcal?: number | null; protein_g?: number | null }): string {
    const kcal = target?.kcal;
    const protein = target?.protein_g;
    const aim = [known(kcal) && `${Math.round(kcal)} kcal`, known(protein) && `${Math.round(protein)} g protein`]
        .filter(Boolean)
        .join(' and ');
    return [
        `This is a ${slot} dish for one adult serving.`,
        `Food rules. Never break these, in the ingredients or the steps: ${DIET_RULE[diet]}`,
        aim ? `Aim for about ${aim} per serving.` : '',
    ]
        .filter(Boolean)
        .join('\n');
}
