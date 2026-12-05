/**
 * Food rules for meal swaps: which dishes a household may be offered.
 *
 * Pure functions with no imports, so `node --test` can load this file directly
 * (tests/swapRules.test.mjs) and the server and the swap dialog can share it.
 *
 * The AI labels what each dish contains, but it mislabels, so every check also
 * runs a word list over the dish's name and ingredients. A hit counts even when
 * the label missed it, and nothing the AI says can bring a dish back.
 */

export type BaseDiet = 'vegan' | 'vegetarian' | 'eggetarian' | 'non-veg';
export type AnimalProduct = 'meat' | 'fish' | 'egg' | 'dairy' | 'honey';
/** The badge on a suggestion. */
export type DishDiet = 'vegan' | 'veg' | 'egg' | 'non-veg';

export const BASE_DIETS: readonly BaseDiet[] = ['vegan', 'vegetarian', 'eggetarian', 'non-veg'];
export const ANIMAL_PRODUCTS: readonly AnimalProduct[] = ['meat', 'fish', 'egg', 'dairy', 'honey'];

/** What the AI may say a dish contains. Only the animal products are rules for now. */
export const CONTAINS_TAGS = [
    'meat', 'fish', 'egg', 'dairy', 'honey', 'onion', 'garlic', 'root_veg', 'nuts', 'gluten', 'soy',
] as const;
export type ContainsTag = (typeof CONTAINS_TAGS)[number];

export interface FoodRules {
    diet: BaseDiet;
}

const RULED_OUT: Record<BaseDiet, readonly AnimalProduct[]> = {
    vegan: ['meat', 'fish', 'egg', 'dairy', 'honey'],
    vegetarian: ['meat', 'fish', 'egg'],
    eggetarian: ['meat', 'fish'],
    'non-veg': [],
};

/** The animal products a household's rules rule out. An unknown diet is treated as vegetarian. */
export function ruledOut(rules: FoodRules): readonly AnimalProduct[] {
    return RULED_OUT[rules?.diet] ?? RULED_OUT.vegetarian;
}

export function isBaseDiet(value: unknown): value is BaseDiet {
    return BASE_DIETS.includes(value as BaseDiet);
}

function isAnimalProduct(value: unknown): value is AnimalProduct {
    return ANIMAL_PRODUCTS.includes(value as AnimalProduct);
}

// ---------------------------------------------------------------------------
// Word list
// ---------------------------------------------------------------------------

/**
 * Words that mean a dish holds an animal product, in English and in the
 * Indian names families use. Ambiguous words (bhurji, biryani, kebab, tikka,
 * kofta) are left out: "Paneer bhurji" is caught by "paneer", "Egg bhurji" by
 * "egg", and the AI's label covers the rest.
 */
const WORDS: Record<AnimalProduct, readonly string[]> = {
    meat: [
        'chicken', 'murgh', 'murg', 'mutton', 'lamb', 'goat', 'gosht', 'keema', 'kheema', 'qeema', 'beef', 'pork',
        'bacon', 'ham', 'sausage', 'sausages', 'salami', 'pepperoni', 'turkey', 'duck', 'meat', 'meats', 'meatball',
        'meatballs', 'mangsho', 'maas', 'haleem', 'nihari', 'rogan josh', 'kaleji', 'paya', 'boti', 'lard',
        'gelatin', 'gelatine', 'bone broth',
    ],
    fish: [
        'fish', 'machli', 'machhli', 'macchi', 'macher', 'maach', 'meen', 'prawn', 'prawns', 'shrimp', 'shrimps',
        'jhinga', 'chingri', 'crab', 'crabs', 'lobster', 'pomfret', 'rohu', 'hilsa', 'ilish', 'surmai', 'bangda',
        'mackerel', 'salmon', 'tuna', 'sardine', 'sardines', 'squid', 'katla', 'bhetki', 'basa', 'tilapia',
        'seafood', 'anchovy', 'anchovies', 'oyster', 'oysters', 'clam', 'clams', 'mussel', 'mussels', 'bombil',
        'nethili',
    ],
    egg: [
        'egg', 'eggs', 'anda', 'ande', 'omelette', 'omelet', 'omlet', 'mayonnaise', 'mayo', 'frittata',
        'shakshuka', 'mutta', 'muttai', 'dimer',
    ],
    dairy: [
        'milk', 'doodh', 'dudh', 'paneer', 'chhena', 'chhana', 'cheese', 'cheesy', 'butter', 'buttermilk', 'ghee',
        'curd', 'curds', 'dahi', 'doi', 'yogurt', 'yoghurt', 'raita', 'lassi', 'chaas', 'chhaas', 'cream', 'malai',
        'khoa', 'khoya', 'mawa', 'kheer', 'payasam', 'payesh', 'rabri', 'rabdi', 'rasmalai', 'rasgulla', 'rasagola',
        'sandesh', 'shrikhand', 'basundi', 'kulfi', 'custard', 'whey', 'makhani', 'kadhi', 'thayir', 'perugu',
        'mosaru', 'gulab jamun', 'kalakand', 'peda', 'mor kuzhambu',
    ],
    honey: ['honey', 'shahad', 'shehad'],
};

