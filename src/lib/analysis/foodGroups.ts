/**
 * Food groups and the plate score (food analysis P2), worked out by code
 * from the meals counted as eaten. Word lists run over the dish name and its
 * ingredients, the way the swap diet check does, in English and the Indian
 * names families use.
 *
 * Each eaten meal earns up to 100: vegetables 30, a protein source 30, a
 * whole grain or millet 20, nothing deep-fried 10, nothing sweet 10. Potato
 * on its own isn't a vegetable. Fruit, dairy, nuts and seeds and salty sides
 * are noted, not scored: people often eat them between meals, which the app
 * may not see. A dish that matches nothing and lists no ingredients is
 * unknown and left out of the score.
 *
 * Also the allergen word list the AI suggestions are checked against.
 *
 * Pure functions with no imports, so `node --test` can load this file
 * directly (tests/analysisInsights.test.mjs).
 */

export const SCORED_GROUPS = ['vegetable', 'protein', 'whole_grain', 'fried', 'sweet'] as const;
export const NOTED_GROUPS = ['fruit', 'dairy', 'nuts_seeds', 'salty'] as const;
export type ScoredGroup = (typeof SCORED_GROUPS)[number];
export type NotedGroup = (typeof NOTED_GROUPS)[number];
export type FoodGroup = ScoredGroup | NotedGroup;

/** The parts of the score and their points. The AI can describe them but never change them. */
export const SCORE_PARTS = { vegetables: 30, protein: 30, whole_grain: 20, not_fried: 10, not_sweet: 10 } as const;
export type ScorePart = keyof typeof SCORE_PARTS;
export const SCORE_PART_KEYS = Object.keys(SCORE_PARTS) as ScorePart[];

