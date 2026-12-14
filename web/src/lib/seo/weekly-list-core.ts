/** Pure helpers for the weekly-summary list (unit tested; no emdash runtime import). */
import { readEmDashPublishedAt } from '../content/emdashTimestamps';
import { WEEKLY_SUMMARY_SLUG_PREFIX, isWeeklySummaryEntry, readIsoDate, sortWeeklies } from './article-seo';

export interface WeeklySummaryRecord {
	slug: string;
	title: string;
	/** Sort key: coverage_start (London date), else publishedAt. */
	sortDate: string;
	coverageStart: string | null;
	coverageEnd: string | null;
	publishedAt: string | null;
	excerpt: string | null;
}

export type WeeklyEntry = { id: string; data: Record<string, unknown> };

export const WEEKLY_LIST_PAGE_SIZE = 200;
export const WEEKLY_LIST_MAX_PAGES = 50;
/** Any real coverage date is after this (`coverage_start >= floor` means "is set"). */
export const WEEKLY_COVERAGE_FLOOR = '2000-01-01';

/** Slug range for the edition-id prefix ('.' is the next code point after '-'). */
export function weeklySlugRange(): { gte: string; lt: string } {
	const prefix = WEEKLY_SUMMARY_SLUG_PREFIX;
	const last = prefix.charCodeAt(prefix.length - 1);
	return { gte: prefix, lt: prefix.slice(0, -1) + String.fromCharCode(last + 1) };
}

/**
 * Follow `nextCursor` to the end. `truncated` is true only when `maxPages` ran out
 * with more pages left (callers log it as an error; nothing is dropped silently).
 */
export async function collectAllPages<T>(
	fetchPage: (cursor: string | undefined) => Promise<{ entries: T[]; nextCursor?: string }>,
	maxPages = WEEKLY_LIST_MAX_PAGES,
): Promise<{ entries: T[]; truncated: boolean }> {
	const entries: T[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < maxPages; page++) {
		const res = await fetchPage(cursor);
		entries.push(...res.entries);
		if (!res.nextCursor || res.entries.length === 0) return { entries, truncated: false };
		cursor = res.nextCursor;
	}
	return { entries, truncated: true };
}

/**
 * Keep only weeklies (edition-id slug, or public slug with both coverage dates; the shared
 * rule) and sort oldest → newest. Duplicate slugs (the two narrow queries overlap) are
 * dropped.
 */
export function toWeeklyRecords(entries: WeeklyEntry[]): WeeklySummaryRecord[] {
	const out: WeeklySummaryRecord[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const data = entry.data;
		const slug = typeof data.slug === 'string' && data.slug.length > 0 ? data.slug : entry.id;
		const coverageStart = readIsoDate(data.coverage_start);
		const coverageEnd = readIsoDate(data.coverage_end);
		if (!isWeeklySummaryEntry(slug, coverageStart, coverageEnd)) continue;
		if (seen.has(slug)) continue;
		seen.add(slug);
		const publishedAt = readEmDashPublishedAt(entry as never);
		out.push({
			slug,
			title: typeof data.title === 'string' && data.title.length > 0 ? data.title : slug,
			sortDate: coverageStart ?? publishedAt ?? '',
			coverageStart,
			coverageEnd,
			publishedAt,
			excerpt: typeof data.excerpt === 'string' ? data.excerpt : null,
		});
	}
	return sortWeeklies(out) as WeeklySummaryRecord[];
}