const MATCHERS = Object.fromEntries(
    ANIMAL_PRODUCTS.map(p => [p, new RegExp(`\\b(?:${WORDS[p].join('|')})\\b`)]),
) as Record<AnimalProduct, RegExp>;

const PLANT = 'soy|soya|tofu|vegan|plant|plant based|mock|dairy free|non dairy';
const NUT = 'coconut|peanut|almond|oat|oats|cashew|cocoa';

/**
 * Phrases that look like an animal product but aren't: plant milks and
 * butters, "eggless", "veg mayonnaise" (eggless in India), plants with animal
 * names (curry leaves sold as kadhi patta, custard apple, butter fruit,
 * lamb's quarters, turkey berry, eggplant), and anything after "no" or
 * "without". Removed before the word list runs.
 */
const SAFE_PHRASES: readonly RegExp[] = [
    new RegExp(
        `\\b(?:${PLANT}) (?:milk|butter|cream|curd|curds|yogurt|yoghurt|cheese|paneer|dahi|malai|ghee|keema|kheema|` +
            'meat|meats|chicken|mayo|mayonnaise|lassi|raita|kheer)\\b',
        'g',
    ),
    new RegExp(`\\b(?:${NUT}) (?:milk|butter|cream|curd|curds|yogurt|yoghurt|malai|cheese)\\b`, 'g'),
    /\b(?:veg|vegetable|eggless) (?:keema|kheema|mayo|mayonnaise)\b/g,
    /\beggs? (?:free|less|plant|plants)\b/g,
    /\b(?:kadhi|kadi|kari|curry) patta\b/g,
    /\bcustard apples?\b/g,
    /\bbutter (?:fruit|fruits|beans?|lettuce)\b/g,
    /\blamb ?s quarters\b/g,
    /\bturkey berr(?:y|ies)\b/g,
    /\b(?:no|without) [\p{L}\p{N}]+/gu,
];

/** Lower case, accents and punctuation removed, spaces collapsed. */
function plain(text: string): string {
    return text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
        .trim();
}

/** The animal products the word list finds in these texts (names, ingredients). */
export function findAnimalProducts(texts: readonly unknown[]): AnimalProduct[] {
    // One text per line, so a phrase can't run from one ingredient into the next.
    let text = texts.filter((t): t is string => typeof t === 'string').map(plain).join('\n');
    for (const re of SAFE_PHRASES) text = text.replace(re, ' ');
    return ANIMAL_PRODUCTS.filter(p => MATCHERS[p].test(text));
}

export interface DishFacts {
    name: string;
    ingredients?: readonly unknown[];
    /** The AI's label, when there is one. */
    contains?: readonly unknown[];
}

/** Animal products in a dish: what it is labelled with plus what the word list finds. */
export function animalProductsIn(dish: DishFacts): AnimalProduct[] {
    const found = new Set<AnimalProduct>((Array.isArray(dish.contains) ? dish.contains : []).filter(isAnimalProduct));
    for (const p of findAnimalProducts([dish.name, ...(Array.isArray(dish.ingredients) ? dish.ingredients : [])])) {
        found.add(p);
    }
    return ANIMAL_PRODUCTS.filter(p => found.has(p));
}