const WORDS: Record<FoodGroup, readonly string[]> = {
    vegetable: [
        'vegetable', 'vegetables', 'veg', 'veggie', 'veggies', 'mixed veg', 'sabzi', 'sabji', 'subzi', 'palak',
        'spinach', 'methi', 'fenugreek leaves', 'saag', 'sarson', 'mustard greens', 'greens', 'bhindi', 'okra',
        'gobi', 'gobhi', 'cauliflower', 'cabbage', 'patta gobhi', 'baingan', 'brinjal', 'eggplant', 'aubergine',
        'lauki', 'ghiya', 'bottle gourd', 'tinda', 'karela', 'bitter gourd', 'tori', 'turai', 'tuvar', 'ridge gourd',
        'pumpkin', 'kaddu', 'carrot', 'carrots', 'gajar', 'french beans', 'green beans', 'peas', 'matar',
        'mutter', 'capsicum', 'shimla mirch', 'bell pepper', 'cucumber', 'kheera', 'salad', 'beetroot', 'beet',
        'radish', 'mooli', 'drumstick', 'drumsticks', 'moringa', 'mushroom', 'mushrooms', 'broccoli', 'zucchini',
        'lettuce', 'kale', 'amaranth', 'chaulai', 'bathua', 'sambar', 'sambhar', 'avial', 'aviyal', 'kootu',
        'poriyal', 'thoran', 'undhiyu', 'jalfrezi', 'tendli', 'parwal', 'kundru', 'arbi', 'jackfruit', 'kathal',
        'raw banana', 'plantain', 'yam', 'suran', 'gavar', 'cluster beans', 'snake gourd', 'ash gourd', 'celery',
        'leek', 'spring onion', 'pak choi', 'bok choy', 'asparagus', 'corn on the cob', 'baby corn',
    ],
    protein: [
        'dal', 'daal', 'dhal', 'lentil', 'lentils', 'rajma', 'kidney beans', 'chana', 'chole', 'chhole', 'chickpea',
        'chickpeas', 'kabuli', 'moong', 'mung', 'masoor', 'urad', 'toor', 'tuvar dal', 'arhar', 'lobia', 'cowpea',
        'cowpeas', 'kulthi', 'horse gram', 'matki', 'moth', 'sprouts', 'sprouted', 'sambar', 'sambhar', 'besan',
        'gram flour', 'sattu', 'chilla', 'cheela', 'pesarattu', 'dhokla', 'kadhi', 'kadi', 'paneer', 'tofu', 'soy',
        'soya', 'soybean', 'soybeans', 'edamame', 'tempeh', 'curd', 'curds', 'dahi', 'yogurt', 'yoghurt', 'raita',
        'greek yogurt', 'egg', 'eggs', 'anda', 'omelette', 'omelet', 'bhurji', 'chicken', 'murgh', 'mutton', 'lamb',
        'goat', 'keema', 'kheema', 'meat', 'fish', 'machli', 'macher', 'prawn', 'prawns', 'shrimp', 'crab', 'beef',
        'pork', 'turkey', 'peanut butter', 'khichdi', 'khichri', 'dal makhani', 'misal', 'usal', 'sundal',
    ],
    whole_grain: [
        'atta', 'whole wheat', 'wheat flour', 'roti', 'rotis', 'chapati', 'chapatti', 'chapathi', 'phulka',
        'paratha', 'parantha', 'parotta', 'thepla', 'bhakri', 'missi roti', 'tandoori roti', 'brown rice',
        'red rice', 'oats', 'oat', 'oatmeal', 'daliya', 'dalia', 'broken wheat', 'lapsi', 'ragi', 'nachni',
        'finger millet', 'bajra', 'pearl millet', 'jowar', 'sorghum', 'millet', 'millets', 'foxtail millet',
        'kodo', 'little millet', 'barnyard', 'samak', 'quinoa', 'barley', 'jau', 'makki', 'makka roti',
        'multigrain', 'whole grain', 'wholegrain', 'puri', 'poori',
    ],
    fried: [
        'pakora', 'pakoras', 'pakoda', 'pakode', 'bhajia', 'bhajiya', 'bajji', 'puri', 'poori', 'luchi', 'bhature',
        'bhatura', 'samosa', 'samosas', 'vada', 'vadas', 'wada', 'medu vada', 'bonda', 'kachori', 'kachauri',
        'fried', 'deep fried', 'fritter', 'fritters', 'chips', 'fries', 'mathri', 'namak para', 'chakli', 'murukku',
        'jalebi', 'gulab jamun', 'malpua', 'balushahi', 'imarti', 'shakarpara',
    ],
    sweet: [
        'halwa', 'halva', 'kheer', 'payasam', 'payesh', 'phirni', 'firni', 'gulab jamun', 'jalebi', 'imarti',
        'ladoo', 'laddu', 'laddoo', 'barfi', 'burfi', 'rasgulla', 'rasagola', 'rasmalai', 'sandesh', 'peda',
        'kalakand', 'shrikhand', 'basundi', 'rabri', 'rabdi', 'kulfi', 'ice cream', 'cake', 'pastry', 'brownie',
        'cookie', 'cookies', 'biscuit', 'biscuits', 'chocolate', 'custard', 'pudding', 'mithai', 'dessert',
        'sweets', 'sheera', 'kesari', 'mysore pak', 'malpua', 'balushahi', 'chikki', 'gajak', 'sevaiyan',
        'seviyan', 'sugar', 'jaggery', 'gud', 'gur', 'shakkar', 'honey', 'syrup', 'candy', 'jam',
    ],
    fruit: [
        'fruit', 'fruits', 'banana', 'bananas', 'kela', 'apple', 'apples', 'seb', 'papaya', 'orange', 'oranges',
        'santra', 'mango', 'aam', 'guava', 'amrood', 'grapes', 'angoor', 'pomegranate', 'anar', 'watermelon',
        'melon', 'muskmelon', 'pineapple', 'chikoo', 'chiku', 'sapota', 'berries', 'strawberry', 'strawberries',
        'pear', 'kiwi', 'litchi', 'lychee', 'jamun', 'amla', 'dates', 'khajur', 'figs', 'anjeer', 'raisins',
        'kishmish', 'sweet lime', 'mosambi',
    ],
    dairy: [
        'milk', 'doodh', 'curd', 'curds', 'dahi', 'yogurt', 'yoghurt', 'raita', 'paneer', 'cheese', 'buttermilk',
        'chaas', 'chhaas', 'lassi', 'shrikhand', 'kheer', 'soy milk', 'soya milk', 'almond milk', 'oat milk',
        'kadhi', 'mattha',
    ],
    nuts_seeds: [
        'peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'almond', 'almonds', 'badam', 'cashew',
        'cashews', 'kaju', 'walnut', 'walnuts', 'akhrot', 'pista', 'pistachio', 'pistachios', 'flaxseed',
        'flaxseeds', 'flax', 'alsi', 'chia', 'sesame', 'til', 'sunflower seeds', 'pumpkin seeds', 'makhana',
        'fox nut', 'nuts', 'seeds', 'chikki', 'trail mix',
    ],
    salty: [
        'pickle', 'achar', 'achaar', 'papad', 'papadum', 'namkeen', 'bhujia', 'mixture', 'chips', 'sev',
    ],
};

