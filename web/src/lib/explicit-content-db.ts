/** The posts to leave out for this request (#371). The website never queries. */
import { getDb } from 'emdash/runtime';
import { sql } from 'kysely';

import { hidesExplicit, NOTHING_HIDDEN, readExplicitPosts, type HiddenPosts } from './explicit-content';

export async function hiddenPostsFor(request: Request): Promise<HiddenPosts> {
	if (!hidesExplicit(request.headers)) return NOTHING_HIDDEN;
	return loadExplicitPosts();
}

export async function loadExplicitPosts(): Promise<HiddenPosts> {
	return readExplicitPosts(async () => {
		const db = await getDb();
		const result = await sql<Record<string, unknown>>`
			SELECT id, slug FROM ec_posts WHERE deleted_at IS NULL AND explicit = 1
		`.execute(db);
		return result.rows;
	});
}