/** The animal products in this dish that the household's rules rule out; empty when it fits. */
export function ruleBreaks(rules: FoodRules, dish: DishFacts): AnimalProduct[] {
    const out = ruledOut(rules);
    return animalProductsIn(dish).filter(p => out.includes(p));
}

export function fitsRules(rules: FoodRules, dish: DishFacts): boolean {
    return ruleBreaks(rules, dish).length === 0;
}

export function dishDiet(found: readonly AnimalProduct[]): DishDiet {
    if (found.includes('meat') || found.includes('fish')) return 'non-veg';
    if (found.includes('egg')) return 'egg';
    if (found.includes('dairy') || found.includes('honey')) return 'veg';
    return 'vegan';
}

/**
 * The household's diet until owners can set it: Vegan for the Vegan plan;
 * otherwise read from what the household eats. Meat or fish anywhere means
 * non-veg, eggs without meat or fish mean eggetarian, and everything else
 * (an empty menu included) is vegetarian, the safe side.
 */
export function deriveBaseDiet(dietCategory: unknown, dishes: readonly DishFacts[]): BaseDiet {
    if (typeof dietCategory === 'string' && dietCategory.trim().toLowerCase() === 'vegan') return 'vegan';
    let egg = false;
    for (const dish of dishes) {
        const found = animalProductsIn({ name: dish.name, ingredients: dish.ingredients });
        if (found.includes('meat') || found.includes('fish')) return 'non-veg';
        if (found.includes('egg')) egg = true;
    }
    return egg ? 'eggetarian' : 'vegetarian';
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** How two dish names are compared: "Veg Upma" and " veg  upma." are the same dish. */
export function dishKey(name: unknown): string {
    return typeof name === 'string' ? plain(name).replace(/\s+/g, ' ') : '';
}

function text(value: unknown, max: number): string {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';
}

/** Up to `max` distinct names, trimmed and capped, from whatever the client sent. */
export function cleanNames(value: unknown, max = 60, maxLength = 80): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of value) {
        const name = text(v, maxLength);
        const key = dishKey(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(name);
        if (out.length >= max) break;
    }
    return out;
}

// ---------------------------------------------------------------------------
// AI suggestions
// ---------------------------------------------------------------------------

export interface SwapSuggestion {
    item_name: string;
    /** One sentence on why it's a good swap. */
    description: string;
    cuisine: string;
    main_ingredients: string[];
    contains: ContainsTag[];
    diet: DishDiet;
    /** Per adult serving; null when the AI gave no usable number. */
    kcal: number | null;
    protein_g: number | null;
    carbs_g: number | null;
    fat_g: number | null;
    fiber_g: number | null;
    prep_minutes: number | null;
}

function amount(value: unknown, max: number): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return null;
    return Math.round(value);
}

function tags(value: unknown): ContainsTag[] {
    if (!Array.isArray(value)) return [];
    return CONTAINS_TAGS.filter(tag => value.includes(tag));
}

export interface CleanOptions {
    /** Names never to offer: the dish being replaced, this week's dishes, other tabs. */
    exclude?: readonly unknown[];
    limit?: number;
}

/**
 * The suggestions a household may see, from an AI answer or the cache:
 * fields cleaned, rule breakers dropped (label or word list), duplicates
 * and excluded names removed, at most `limit` kept.
 */
