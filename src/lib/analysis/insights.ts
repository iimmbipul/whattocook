/**
 * AI insights for the food analysis (P2): the prompt, and the checks every
 * insight passes before anyone sees it.
 *
 * The AI only puts the computed summary into words and suggests foods. It
 * never sees meal-by-meal records, names, birth year, height, weight or
 * contact details. It cites summary keys as evidence; code sets each
 * insight's confidence from the keys it cites, and drops an insight when:
 *
 *   - a number in it isn't a summary value as the screen rounds it
 *   - its evidence is missing or cites a key the summary doesn't show
 *   - a food it names breaks the person's diet or allergies
 *   - it sounds clinical (deficiency, anaemia, diagnose, disease, treatment)
 *   - it calls intake a deficit or surplus (plan-based meals can't support either)
 *
 * Pure functions with no imports, so `node --test` can load this file
 * directly (tests/analysisInsights.test.mjs). The diet and allergy check is
 * passed in by the server, which wires the swap rules and the allergen list.
 */

/** Bump when the prompt or schema changes, so saved insights aren't reused. */
export const INSIGHT_PROMPT_VERSION = 1;
/** Insights stop after this long; the numbers never wait for them. */
export const INSIGHT_TIMEOUT_MS = 20_000;

export const INSIGHT_SECTIONS = [
    'overall', 'strengths', 'weaknesses', 'protein', 'calories', 'micronutrients', 'patterns', 'opportunities',
    'suggestions', 'focus',
] as const;
export type InsightSectionKey = (typeof INSIGHT_SECTIONS)[number];
/** "actions" holds the top three things to do; the rest are the brief's ten sections. */
export const ALL_SECTIONS = ['actions', ...INSIGHT_SECTIONS] as const;
export type AnySection = (typeof ALL_SECTIONS)[number];

/** At most this many insights are shown per section. */
export const PER_SECTION: Record<AnySection, number> = {
    actions: 3, overall: 1, strengths: 3, weaknesses: 3, protein: 2, calories: 2, micronutrients: 2, patterns: 2,
    opportunities: 3, suggestions: 4, focus: 1,
};

export type Confidence = 'medium' | 'low';

/** One insight as the AI writes it (the zod schema in src/lib/server/foodInsights.ts mirrors it). */
export interface RawInsight {
    section: AnySection;
    title: string;
    text: string;
    /** Summary keys that back the insight, e.g. avg.protein_g. */
    evidence: string[];
    /** A concrete step, or empty. */
    action: string;
    /** Foods named in the action or suggestion. */
    foods: string[];
}

export interface ShownInsight {
    title: string;
    text: string;
    action: string | null;
    foods: string[];
    evidence: string[];
    confidence: Confidence;
}

export type DropReason = 'number' | 'evidence' | 'food' | 'clinical' | 'deficit' | 'empty';

export interface CheckContext {
    values: Record<string, number>;
    confidence: Record<string, Confidence>;
    /** HH:MM meal times the summary shows. */
    times: string[];
    /** The person's diet and allergies: false when a food breaks them. */
    foodAllowed: (food: string) => boolean;
}

const CLINICAL = [
    /\bdeficien(?:t|cy|cies)\b/i, /\ban(?:a)?emi(?:a|c)\b/i, /\bdiagnos(?:e|ed|is|es|ing)\b/i, /\bdiseases?\b/i,
    /\btreat(?:ment|ments|ing|ed)?\b/i, /\bcur(?:e|es|ed|ing)\b/i, /\bmedic(?:ine|ines|ation|ations|al condition)\b/i,
    /\bprescri(?:be|ption)\b/i, /\bdisorders?\b/i, /\bdiabet(?:es|ic)\b/i, /\bhypertension\b/i, /\bmalnutrition\b/i,
    /\bmalnourish(?:ed|ment)\b/i, /\bsupplements?\b/i, /\bclinical(?:ly)?\b/i, /\bsymptoms?\b/i,
    /बीमारी/, /रोग/, /इलाज/, /निदान/, /एनीमिया/, /दवा/, /दवाई/, /सप्लीमेंट/,
    /ରୋଗ/, /ଚିକିତ୍ସା/, /ନିଦାନ/, /ଏନିମିଆ/, /ଔଷଧ/,
];
const DEFICIT = [/\bdeficit\b/i, /\bsurplus\b/i, /घाटा/, /अधिशेष/, /ଘାଟି/, /ଅତିରିକ୍ତ କ୍ୟାଲୋରି/];

