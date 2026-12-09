import type { FoodSummary } from './summary';
import type { CalorieWorking, FoodProfile, OverrideKey, ProfileField, TargetOverrides, Targets } from './targets';
import type { InsightSectionKey, ShownInsight } from './insights';

/** What the analysis screen asks for (GET /api/food-analysis). */
export interface AnalysisRequest {
    /** One of the presets, for the days ending yesterday. */
    days?: number;
    /** A custom range instead, ending yesterday at the latest. */
    from?: string;
    to?: string;
    /** Left-out weekdays, 0 = Sunday. */
    weekdays?: number[];
    /** Left-out dates. */
    dates?: string[];
    /** Another person's analysis: an owner viewing a member who shares it. */
    subject?: string;
}

export interface AnalysisSubject {
    uid: string;
    self: boolean;
    /** For someone else's analysis. */
    name?: string;
}

export type AnalysisResponse =
    | { ok: true; today: string; subject: AnalysisSubject; summary: FoodSummary }
    | { ok: false; error: 'auth' | 'invalid' | 'not-eligible' | 'not-shared' | 'failed' };

/** Members who share their analysis with the owner. */
export interface SharedPerson {
    uid: string;
    name: string;
}

/** The "My food profile" section (GET /api/food-profile). */
export interface FoodProfileData {
    profile: FoodProfile;
    overrides: TargetOverrides;
    targets: Targets;
    /** How the calorie target was worked out, when it was. */
    working: CalorieWorking | null;
    currentYear: number;
    /** Only members can share with the owner. */
    sharing: { allowed: boolean; on: boolean };
    reminder: { weekly: boolean };
}

export type ProfileSaveResult =
    | { ok: true; data: FoodProfileData }
    | { ok: false; error: 'auth' | 'not-eligible' | 'failed' }
    | { ok: false; error: 'invalid'; field: ProfileField | OverrideKey };

export type InsightsResponse =
    | {
          ok: true;
          /** The top three actions first. */
          actions: ShownInsight[];
          sections: Partial<Record<InsightSectionKey, ShownInsight[]>>;
          /** Some insights were dropped by the checks. */
          dropped: number;
      }
    | { ok: false; error: 'auth' | 'invalid' | 'not-eligible' | 'not-enough-data' | 'unavailable' | 'failed' };
