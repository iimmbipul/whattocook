/**
 * The six 30-day plans a household can start with. The IDs are what
 * createNewHousehold and changeDietCategory accept and what the plan templates
 * are stored under, so they never change; labels come from the locale files
 * (onboarding.plans.<key>).
 */
export const DIET_PLANS = [
    { id: 'Indian', key: 'indian' },
    { id: 'Balanced', key: 'balanced' },
    { id: 'Healthy', key: 'healthy' },
    { id: 'Protein-Heavy', key: 'protein' },
    { id: 'Vegan', key: 'vegan' },
    { id: 'Flexible', key: 'flexible' },
] as const;

export type DietPlanId = (typeof DIET_PLANS)[number]['id'];

/** Selected when the picker opens, so the way forward is always one tap. */
export const DEFAULT_DIET_PLAN: DietPlanId = 'Indian';

export function isDietPlanId(value: unknown): value is DietPlanId {
    return DIET_PLANS.some(p => p.id === value);
}