/** Words after a number that make it an amount (it must then match a summary value). */
const UNIT = /^\s*(?:%|percent|per cent|kcal|cal\b|calories|g\b|gm\b|grams?|mg\b|mcg\b|µg|प्रतिशत|ग्राम|किलो\s?कैलोरी|कैलोरी|मिलीग्राम|ପ୍ରତିଶତ|ଗ୍ରାମ|କ୍ୟାଲୋରି|ମିଲିଗ୍ରାମ)/i;
const TIME = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
/** Counts like "2 meals" or "the next 7 days" need no summary value. */
const SMALL_COUNT = 7;

/** Devanagari and Odia digits read as 0-9, so the check can't be stepped around. */
const asciiDigits = (text: string) =>
    text.replace(/[०-९୦-୯]/g, d => String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x0b66 ? 0x0b66 : 0x0966))));

/** Whether every number in the text is a summary value (or a small count without a unit). */
export function numbersSupported(input: string, values: Record<string, number>, times: string[] = []): boolean {
    const text = asciiDigits(input);
    const known = new Set(Object.values(values).map(v => Math.abs(v)));
    for (const m of text.matchAll(TIME)) {
        const time = `${m[1].padStart(2, '0')}:${m[2]}`;
        if (!times.includes(time)) return false;
    }
    const rest = text.replace(TIME, ' ');
    for (const m of rest.matchAll(NUMBER)) {
        const raw = m[0].replace(/,(?=\d{2,3}\b)/g, '').replace(/,$/, '');
        const n = Number(raw);
        if (!Number.isFinite(n)) return false;
        const after = rest.slice((m.index ?? 0) + m[0].length);
        if (known.has(n)) continue;
        if (Number.isInteger(n) && n <= SMALL_COUNT && !UNIT.test(after)) continue;
        return false;
    }
    return true;
}

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Confidence from the cited keys: the lowest of those that have one, otherwise medium. */
export function insightConfidence(evidence: string[], confidence: Record<string, Confidence>): Confidence {
    return evidence.some(key => confidence[key] === 'low') ? 'low' : 'medium';
}

/** Why an insight is dropped, or null when it can be shown. */
export function dropReason(raw: RawInsight, ctx: CheckContext): DropReason | null {
    const title = clean(raw.title, 140);
    const text = clean(raw.text, 600);
    const action = clean(raw.action, 300);
    if (!title || !text) return 'empty';
    const all = `${title}\n${text}\n${action}`;
    if (CLINICAL.some(re => re.test(all))) return 'clinical';
    if (DEFICIT.some(re => re.test(all))) return 'deficit';
    const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter(k => typeof k === 'string') : [];
    if (evidence.length === 0 || evidence.some(key => !(key in ctx.values))) return 'evidence';
    if (!numbersSupported(all, ctx.values, ctx.times)) return 'number';
    const foods = Array.isArray(raw.foods) ? raw.foods.map(f => clean(f, 80)).filter(Boolean) : [];
    if (foods.some(f => !ctx.foodAllowed(f)) || (action && !ctx.foodAllowed(action))) return 'food';
    return null;
}

export interface CheckedInsights {
    actions: ShownInsight[];
    sections: Partial<Record<InsightSectionKey, ShownInsight[]>>;
    kept: number;
    dropped: { section: string; title: string; reason: DropReason }[];
}