/**
 * Words that make a dish known without earning a part, such as white rice,
 * idli and potato. They keep "Poha" or "Aloo sabzi" from being unknown.
 */
const BASE_WORDS: readonly string[] = [
    'rice', 'chawal', 'bhaat', 'bhat', 'jeera rice', 'pulao', 'pulav', 'pilaf', 'biryani', 'poha', 'upma', 'idli',
    'idly', 'dosa', 'dosai', 'uttapam', 'appam', 'naan', 'kulcha', 'bread', 'toast', 'sandwich', 'pav', 'bun',
    'pasta', 'noodles', 'maggi', 'aloo', 'alu', 'potato', 'potatoes', 'suji', 'sooji', 'rava', 'semolina', 'maida',
    'sevai', 'vermicelli', 'sabudana', 'corn', 'curry', 'thali', 'puttu', 'pongal', 'bisi bele bath', 'tamarind',
    'lemon rice', 'curd rice', 'paratha', 'momos', 'pizza', 'burger', 'wrap', 'frankie', 'roll', 'cornflakes',
    'muesli', 'granola', 'tea', 'chai', 'coffee', 'soup', 'chaat', 'bhel', 'pani puri', 'dhokla', 'khakhra',
];

/** Phrases that look like a group but aren't. Removed before the lists run. */
const NOT_THESE: readonly RegExp[] = [
    /\b(?:fried rice|stir fried|stir fry|pan fried|shallow fried)\b/g,
    /\bsweet (?:potato|potatoes|corn|lime)\b/g,
    /\bsugar free\b/g,
    /\b(?:no|without|less) [\p{L}\p{N}]+/gu,
    /\bsalt to taste\b/g,
    /\bcoconut milk\b/g,
    /\bnon veg\b/g,
];

/** Aromatics and garnish: in nearly every dish, so they never make it a vegetable dish. */
const AROMATICS: readonly string[] = [
    'onion', 'onions', 'tomato', 'tomatoes', 'garlic', 'ginger', 'chilli', 'chillies', 'chili', 'green chilli',
    'coriander', 'coriander leaves', 'dhania', 'curry leaves', 'mint', 'pudina', 'lemon',
];

