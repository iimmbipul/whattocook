import 'server-only';

import { createHash } from 'node:crypto';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { User } from '@/types/meal';
import { generationProviderOptions, hasAnyAiProvider, runWithFallback } from '../aiModels';
import { adminFirestore } from './firebaseAdmin';
import { foodLogPath } from './foodLog';
import { computeFoodAnalysis, type AnalysisInput } from './foodAnalysis';
import { loadFoodRules } from './swapContext';
import { ruleBreaks, type BaseDiet } from '../swaps/rules';
import { allergensIn, type AllergenKey } from '../analysis/foodGroups';
import { readFoodProfile } from '../analysis/targets';
import {
    ALL_SECTIONS,
    INSIGHT_PROMPT_VERSION,
    INSIGHT_TIMEOUT_MS,
    checkInsights,
    insightSystemPrompt,
    insightUserPrompt,
    shouldRetry,
    type CheckedInsights,
    type InsightFacts,
    type RawInsight,
} from '../analysis/insights';
import type { FoodSummary } from '../analysis/summary';
import type { InsightsResponse } from '../analysis/types';

/*
 * AI insights for the food analysis (P2), generated after the numbers show.
 * The AI gets the summary's values (never meal-by-meal records, names, birth
 * year, height, weight or contact details) plus the goal, diet, allergies
 * and the household's dish names. Every insight is checked by code before
 * it is saved or shown (src/lib/analysis/insights.ts).
 *
 *   households/{hid}/food_log/{uid}/insights/{sha256}
 *       Checked insights, keyed by everything the AI is sent, the prompt
 *       version and the language, for 30 days. The same data never pays for
 *       a second AI call; a diet or menu change gets fresh insights.
 *
 * This lives in a server-only module rather than src/lib/ai.ts: everything
 * exported from that 'use server' file becomes a public server action.
 */

const CACHE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const LANGUAGES = ['en', 'hi', 'or'] as const;
type Language = (typeof LANGUAGES)[number];

const insightsSchema = z.object({
    insights: z.array(
        z.object({
            section: z.enum(ALL_SECTIONS),
            title: z.string(),
            text: z.string(),
            evidence: z.array(z.string()),
            action: z.string(),
            foods: z.array(z.string()),
        }),
    ),
});

/** The names behind indexed keys, so the AI can say which dish a value belongs to. */
function namesFor(summary: FoodSummary): Record<string, string> {
    const names: Record<string, string> = {};
    for (const [n, list] of Object.entries(summary.contributors)) {
        list?.forEach((c, i) => {
            names[`top.${n}.${i + 1}`] = c.name;
            names[`top_pct.${n}.${i + 1}`] = c.name;
        });
    }
    summary.patterns.topDishes.forEach((d, i) => (names[`dish.${i + 1}.count`] = d.name));
    summary.patterns.snacks.forEach((d, i) => (names[`snack.${i + 1}.count`] = d.name));
    summary.quality?.lowest.forEach((d, i) => (names[`quality.lowest.${i + 1}`] = d.name));
    return names;
}

function factsFor(summary: FoodSummary, language: Language, profile: { goal: string | null; diet: BaseDiet; allergies: AllergenKey[] }): InsightFacts {
    const targetSources: InsightFacts['targetSources'] = {};
    for (const [key, row] of Object.entries(summary.nutrients)) {
        if (!row.estimated || row.target) targetSources[key] = row.target?.source ?? 'missing';
    }
    const dishes = new Set<string>();
    for (const d of summary.patterns.topDishes) dishes.add(d.name);
    for (const d of summary.patterns.rareDishes) dishes.add(d);
    for (const list of Object.values(summary.contributors)) for (const c of list ?? []) dishes.add(c.name);
    const mealTimes: Record<string, string> = {};
    for (const [slot, t] of Object.entries(summary.patterns.mealTimes)) if (t) mealTimes[slot] = t.median;
    return {
        language,
        values: summary.values,
        confidence: summary.confidence,
        names: namesFor(summary),
        targetSources,
        goal: profile.goal,
        diet: profile.diet,
        allergies: profile.allergies,
        householdDishes: [...dishes],
        mealTimes,
    };
}

