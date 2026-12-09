'use client';

import type { AnalysisRequest, AnalysisResponse, FoodProfileData, InsightsResponse, SharedPerson } from './types';

/** The analysis for a period, or null when it couldn't be loaded. */
export async function loadFoodAnalysis(request: AnalysisRequest): Promise<AnalysisResponse | null> {
    const q = new URLSearchParams();
    if (request.from && request.to) {
        q.set('from', request.from);
        q.set('to', request.to);
    } else if (request.days) q.set('days', String(request.days));
    if (request.weekdays?.length) q.set('w', request.weekdays.join(','));
    if (request.dates?.length) q.set('x', request.dates.join(','));
    if (request.subject) q.set('subject', request.subject);
    try {
        const res = await fetch(`/api/food-analysis?${q}`, { credentials: 'same-origin', cache: 'no-store' });
        const body = (await res.json()) as AnalysisResponse;
        return body && typeof body === 'object' && 'ok' in body ? body : null;
    } catch {
        return null;
    }
}

/** Checked AI insights for the person's own analysis; null when the request itself failed. */
export async function loadFoodInsights(request: AnalysisRequest, language: string): Promise<InsightsResponse | null> {
    try {
        const res = await fetch('/api/food-analysis/insights', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...request, subject: undefined, language }),
        });
        const body = (await res.json()) as InsightsResponse;
        return body && typeof body === 'object' && 'ok' in body ? body : null;
    } catch {
        return null;
    }
}

export async function loadFoodProfile(): Promise<FoodProfileData | null> {
    try {
        const res = await fetch('/api/food-profile', { credentials: 'same-origin', cache: 'no-store' });
        return res.ok ? ((await res.json()) as FoodProfileData) : null;
    } catch {
        return null;
    }
}

/** Owners: the members who share their analysis. */
export async function loadSharedPeople(): Promise<SharedPerson[]> {
    try {
        const res = await fetch('/api/food-analysis/people', { credentials: 'same-origin', cache: 'no-store' });
        return res.ok ? ((await res.json()) as SharedPerson[]) : [];
    } catch {
        return [];
    }
}

const CHOICE_KEY = 'wtc_analysis_choice';

/** The period and left-out days last used on this phone. */
export function rememberedChoice(): AnalysisRequest | null {
    try {
        const raw = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? 'null');
        return raw && typeof raw === 'object' ? (raw as AnalysisRequest) : null;
    } catch {
        return null;
    }
}

export function rememberChoice(choice: AnalysisRequest): void {
    try {
        const rest: AnalysisRequest = { ...choice };
        delete rest.subject;
        localStorage.setItem(CHOICE_KEY, JSON.stringify(rest));
    } catch {
        // Storage blocked: the choice just isn't remembered.
    }
}