/** Lower case, accents and punctuation removed, spaces collapsed. */
function plain(text: string): string {
    return text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matcher = (words: readonly string[]) =>
    new RegExp(`(?:^|\\s)(?:${[...words].sort((a, b) => b.length - a.length).map(escape).join('|')})(?=\\s|$)`, 'm');

const MATCHERS = Object.fromEntries(
    (Object.keys(WORDS) as FoodGroup[]).map(group => [group, matcher(WORDS[group])]),
) as Record<FoodGroup, RegExp>;
const BASE_MATCHER = matcher(BASE_WORDS);
const AROMATIC_MATCHER = matcher(AROMATICS);
const POTATO = /\b(?:aloo|alu|potato|potatoes)\b/;
const POTATO_WORDS = /\b(?:aloo|alu|potato|potatoes)\b/g;
const GENERIC_VEG_WORDS = /\b(?:sabzi|sabji|subzi|veg|veggie|veggies|vegetable|vegetables|mixed)\b/g;
const SUGAR_INGREDIENT = matcher(['sugar', 'jaggery', 'gud', 'gur', 'shakkar', 'honey', 'syrup', 'condensed milk']);

function clean(text: string): string {
    let out = plain(text);
    for (const re of NOT_THESE) out = out.replace(re, ' ');
    return out.replace(/\s+/g, ' ').trim();
}

export interface DishGroups {
    groups: FoodGroup[];
    /** False when nothing matched and there were no ingredients: left out of the score. */
    known: boolean;
}

/**
 * The food groups of a dish from its name and ingredients. Deep-fried is
 * read from the name only (oil for tempering is in most ingredient lists);
 * sugar or jaggery among the ingredients makes a dish sweet.
 */
export function foodGroups(name: string, ingredients: readonly unknown[] = []): DishGroups {
    const title = clean(name);
    const items = ingredients.filter((i): i is string => typeof i === 'string').map(clean).filter(Boolean);
    const all = [title, ...items].join('\n');
    const found = new Set<FoodGroup>();
    for (const group of Object.keys(WORDS) as FoodGroup[]) {
        if (group === 'fried') {
            if (MATCHERS.fried.test(title)) found.add('fried');
            continue;
        }
        if (MATCHERS[group].test(all)) found.add(group);
    }
    if (items.some(i => SUGAR_INGREDIENT.test(i))) found.add('sweet');
    // Potato on its own isn't a vegetable: "Aloo sabzi" stays without one, "Aloo gobi" keeps it.
    if (found.has('vegetable') && POTATO.test(all)) {
        const rest = all.replace(POTATO_WORDS, ' ').replace(GENERIC_VEG_WORDS, ' ');
        if (!MATCHERS.vegetable.test(rest)) found.delete('vegetable');
    }
    const known = found.size > 0 || BASE_MATCHER.test(all) || AROMATIC_MATCHER.test(all) || items.length > 0;
    return { groups: [...SCORED_GROUPS, ...NOTED_GROUPS].filter(g => found.has(g)), known };
}

/** The score of one meal and which parts it earned. */
export function mealScore(groups: readonly FoodGroup[]): { score: number; parts: Record<ScorePart, boolean> } {
    const has = (g: FoodGroup) => groups.includes(g);
    const parts: Record<ScorePart, boolean> = {
        vegetables: has('vegetable'),
        protein: has('protein'),
        whole_grain: has('whole_grain'),
        not_fried: !has('fried'),
        not_sweet: !has('sweet'),
    };
    const score = SCORE_PART_KEYS.reduce((total, part) => total + (parts[part] ? SCORE_PARTS[part] : 0), 0);
    return { score, parts };
}

export interface QualityMeal {
    name: string;
    ingredients?: readonly unknown[];
    /** 1 for a whole meal, 0.5 for "Ate half": both are scored the same. */
    portion?: number;
}

export interface QualityResult {
    /** Eaten meals with a dish. */
    eaten: number;
    /** Of those, meals with known groups: the score's denominator. */
    scored: number;
    unknown: number;
    /** Average score over scored meals (unrounded); null when none could be scored. */
    score: number | null;
    /** Scored meals that earned each part. */
    parts: Record<ScorePart, number>;
    /** Eaten meals with each noted group. */
    noted: Record<NotedGroup, number>;
    /** The dishes that lost the most points, lowest score first. */
    lowest: { name: string; score: number; count: number }[];
}

/** The plate score for the meals counted as eaten (skipped meals never lower it). */
export function qualityScore(meals: readonly QualityMeal[]): QualityResult {
    const parts = Object.fromEntries(SCORE_PART_KEYS.map(p => [p, 0])) as Record<ScorePart, number>;
    const noted = Object.fromEntries(NOTED_GROUPS.map(g => [g, 0])) as Record<NotedGroup, number>;
    const byDish = new Map<string, { name: string; score: number; count: number }>();
    let scored = 0;
    let total = 0;
    for (const meal of meals) {
        const { groups, known } = foodGroups(meal.name, meal.ingredients ?? []);
        for (const g of NOTED_GROUPS) if (groups.includes(g)) noted[g]++;
        if (!known) continue;
        const result = mealScore(groups);
        scored++;
        total += result.score;
        for (const p of SCORE_PART_KEYS) if (result.parts[p]) parts[p]++;
        const key = plain(meal.name);
        const entry = byDish.get(key) ?? { name: meal.name, score: result.score, count: 0 };
        entry.count++;
        byDish.set(key, entry);
    }
    const lowest = [...byDish.values()]
        .filter(d => d.score < 100)
        .sort((a, b) => a.score - b.score || b.count - a.count || (a.name < b.name ? -1 : 1))
        .slice(0, 3);
    return {
        eaten: meals.length,
        scored,
        unknown: meals.length - scored,
        score: scored ? total / scored : null,
        parts,
        noted,
        lowest,
    };
}

// ---------------------------------------------------------------------------
// Allergens (for checking food suggestions)
// ---------------------------------------------------------------------------

export const ALLERGEN_KEYS = ['peanuts', 'tree_nuts', 'dairy', 'gluten', 'soy', 'egg', 'sesame', 'shellfish'] as const;
export type AllergenKey = (typeof ALLERGEN_KEYS)[number];

const ALLERGEN_WORDS: Record<AllergenKey, readonly string[]> = {
    peanuts: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungfali', 'chikki', 'peanut butter'],
    tree_nuts: [
        'almond', 'almonds', 'badam', 'cashew', 'cashews', 'kaju', 'walnut', 'walnuts', 'akhrot', 'pista',
        'pistachio', 'pistachios', 'hazelnut', 'hazelnuts', 'pecan', 'pecans', 'macadamia', 'pine nuts', 'chilgoza',
        'brazil nut', 'nuts', 'dry fruits', 'dryfruits', 'trail mix', 'praline', 'marzipan', 'almond milk',
    ],
    dairy: [
        'milk', 'doodh', 'dudh', 'paneer', 'chhena', 'cheese', 'butter', 'buttermilk', 'ghee', 'curd', 'curds',
        'dahi', 'yogurt', 'yoghurt', 'raita', 'lassi', 'chaas', 'chhaas', 'cream', 'malai', 'khoa', 'khoya', 'mawa',
        'kheer', 'payasam', 'rabri', 'rabdi', 'rasmalai', 'rasgulla', 'sandesh', 'shrikhand', 'basundi', 'kulfi',
        'ice cream', 'custard', 'whey', 'makhani', 'kadhi', 'gulab jamun', 'kalakand', 'peda', 'mattha',
    ],
    gluten: [
        'wheat', 'atta', 'maida', 'roti', 'chapati', 'chapatti', 'phulka', 'paratha', 'parantha', 'puri', 'poori',
        'naan', 'kulcha', 'bhature', 'bhatura', 'bread', 'toast', 'pav', 'bun', 'pasta', 'noodles', 'maggi',
        'suji', 'sooji', 'rava', 'semolina', 'upma', 'daliya', 'dalia', 'broken wheat', 'barley', 'jau', 'rye',
        'seitan', 'sevai', 'vermicelli', 'biscuit', 'biscuits', 'cake', 'thepla', 'samosa', 'kachori', 'mathri',
        'sheera', 'halwa', 'pizza', 'burger', 'oats', 'oat',
    ],
    soy: ['soy', 'soya', 'soybean', 'soybeans', 'tofu', 'edamame', 'tempeh', 'soy sauce', 'soya chunks', 'nutrela'],
    egg: ['egg', 'eggs', 'anda', 'ande', 'omelette', 'omelet', 'bhurji', 'mayonnaise', 'mayo', 'frittata'],
    sesame: ['sesame', 'til', 'gingelly', 'tahini', 'gajak', 'tilkut', 'til ladoo'],
    shellfish: [
        'prawn', 'prawns', 'shrimp', 'shrimps', 'jhinga', 'chingri', 'crab', 'crabs', 'lobster', 'squid', 'oyster',
        'oysters', 'clam', 'clams', 'mussel', 'mussels', 'scallop', 'scallops', 'shellfish',
    ],
};

/** Plant milks and butters: the plant stays (almond milk is a tree nut), the dairy word goes. */
const PLANT_DAIRY =
    /\b(soy|soya|oat|almond|coconut|rice|cashew|peanut|nut|cocoa|plant) (?:milk|butter|cream|curd|yogurt|yoghurt|cheese|paneer|ghee|malai)\b/g;
/** Phrases that look like an allergen but aren't. */
const ALLERGEN_SAFE: readonly RegExp[] = [
    /\b(?:butter (?:beans?|fruit|lettuce)|egg ?plant|eggless|egg free|nut free|gluten free|dairy free)\b/g,
    /\b(?:no|without) [\p{L}\p{N}]+/gu,
    /\bbuckwheat\b/g,
];

const ALLERGEN_MATCHERS = Object.fromEntries(
    ALLERGEN_KEYS.map(a => [a, matcher(ALLERGEN_WORDS[a])]),
) as Record<AllergenKey, RegExp>;

/** The allergens the word list finds in these texts (food names, ingredients). */
export function allergensIn(texts: readonly unknown[]): AllergenKey[] {
    let text = texts.filter((t): t is string => typeof t === 'string').map(plain).join('\n');
    text = text.replace(PLANT_DAIRY, '$1');
    for (const re of ALLERGEN_SAFE) text = text.replace(re, ' ');
    return ALLERGEN_KEYS.filter(a => ALLERGEN_MATCHERS[a].test(text));
}