async function askAi(facts: InsightFacts, signal: AbortSignal, retryReasons: string[] = []): Promise<RawInsight[]> {
    return runWithFallback('food insights', async ({ model, maxRetries }) => {
        const { output } = await generateText({
            model,
            maxRetries,
            abortSignal: signal,
            output: Output.object({ schema: insightsSchema, name: 'food_insights' }),
            system: insightSystemPrompt(facts.language),
            prompt: insightUserPrompt(facts, retryReasons),
            temperature: 0.4,
            providerOptions: generationProviderOptions,
        });
        return output.insights;
    });
}

/**
 * Insights for the person's own analysis. Needs MINIMUM.insights days with a
 * known calorie total and an AI key; otherwise the numbers stand alone and
 * the screen offers Try again where that can help.
 */
export async function getFoodInsights(user: User, input: AnalysisInput & { language?: unknown }, now: Date = new Date()): Promise<InsightsResponse> {
    try {
        const language: Language = LANGUAGES.includes(input.language as Language) ? (input.language as Language) : 'en';
        const analysis = await computeFoodAnalysis(user, { ...input, subject: undefined }, now);
        if ('ok' in analysis) return analysis.error === 'not-shared' ? { ok: false, error: 'not-eligible' } : { ok: false, error: analysis.error };
        const { summary, person } = analysis;
        if (!summary.insights.ready) return { ok: false, error: 'not-enough-data' };
        if (!hasAnyAiProvider()) return { ok: false, error: 'unavailable' };

        const fs = adminFirestore();
        const hid = person.householdId;
        const log = (await fs.doc(foodLogPath(hid, person.uid)).get()).data() ?? {};
        const { profile } = readFoodProfile(log, Number(analysis.today.slice(0, 4)));
        const diet: BaseDiet =
            profile.diet && profile.diet !== 'household' ? profile.diet : (await loadFoodRules(hid)).diet;
        const allergies = profile.allergies ?? [];
        const facts = factsFor(summary, language, { goal: profile.goal ?? null, diet, allergies });

        const id = createHash('sha256').update(JSON.stringify([INSIGHT_PROMPT_VERSION, facts])).digest('hex').slice(0, 40);
        const ref = fs.doc(`${foodLogPath(hid, person.uid)}/insights/${id}`);
        try {
            const saved = (await ref.get()).data();
            if (saved && saved.expires_at instanceof Timestamp && saved.expires_at.toMillis() > Date.now() && typeof saved.result === 'string') {
                return { ok: true, ...(JSON.parse(saved.result) as Omit<Extract<InsightsResponse, { ok: true }>, 'ok'>) };
            }
        } catch (err) {
            console.warn('[foodInsights] reading saved insights failed:', err);
        }

        const foodAllowed = (food: string) =>
            ruleBreaks({ diet }, { name: food }).length === 0 && !allergensIn([food]).some(a => allergies.includes(a));
        const times = Object.values(facts.mealTimes);
        const check = (raw: RawInsight[]) => checkInsights(raw, { values: summary.values, confidence: summary.confidence, times, foodAllowed });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), INSIGHT_TIMEOUT_MS);
        let checked: CheckedInsights;
        try {
            const raw = await askAi(facts, controller.signal);
            checked = check(raw);
            if (shouldRetry(checked, raw.length)) {
                const reasons = [...new Set(checked.dropped.map(d => d.reason))];
                console.info(`[foodInsights] ${checked.kept} of ${raw.length} insights passed; retrying once (${reasons.join(', ')})`);
                const again = check(await askAi(facts, controller.signal, reasons));
                if (again.kept > checked.kept) checked = again;
            }
        } catch (err) {
            console.warn('[foodInsights] the AI could not write insights:', err);
            return { ok: false, error: 'unavailable' };
        } finally {
            clearTimeout(timer);
        }

        const result = { actions: checked.actions, sections: checked.sections, dropped: checked.dropped.length };
        if (checked.kept > 0) {
            await ref
                .set({ result: JSON.stringify(result), language, prompt_version: INSIGHT_PROMPT_VERSION, created_at: FieldValue.serverTimestamp(), expires_at: Timestamp.fromMillis(Date.now() + CACHE_DAYS * DAY_MS) })
                .catch(err => console.warn('[foodInsights] saving insights failed:', err));
        }
        return { ok: true, ...result };
    } catch (err) {
        console.error('[foodInsights] insights failed:', err);
        return { ok: false, error: 'failed' };
    }
}
