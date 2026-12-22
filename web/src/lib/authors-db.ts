/**
 * Published posts for the author page (#221).
 *
 * Freedom Times has one byline, so the list is every published, non-deleted post with a
 * slug, newest first (the homepage order). noindex posts are left out, as on subject pages.
 * Only slug, title and published date are selected; the body is never read.
 */
import { getDb } from 'emdash/runtime';
import { sql } from 'kysely';

import type { AuthorPost } from './authors';

function iso(value: unknown): string | null {
	if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
	if (typeof value === 'number') return new Date(value).toISOString();
	if (typeof value !== 'string' || !value.trim()) return null;
	let s = value.trim();
	if (s.includes(' ') && !s.includes('T')) s = s.replace(' ', 'T');
	if (!/([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(s) && /T\d{2}:/.test(s)) s += 'Z';
	const t = Date.parse(s);
	return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** FROM/JOIN/WHERE shared by the author post list and the sitemap's existence check. */
function authorPostsFrom() {
	return sql`
		FROM ${sql.ref('ec_posts')} AS c
		LEFT JOIN ${sql.ref('_emdash_seo')} AS s
			ON ${sql.ref('s.collection')} = ${'posts'}
			AND ${sql.ref('s.content_id')} = ${sql.ref('c.id')}
		WHERE ${sql.ref('c.status')} = ${'published'}
		AND ${sql.ref('c.deleted_at')} IS NULL
		AND ${sql.ref('c.slug')} IS NOT NULL
		AND TRIM(${sql.ref('c.slug')}) <> ''
		AND (${sql.ref('s.seo_no_index')} IS NULL OR ${sql.ref('s.seo_no_index')} = 0)
		AND ${sql.ref('c.title')} IS NOT NULL
		AND TRIM(${sql.ref('c.title')}) <> ''`;
}

/**
 * True when at least one post the author page would list exists. Used by
 * `/sitemap-site-pages.xml` so it does not load every author post just to decide whether to
 * list the author page. Same filter as `loadAuthorPosts()`, including a non-empty title, so
 * the sitemap never lists an author page that would say "No published articles yet".
 */
export async function hasAuthorPosts(): Promise<boolean> {
	const db = await getDb();
	const result = await sql<{ one: number }>`SELECT 1 AS one ${authorPostsFrom()} LIMIT 1`.execute(db);
	return result.rows.length > 0;
}

export async function loadAuthorPosts(): Promise<AuthorPost[]> {
	const db = await getDb();
	const result = await sql<Record<string, unknown>>`
		SELECT c.slug, c.title, c.published_at
		${authorPostsFrom()}
		ORDER BY ${sql.ref('c.published_at')} DESC, ${sql.ref('c.updated_at')} DESC, ${sql.ref('c.id')} DESC
	`.execute(db);
	const posts: AuthorPost[] = [];
	for (const row of result.rows) {
		const slug = typeof row.slug === 'string' ? row.slug.trim() : '';
		const title = typeof row.title === 'string' ? row.title.trim() : '';
		if (!slug || !title) continue;
		posts.push({ slug, title, publishedAt: iso(row.published_at) });
	}
	return posts;
}
