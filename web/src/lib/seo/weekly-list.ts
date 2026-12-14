/**
 * Shared, cached list of published weekly summaries (prev/next links on
 * weekly summary articles).
 *
 * - Weeklies have two slug shapes: the edition id (`weekly-summary-…`) and the
 *   public slug (`<groups>-cult-news-{d}-{month}-{yyyy}`, from 8 Nov 2026). They
 *   share no prefix and EmDash `where` has no LIKE, so two narrow queries run: the
 *   edition-id prefix range, and posts with `coverage_start` set. `toWeeklyRecords`
 *   keeps weeklies with the shared rule (`shared/weekly-slug.mjs`: a public slug
 *   counts only with both coverage dates) and drops the overlap. Before this, the
 *   SQL prefix range hid every public-slug weekly (no prev/next, no articleSection).
 * - Both queries are paged to the end (`collectAllPages`); a page cap is logged as
 *   an error, never dropped silently.
 * - The sorted result is cached server-side in `caches.default` for
 *   WEEKLY_LIST_TTL_SECONDS (internal key, never served to clients), so most
 *   renders cost no DB read.
 */
import { getEmDashCollection } from 'emdash';

import {
	WEEKLY_COVERAGE_FLOOR,
	WEEKLY_LIST_MAX_PAGES,
	WEEKLY_LIST_PAGE_SIZE,
	collectAllPages,
	toWeeklyRecords,
	weeklySlugRange,
	type WeeklyEntry,
	type WeeklySummaryRecord,
} from './weekly-list-core';
export type { WeeklySummaryRecord };

export const WEEKLY_LIST_TTL_SECONDS = 300;



function edgeCache(): Cache | null {
	const g = globalThis as unknown as { caches?: { default?: Cache } };
	return g.caches?.default ?? null;
}

// v2: list includes public-slug weeklies (v1 held edition-id slugs only).
const CACHE_KEY = 'https://ft-internal.invalid/__ft-weekly-list/v2';

async function fetchPage(where: Record<string, unknown>, cursor: string | undefined) {
	const { entries, error, nextCursor, hasMore } = (await getEmDashCollection('posts', {
		status: 'published',
		limit: WEEKLY_LIST_PAGE_SIZE,
		where,
		orderBy: { published_at: 'desc' },
		...(cursor ? { cursor } : {}),
	} as never)) as { entries: WeeklyEntry[]; error?: unknown; nextCursor?: string; hasMore?: boolean };
	if (error) throw error;
	return { entries, nextCursor: hasMore === false ? undefined : nextCursor };
}

/** Oldest → newest. Throws on query error (callers decide how to degrade). */
export async function getWeeklySummaries(): Promise<WeeklySummaryRecord[]> {
	const cache = edgeCache();
	if (cache) {
		try {
			const hit = await cache.match(new Request(CACHE_KEY));
			if (hit) return (await hit.json()) as WeeklySummaryRecord[];
		} catch (err) {
			console.warn('[weekly-list] cache match failed', String(err));
		}
	}
	// Two narrow queries instead of every published post (EmDash has no field projection):
	// edition-id slugs by prefix range, and posts with coverage_start set (every weekly has
	// it; public-slug weeklies need it to count). Each is paged to the end, so nothing past
	// a limit is dropped.
	const [byEditionId, byCoverage] = await Promise.all([
		collectAllPages((cursor) => fetchPage({ slug: weeklySlugRange() }, cursor)),
		collectAllPages((cursor) => fetchPage({ coverage_start: { gte: WEEKLY_COVERAGE_FLOOR } }, cursor)),
	]);
	for (const result of [byEditionId, byCoverage]) {
		if (result.truncated) {
			console.error('[weekly-list] page cap reached; weekly list incomplete', JSON.stringify({ pages: WEEKLY_LIST_MAX_PAGES, pageSize: WEEKLY_LIST_PAGE_SIZE }));
		}
	}
	const entries = [...byEditionId.entries, ...byCoverage.entries];
	const records = toWeeklyRecords(entries as Array<{ id: string; data: Record<string, unknown> }>);
	if (cache) {
		try {
			await cache.put(new Request(CACHE_KEY), new Response(JSON.stringify(records), {
				headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${WEEKLY_LIST_TTL_SECONDS}` },
			}));
		} catch (err) {
			console.warn('[weekly-list] cache put failed', String(err));
		}
	}
	return records;
}