/** Checks every insight and arranges the ones that pass: the top three actions, then each section. */
export function checkInsights(raw: readonly RawInsight[], ctx: CheckContext): CheckedInsights {
    const out: CheckedInsights = { actions: [], sections: {}, kept: 0, dropped: [] };
    const list: readonly RawInsight[] = Array.isArray(raw) ? raw : [];
    for (const insight of list) {
        const section = (ALL_SECTIONS as readonly string[]).includes(insight?.section) ? insight.section : null;
        const reason = section ? dropReason(insight, ctx) : 'empty';
        if (!section || reason) {
            out.dropped.push({ section: String(insight?.section ?? ''), title: clean(insight?.title, 80), reason: reason ?? 'empty' });
            continue;
        }
        const evidence = insight.evidence.filter(k => typeof k === 'string');
        const shown: ShownInsight = {
            title: clean(insight.title, 140),
            text: clean(insight.text, 600),
            action: clean(insight.action, 300) || null,
            foods: (insight.foods ?? []).map(f => clean(f, 80)).filter(Boolean).slice(0, 6),
            evidence,
            confidence: insightConfidence(evidence, ctx.confidence),
        };
        const bucket = section === 'actions' ? out.actions : (out.sections[section] ??= []);
        if (bucket.length >= PER_SECTION[section]) continue;
        bucket.push(shown);
        out.kept++;
    }
    return out;
}

/** Retry once, with the reasons, when fewer than half of the insights survive. */
export const shouldRetry = (checked: CheckedInsights, total: number) => total > 0 && checked.kept < total / 2;

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

const LANGUAGE: Record<string, string> = { en: 'English', hi: 'Hindi (Devanagari script)', or: 'Odia (Odia script)' };

export interface InsightFacts {
    language: string;
    /** Summary values the AI may cite, and the names behind indexed keys (top.protein_g.1 → a dish). */
    values: Record<string, number>;
    confidence: Record<string, Confidence>;
    names: Record<string, string>;
    targetSources: Record<string, 'typed' | 'worked_out' | 'missing'>;
    goal: string | null;
    diet: string;
    allergies: string[];
    /** Dishes from the household's own menu, suggested first. */
    householdDishes: string[];
    mealTimes: Record<string, string>;
}

export function insightSystemPrompt(language: string): string {
    return `You are a friendly, careful food coach for an Indian household meal-planning app. You turn a computed
summary of one person's eating into short, practical insights. You are not a doctor.

Rules:
- Use only the numbers in "values", exactly as written there. Never work out a new number, percentage or date.
  Cite the keys you used in "evidence" (for example avg.protein_g, pct.kcal, days.complete).
- Most meals are counted from the household plan, not logged. Say "from your plan" or "planned meals"
  unless meals were corrected. Never call intake a deficit or surplus.
- Never use medical words: no deficiency, anaemia, diagnosis, disease, treatment, cure, medicine or supplements.
  "Low" and "below your target" are fine. Values marked estimated (micronutrients, sugar, sodium) are rough
  estimates: say so.
- When a target is missing, don't compare with one.
- Food suggestions: dishes from the household's own menu first, then everyday Indian foods. Every food must fit
  the diet and avoid every allergy listed. List each food you name in "foods".
- Keep each insight to one or two short sentences, warm and specific. Leave a section empty rather than
  padding it.
- Write every title, text and action in ${LANGUAGE[language] ?? 'English'}, using the digits 0-9 for numbers.
- Sections: actions (the 3 most useful things to do next), overall (1), strengths (up to 3), weaknesses (up to 3),
  protein, calories, micronutrients, patterns, opportunities, suggestions (foods), focus (one focus for the next 7 days).`;
}

export function insightUserPrompt(facts: InsightFacts, retryReasons: string[] = []): string {
    const lines = [
        'Summary of the period (values are as the screen shows them):',
        JSON.stringify({
            values: facts.values,
            confidence: facts.confidence,
            names: facts.names,
            target_sources: facts.targetSources,
            meal_times: facts.mealTimes,
        }),
        `Goal: ${facts.goal ?? 'not given'}. Diet: ${facts.diet}. Allergies: ${facts.allergies.length ? facts.allergies.join(', ') : 'none given'}.`,
        `Household menu dishes: ${facts.householdDishes.slice(0, 40).join(', ') || 'none'}.`,
    ];
    if (retryReasons.length) {
        lines.push(
            `Your previous answer had insights that could not be shown (${retryReasons.join(', ')}). ` +
                'Use only numbers from "values", cite existing keys, avoid medical words, and suggest only foods that fit.',
        );
    }
    return lines.join('\n');
}
