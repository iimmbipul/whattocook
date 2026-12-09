/**
 * The optional, private food profile and the daily targets worked out from it
 * (food analysis P1).
 *
 * Every field is optional. A missing input means a missing target, never a
 * generic one: the card then shows intake only. Any of the five main targets
 * can be typed in instead, and a typed target always wins. Under 18, no
 * targets are shown at all. Health conditions aren't collected.
 *
 * Pure functions with no imports, so `node --test` can load this file
 * directly (tests/analysis.test.mjs).
 */

export const SEXES = ['female', 'male', 'unspecified'] as const;
export const ACTIVITIES = ['sitting', 'light', 'moderate', 'very'] as const;
export const GOALS = ['lose', 'maintain', 'gain', 'muscle'] as const;
export const PERSONAL_DIETS = ['household', 'vegetarian', 'eggetarian', 'vegan'] as const;
export const ALLERGENS = ['peanuts', 'tree_nuts', 'dairy', 'gluten', 'soy', 'egg', 'sesame', 'shellfish'] as const;

export type Sex = (typeof SEXES)[number];
export type Activity = (typeof ACTIVITIES)[number];
export type Goal = (typeof GOALS)[number];
export type PersonalDiet = (typeof PERSONAL_DIETS)[number];
export type Allergen = (typeof ALLERGENS)[number];

export interface FoodProfile {
    birth_year?: number;
    sex?: Sex;
    height_cm?: number;
    weight_kg?: number;
    activity?: Activity;
    goal?: Goal;
    diet?: PersonalDiet;
    allergies?: Allergen[];
}

export type ProfileField = keyof FoodProfile;

/** Targets a person can type in themselves. */
export const OVERRIDE_KEYS = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;
export type OverrideKey = (typeof OVERRIDE_KEYS)[number];
export type TargetOverrides = Partial<Record<OverrideKey, number>>;

/** Micronutrient targets, worked out only (ICMR-NIN 2020 adult values). */
export const MICRO_TARGET_KEYS = [
    'iron_mg', 'calcium_mg', 'potassium_mg', 'magnesium_mg', 'vitamin_b12_mcg', 'vitamin_d_mcg', 'vitamin_c_mg',
    'folate_mcg', 'zinc_mg', 'sodium_mg',
] as const;
export type MicroTargetKey = (typeof MICRO_TARGET_KEYS)[number];
export type TargetKey = OverrideKey | MicroTargetKey;
export const TARGET_KEYS: readonly TargetKey[] = [...OVERRIDE_KEYS, ...MICRO_TARGET_KEYS];

export const ACTIVITY_FACTOR: Record<Activity, number> = { sitting: 1.2, light: 1.375, moderate: 1.55, very: 1.725 };
/** Mifflin-St Jeor's sex term; "not given" uses the midpoint. */
export const SEX_CONSTANT: Record<Sex, number> = { male: 5, female: -161, unspecified: -78 };
export const GOAL_FACTOR: Record<Goal, number> = { lose: 0.85, maintain: 1, gain: 1.1, muscle: 1.1 };
/** Grams of protein per kg of body weight: 0.83 is the adult RDA in ICMR-NIN 2020. */
export const PROTEIN_PER_KG: Record<Goal, number> = { lose: 1.2, maintain: 0.83, gain: 0.83, muscle: 1.6 };
export const MIN_CALORIES = 1200;
export const FAT_SHARE = 0.25;
/** ICMR-NIN 2020's fiber level, about 30 g per 2,000 kcal. */
export const FIBER_PER_1000_KCAL = 15;
export const ADULT_AGE = 18;

/** ICMR-NIN 2020 recommended daily amounts for adults (sodium is an upper limit). */
export const MICRO_RDA: Record<MicroTargetKey, { male: number; female: number; kind: 'aim' | 'limit' }> = {
    iron_mg: { male: 19, female: 29, kind: 'aim' },
    calcium_mg: { male: 1000, female: 1000, kind: 'aim' },
    potassium_mg: { male: 3500, female: 3500, kind: 'aim' },
    magnesium_mg: { male: 440, female: 370, kind: 'aim' },
    vitamin_b12_mcg: { male: 2.5, female: 2.5, kind: 'aim' },
    vitamin_d_mcg: { male: 15, female: 15, kind: 'aim' },
    vitamin_c_mg: { male: 80, female: 65, kind: 'aim' },
    folate_mcg: { male: 300, female: 220, kind: 'aim' },
    zinc_mg: { male: 17, female: 13.2, kind: 'aim' },
    sodium_mg: { male: 2000, female: 2000, kind: 'limit' },
};

export const PROFILE_LIMITS = {
    height_cm: [50, 250],
    weight_kg: [10, 300],
} as const;

