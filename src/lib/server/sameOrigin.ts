import type { NextRequest } from 'next/server';

/** Whether a state-changing request came from this site's own pages. */
export function sameOrigin(req: NextRequest): boolean {
    const site = req.headers.get('sec-fetch-site');
    if (site) return site === 'same-origin';
    const origin = req.headers.get('origin');
    return !origin || origin === req.nextUrl.origin;
}
