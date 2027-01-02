/**
 * Published-post search. EmDash `search()` reads the FTS5 index (title and
 * body today; excerpt, lede, and subjects after the rebuild in
 * `web/docs/SEARCH.md`). A second query loads display fields for those ids
 * only, published and not deleted, without the body column.
 *
 * `getDb()` / `search()` follow `FT_CONTENT_BACKEND`, so D1 and Turso share
 * this path. Status is always `published`. Callers do not pass a status.
 */
import { InvalidCursorError, SearchUnavailableError, search } from 'emdash';
import { getDb } from 'emdash/runtime';
import { sql } from 'kysely';

import { isHiddenPost, NOTHING_HIDDEN, type HiddenPosts } from '../explicit-content';
import {
	SEARCH_DISPLAY_COLUMNS,
	SEARCH_PAGE_SIZE,
	mapSearchDisplayRow,
	orderPublishedHits,
	type SearchDisplayRow,
} from './query';

export type PublishedSearchResult = {
	hits: SearchDisplayRow[];
	nextCursor?: string;
	unavailable?: boolean;
	invalidCursor?: boolean;
};

/** Most result pages read to fill one page when posts are hidden (#371). */
const MAX_PAGES_PER_REQUEST = 5;

/**
 * One page of results without the `hidden` posts. A short page is topped up from the following
 * ones (whole pages, so the cursor skips nothing).
 */
export async function searchPublishedPosts(
	query: string,
	cursor?: string,
	hidden: HiddenPosts = NOTHING_HIDDEN,
): Promise<PublishedSearchResult> {
	let page = await searchPage(query, cursor, hidden);
	for (let read = 1; read < MAX_PAGES_PER_REQUEST && page.nextCursor && page.hits.length < SEARCH_PAGE_SIZE; read++) {
		if (hidden.ids.size === 0 && hidden.slugs.size === 0) break;
		const next = await searchPage(query, page.nextCursor, hidden);
		if (next.unavailable || next.invalidCursor) break;
		page = { hits: [...page.hits, ...next.hits], nextCursor: next.nextCursor };
	}
	return page;
}

async function searchPage(query: string, cursor: string | undefined, hidden: HiddenPosts): Promise<PublishedSearchResult> {
	let rankedIds: string[];
	let nextCursor: string | undefined;
	try {
		const result = await search(query, {
			collections: ['posts'],
			status: 'published',
			limit: SEARCH_PAGE_SIZE,
			cursor,
		});
		rankedIds = [];
		const seen = new Set<string>();
		for (const item of result.items) {
			if (item.collection !== 'posts' || !item.id || seen.has(item.id)) continue;
			seen.add(item.id);
			if (isHiddenPost(hidden, { id: item.id })) continue;
			rankedIds.push(item.id);
		}
		nextCursor = result.nextCursor;
	} catch (error) {
		if (error instanceof SearchUnavailableError) return { hits: [], unavailable: true };
		if (error instanceof InvalidCursorError) return { hits: [], invalidCursor: true };
		throw error;
	}

	if (rankedIds.length === 0) return { hits: [], nextCursor };

	const db = await getDb();
	const columns = sql.join(SEARCH_DISPLAY_COLUMNS.map((column) => sql.raw(`"${column}"`)));
	const ids = sql.join(rankedIds.map((id) => sql`${id}`));
	const loaded = await sql<Record<string, unknown>>`
		SELECT ${columns}
		FROM ec_posts
		WHERE deleted_at IS NULL
		AND status = ${'published'}
		AND id IN (${ids})
	`.execute(db);
	const rows: SearchDisplayRow[] = [];
	for (const row of loaded.rows) {
		const mapped = mapSearchDisplayRow(row);
		if (mapped) rows.push(mapped);
	}
	return { hits: orderPublishedHits(rankedIds, rows), nextCursor };
}
