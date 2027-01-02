/**
 * Explicit posts are hidden by default in the store app until the reader says they are 18 or over
 * (#371). Their own statement, not proof; nobody is blocked from the app. The website is not covered.
 *
 * A post is explicit when its `explicit` field is on. The filtering is done on the server, where
 * each list is produced. The page cache never serves or stores a page for the app
 * (page-cache-policy.ts).
 */

/** Appended to the WebView user agent by the Android and iOS shells (capacitor.config.ts). */
export const STORE_APP_UA_MARKER = 'FreedomTimesCapacitorApp';
export const SHOW_EXPLICIT_COOKIE = 'ft_show_explicit';
export const SHOW_EXPLICIT_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const hasCookie = (header: string | null, name: string) =>
	(header ?? '').split(';').some((part) => part.trim() === `${name}=1`);

export function isStoreAppUserAgent(userAgent: string | null | undefined): boolean {
	return Boolean(userAgent?.includes(STORE_APP_UA_MARKER));
}

export function hasOptedInToExplicit(headers: Headers): boolean {
	return hasCookie(headers.get('cookie'), SHOW_EXPLICIT_COOKIE);
}

/** True when this request is from the store app and the reader has not opted in. */
export function hidesExplicit(headers: Headers): boolean {
	const app = isStoreAppUserAgent(headers.get('user-agent')) || hasCookie(headers.get('cookie'), 'ft_native_app');
	return app && !hasOptedInToExplicit(headers);
}

/** The posts a request must not be shown, by database id and by slug. */
export type HiddenPosts = { ids: ReadonlySet<string>; slugs: ReadonlySet<string> };

export const NOTHING_HIDDEN: HiddenPosts = { ids: new Set(), slugs: new Set() };

export function isHiddenPost(hidden: HiddenPosts, post: { id?: unknown; slug?: unknown }): boolean {
	return (
		(typeof post.slug === 'string' && hidden.slugs.has(post.slug)) ||
		(typeof post.id === 'string' && hidden.ids.has(post.id))
	);
}

/** An EmDash collection entry: `id` is the slug (or the database id), `data.id` the database id. */
export function isHiddenEntry(hidden: HiddenPosts, entry: { id: string; data: unknown }): boolean {
	const data = (entry.data ?? {}) as { id?: unknown; slug?: unknown };
	return (
		isHiddenPost(hidden, { id: data.id, slug: data.slug }) ||
		isHiddenPost(hidden, { id: entry.id, slug: entry.id })
	);
}

/**
 * Read the flagged posts. Until the `explicit` field is created on `posts` there is no column, so
 * nothing is flagged. Any other failure throws: better an error page than a flagged post shown.
 */
export async function readExplicitPosts(
	query: () => Promise<readonly Record<string, unknown>[]>,
): Promise<HiddenPosts> {
	let rows: readonly Record<string, unknown>[];
	try {
		rows = await query();
	} catch (error) {
		if (/no such column: "?explicit\b/i.test(error instanceof Error ? error.message : String(error))) {
			return NOTHING_HIDDEN;
		}
		throw error;
	}
	const text = (value: unknown) => (typeof value === 'string' && value ? [value] : []);
	return {
		ids: new Set(rows.flatMap((row) => text(row.id))),
		slugs: new Set(rows.flatMap((row) => text(row.slug))),
	};
}
