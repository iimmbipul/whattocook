import 'server-only';

import { randomBytes } from 'node:crypto';
import { adminFirestore } from './firebaseAdmin';
import {
    DEFAULT_THRESHOLDS,
    announcementLive,
    cleanThresholds,
    type Announcement,
    type EngagementThresholds,
} from '../platform/logic';

/**
 * Platform-wide settings set by global admins, in platform/settings:
 * engagement thresholds and the announcement shown to everyone signed in.
 * Read on every heartbeat, so it is cached in memory for a minute.
 */

const SETTINGS_DOC = 'platform/settings';
const CACHE_MS = 60_000;

export interface PlatformSettings {
    thresholds: EngagementThresholds;
    announcement: Announcement | null;
    updatedAt: number | null;
}

let cache: { at: number; value: PlatformSettings } | null = null;

function parseAnnouncement(value: unknown): Announcement | null {
    if (!value || typeof value !== 'object') return null;
    const a = value as Record<string, unknown>;
    if (typeof a.id !== 'string' || typeof a.text !== 'string' || !a.text) return null;
    return {
        id: a.id,
        text: a.text.slice(0, 280),
        tone: a.tone === 'warning' ? 'warning' : 'info',
        expiresAt: typeof a.expiresAt === 'number' ? a.expiresAt : null,
    };
}

export async function getPlatformSettings(fresh = false): Promise<PlatformSettings> {
    const now = Date.now();
    if (!fresh && cache && now - cache.at < CACHE_MS) return cache.value;
    const data = (await adminFirestore().doc(SETTINGS_DOC).get()).data() ?? {};
    const value: PlatformSettings = {
        thresholds: cleanThresholds(data.engagement) ?? DEFAULT_THRESHOLDS,
        announcement: parseAnnouncement(data.announcement),
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : null,
    };
    cache = { at: now, value };
    return value;
}

/** The announcement to show now, or null (none, or expired). */
export async function liveAnnouncement(): Promise<Announcement | null> {
    try {
        const { announcement } = await getPlatformSettings();
        return announcementLive(announcement, Date.now()) ? announcement : null;
    } catch (err) {
        console.error('[platform] could not read the announcement', err);
        return null;
    }
}

export async function writeThresholds(thresholds: EngagementThresholds, byUid: string): Promise<void> {
    await adminFirestore().doc(SETTINGS_DOC).set({ engagement: thresholds, updatedAt: Date.now(), updatedBy: byUid }, { merge: true });
    cache = null;
}

/** Publish (or with null, remove) the announcement. A new one gets a new ID, so it shows again to people who dismissed the last. */
export async function writeAnnouncement(announcement: Omit<Announcement, 'id'> | null, byUid: string): Promise<Announcement | null> {
    const value = announcement ? { ...announcement, id: randomBytes(6).toString('base64url') } : null;
    await adminFirestore().doc(SETTINGS_DOC).set({ announcement: value, updatedAt: Date.now(), updatedBy: byUid }, { merge: true });
    cache = null;
    return value;
}