export const OVERRIDE_LIMITS: Record<OverrideKey, readonly [number, number]> = {
    kcal: [800, 6000],
    protein_g: [10, 400],
    carbs_g: [20, 1000],
    fat_g: [10, 400],
    fiber_g: [5, 150],
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '';
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const round = (n: number, step = 1) => Math.round(n / step) * step;

function numberIn(value: unknown, [min, max]: readonly [number, number]): number | null {
    const n = typeof value === 'string' ? Number(value.trim()) : value;
    return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export type ProfileParse =
    | { ok: true; profile: FoodProfile; overrides: TargetOverrides }
    | { ok: false; field: ProfileField | OverrideKey };

/**
 * A profile and typed targets sent by the browser. Empty fields are dropped;
 * the first field with a value out of range is reported instead.
 */
export function parseFoodProfile(input: unknown, currentYear: number): ProfileParse {
    const raw = isObject(input) ? input : {};
    const p = isObject(raw.profile) ? raw.profile : {};
    const o = isObject(raw.overrides) ? raw.overrides : {};
    const profile: FoodProfile = {};

    if (!isEmpty(p.birth_year)) {
        const year = numberIn(p.birth_year, [currentYear - 110, currentYear - 2]);
        if (year === null || !Number.isInteger(year)) return { ok: false, field: 'birth_year' };
        profile.birth_year = year;
    }
    if (!isEmpty(p.sex)) {
        if (!oneOf(SEXES, p.sex)) return { ok: false, field: 'sex' };
        profile.sex = p.sex;
    }
    for (const field of ['height_cm', 'weight_kg'] as const) {
        if (isEmpty(p[field])) continue;
        const value = numberIn(p[field], PROFILE_LIMITS[field]);
        if (value === null) return { ok: false, field };
        profile[field] = Math.round(value * 10) / 10;
    }
    if (!isEmpty(p.activity)) {
        if (!oneOf(ACTIVITIES, p.activity)) return { ok: false, field: 'activity' };
        profile.activity = p.activity;
    }
    if (!isEmpty(p.goal)) {
        if (!oneOf(GOALS, p.goal)) return { ok: false, field: 'goal' };
        profile.goal = p.goal;
    }
    if (!isEmpty(p.diet)) {
        if (!oneOf(PERSONAL_DIETS, p.diet)) return { ok: false, field: 'diet' };
        profile.diet = p.diet;
    }
    if (!isEmpty(p.allergies)) {
        if (!Array.isArray(p.allergies) || !p.allergies.every(a => oneOf(ALLERGENS, a))) return { ok: false, field: 'allergies' };
        const allergies = ALLERGENS.filter(a => (p.allergies as unknown[]).includes(a));
        if (allergies.length > 0) profile.allergies = allergies;
    }

    const overrides: TargetOverrides = {};
    for (const key of OVERRIDE_KEYS) {
        if (isEmpty(o[key])) continue;
        const value = numberIn(o[key], OVERRIDE_LIMITS[key]);
        if (value === null) return { ok: false, field: key };
        overrides[key] = Math.round(value);
    }
    return { ok: true, profile, overrides };
}

/** A stored profile (it may be old or hand-edited): anything unreadable is dropped. */
export function readFoodProfile(value: unknown, currentYear: number): { profile: FoodProfile; overrides: TargetOverrides } {
    const stored = isObject(value) ? value : {};
    const profile = isObject(stored.profile) ? { ...stored.profile } : {};
    const overrides = isObject(stored.target_overrides) ? { ...stored.target_overrides } : {};
    // Field by field, so one bad value doesn't cost the rest.
    const clean: FoodProfile = {};
    for (const [field, v] of Object.entries(profile)) {
        const one = parseFoodProfile({ profile: { [field]: v } }, currentYear);
        if (one.ok) Object.assign(clean, one.profile);
    }
    const typed: TargetOverrides = {};
    for (const [key, v] of Object.entries(overrides)) {
        const one = parseFoodProfile({ overrides: { [key]: v } }, currentYear);
        if (one.ok) Object.assign(typed, one.overrides);
    }
    return { profile: clean, overrides: typed };
}

export interface Target {
    /** Daily amount, or null when it can't be worked out. */
    value: number | null;
    source: 'typed' | 'worked_out' | 'missing';
    /** "aim" for something to reach; "limit" for something to stay under (sodium). */
    kind: 'aim' | 'limit';
    /** Worked out with sex not given, so the midpoint was used. */
    approximate: boolean;
    /** The profile fields still needed, when missing. */
    needs: ProfileField[];
}

export interface Targets {
    under18: boolean;
    byKey: Record<TargetKey, Target>;
}

/** How the calorie target was worked out, for "How this was worked out". */
export interface CalorieWorking {
    age: number;
    restingKcal: number;
    activityFactor: number;
    goalFactor: number;
    floorApplied: boolean;
}

export const ageOf = (profile: FoodProfile, currentYear: number): number | null =>
    profile.birth_year ? currentYear - profile.birth_year : null;

const missing = (needs: ProfileField[], kind: 'aim' | 'limit' = 'aim'): Target => ({ value: null, source: 'missing', kind, approximate: false, needs });
const typed = (value: number): Target => ({ value, source: 'typed', kind: 'aim', approximate: false, needs: [] });

/** The calorie working, or null when an input is missing (the needs list says which). */
export function calorieWorking(profile: FoodProfile, currentYear: number): CalorieWorking | null {
    const age = ageOf(profile, currentYear);
    const { height_cm, weight_kg, activity } = profile;
    if (age === null || height_cm === undefined || weight_kg === undefined || activity === undefined) return null;
    const restingKcal = 10 * weight_kg + 6.25 * height_cm - 5 * age + SEX_CONSTANT[profile.sex ?? 'unspecified'];
    const activityFactor = ACTIVITY_FACTOR[activity];
    const goalFactor = GOAL_FACTOR[profile.goal ?? 'maintain'];
    const raw = restingKcal * activityFactor * goalFactor;
    return { age, restingKcal, activityFactor, goalFactor, floorApplied: raw < MIN_CALORIES };
}

/**
 * Daily targets for a profile. Calories by Mifflin-St Jeor, times activity,
 * then 15% less to lose weight or 10% more to gain or build muscle, never
 * below 1,200 kcal. Protein by body weight and goal. Fat is 25% of
 * calories, carbs the calories left, fiber 15 g per 1,000 kcal. Typed
 * targets win, and the ones worked out from calories use the typed calories.
 */
export function targetsFor(profile: FoodProfile, overrides: TargetOverrides, currentYear: number): Targets {
    const age = ageOf(profile, currentYear);
    const byKey = {} as Record<TargetKey, Target>;
    if (age !== null && age < ADULT_AGE) {
        for (const key of TARGET_KEYS) byKey[key] = missing([], key === 'sodium_mg' ? 'limit' : 'aim');
        return { under18: true, byKey };
    }
    const approximate = !profile.sex || profile.sex === 'unspecified';

    // Calories
    const working = calorieWorking(profile, currentYear);
    const calorieNeeds: ProfileField[] = (['birth_year', 'height_cm', 'weight_kg', 'activity'] as const).filter(f => profile[f] === undefined);
    if (overrides.kcal !== undefined) byKey.kcal = typed(overrides.kcal);
    else if (working) {
        const value = Math.max(MIN_CALORIES, working.restingKcal * working.activityFactor * working.goalFactor);
        byKey.kcal = { value: round(value, 10), source: 'worked_out', kind: 'aim', approximate, needs: [] };
    } else byKey.kcal = missing(calorieNeeds);

    // Protein
    const proteinNeeds: ProfileField[] = (['weight_kg', 'goal'] as const).filter(f => profile[f] === undefined);
    if (overrides.protein_g !== undefined) byKey.protein_g = typed(overrides.protein_g);
    else if (profile.weight_kg !== undefined && profile.goal !== undefined) {
        byKey.protein_g = { value: round(profile.weight_kg * PROTEIN_PER_KG[profile.goal]), source: 'worked_out', kind: 'aim', approximate: false, needs: [] };
    } else byKey.protein_g = missing(proteinNeeds);

    // From calories: fat, carbs, fiber
    const kcal = byKey.kcal;
    const fromKcal = (value: number): Target => ({
        value,
        source: 'worked_out',
        kind: 'aim',
        approximate: kcal.source === 'worked_out' && kcal.approximate,
        needs: [],
    });
    const fat = kcal.value === null ? null : round((kcal.value * FAT_SHARE) / 9);
    if (overrides.fat_g !== undefined) byKey.fat_g = typed(overrides.fat_g);
    else byKey.fat_g = fat === null ? missing(kcal.needs) : fromKcal(fat);

    if (overrides.fiber_g !== undefined) byKey.fiber_g = typed(overrides.fiber_g);
    else byKey.fiber_g = kcal.value === null ? missing(kcal.needs) : fromKcal(round((kcal.value * FIBER_PER_1000_KCAL) / 1000));

    if (overrides.carbs_g !== undefined) byKey.carbs_g = typed(overrides.carbs_g);
    else {
        const protein = byKey.protein_g.value;
        const fatG = byKey.fat_g.value;
        if (kcal.value === null || protein === null || fatG === null) {
            byKey.carbs_g = missing([...new Set([...kcal.needs, ...byKey.protein_g.needs])]);
        } else {
            const carbs = round((kcal.value - protein * 4 - fatG * 9) / 4);
            byKey.carbs_g = carbs > 0 ? fromKcal(carbs) : missing([]);
        }
    }

    // Micronutrients: adult values; the midpoint when sex isn't given.
    for (const key of MICRO_TARGET_KEYS) {
        const rda = MICRO_RDA[key];
        if (age === null) {
            byKey[key] = missing(['birth_year'], rda.kind);
            continue;
        }
        const value = profile.sex === 'male' ? rda.male : profile.sex === 'female' ? rda.female : (rda.male + rda.female) / 2;
        byKey[key] = {
            value: Math.round(value * 10) / 10,
            source: 'worked_out',
            kind: rda.kind,
            approximate: approximate && rda.male !== rda.female,
            needs: [],
        };
    }
    return { under18: false, byKey };
}