export function cleanSuggestions(raw: unknown, rules: FoodRules, options: CleanOptions = {}): SwapSuggestion[] {
    if (!Array.isArray(raw)) return [];
    const limit = options.limit ?? 5;
    const seen = new Set<string>();
    for (const name of options.exclude ?? []) {
        const key = dishKey(name);
        if (key) seen.add(key);
    }
    const out: SwapSuggestion[] = [];
    for (const r of raw as Record<string, unknown>[]) {
        if (out.length >= limit) break;
        if (!r || typeof r !== 'object') continue;
        const item_name = text(r.name ?? r.item_name, 60);
        const key = dishKey(item_name);
        if (!key || seen.has(key)) continue;
        const main_ingredients = cleanNames(r.main_ingredients, 8, 40);
        const contains = tags(r.contains);
        const found = animalProductsIn({ name: item_name, ingredients: main_ingredients, contains });
        if (found.some(p => ruledOut(rules).includes(p))) continue;
        seen.add(key);
        const kcal = amount(r.kcal, 3000);
        out.push({
            item_name,
            description: text(r.description, 200),
            cuisine: text(r.cuisine, 40),
            main_ingredients,
            contains,
            diet: dishDiet(found),
            kcal: kcal === 0 ? null : kcal,
            protein_g: amount(r.protein_g, 400),
            carbs_g: amount(r.carbs_g, 600),
            fat_g: amount(r.fat_g, 400),
            fiber_g: amount(r.fiber_g, 200),
            prep_minutes: amount(r.prep_minutes ?? r.prep_time_minutes, 600) || null,
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

const NOT_AFTER_PLANT =
    '(?<!\\b(?:coconut|peanut|almond|oat|oats|cashew|cocoa|soy|soya|vegan|plant[- ]based|dairy[- ]free|non[- ]dairy|ice)[\\s-])';

/**
 * Dairy and honey swaps that keep a recipe vegan. Meat, fish and egg have no
 * one-word swap in a written recipe, so a recipe that needs them is refused.
 */
const VEGAN_SWAPS: readonly { from: string; to: string; re: RegExp }[] = [
    { from: 'ghee', to: 'oil', re: /\bghee\b/gi },
    { from: 'butter', to: 'oil', re: /\bbutter\b/gi },
    { from: 'curd', to: 'coconut yogurt', re: /\b(?:curds?|dahi|yogh?urt)\b/gi },
    { from: 'milk', to: 'soy milk', re: /\bmilk\b/gi },
    { from: 'cream', to: 'cashew cream', re: /\bcream\b/gi },
    { from: 'paneer', to: 'tofu', re: /\bpaneer\b/gi },
    { from: 'honey', to: 'jaggery', re: /\bhoney\b/gi },
].map(s => ({ ...s, re: new RegExp(NOT_AFTER_PLANT + s.re.source, 'gi') }));

function swapLine(line: string, changes: Set<string>): string {
    let out = line;
    for (const s of VEGAN_SWAPS) {
        out = out.replace(s.re, match => {
            changes.add(`${s.from} → ${s.to}`);
            return match[0] === match[0].toUpperCase() ? s.to[0].toUpperCase() + s.to.slice(1) : s.to;
        });
    }
    // "ghee or oil" became "oil or oil".
    return out.replace(/\b(oil)(?:\s*(?:or|\/|,)\s*oil\b)+/gi, '$1');
}

export interface RecipeCheck {
    ingredients: string[];
    cooking_instructions: string[];
    /** Swaps made, such as "ghee → oil". */
    changes: string[];
    /** What still breaks the rules after the swaps; the recipe is refused when not empty. */
    breaks: AnimalProduct[];
}

/**
 * Check a written recipe against the household's rules. For a vegan home,
 * dairy and honey are swapped for plant versions first (ghee to oil, paneer to
 * tofu); anything still breaking a rule is reported so the recipe is refused.
 */
export function checkRecipe(
    rules: FoodRules,
    recipe: { name: string; ingredients: readonly string[]; cooking_instructions: readonly string[] },
): RecipeCheck {
    const changes = new Set<string>();
    const fix = (lines: readonly string[]) =>
        lines.filter(l => typeof l === 'string').map(l => (rules.diet === 'vegan' ? swapLine(l, changes) : l));
    const ingredients = fix(recipe.ingredients ?? []);
    const cooking_instructions = fix(recipe.cooking_instructions ?? []);
    const breaks = ruleBreaks(rules, { name: recipe.name, ingredients: [...ingredients, ...cooking_instructions] });
    return { ingredients, cooking_instructions, changes: [...changes], breaks };
}
