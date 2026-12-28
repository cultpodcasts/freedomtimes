import type { authorizeEditorialApiRequest } from './editorial-session';

/**
 * Locked staging: no anonymous reads of content through EmDash's public API routes (#264). See
 * web/docs/STAGING_ACCESS.md.
 *
 * `/_emdash/*` bypasses the outer Auth0 wall, and EmDash serves some API routes to anyone. Most of
 * those are sign-in, OAuth and setup; the ones listed here return the site's content.
 * `scripts/test-content-read-guard.mts` fails when EmDash adds a public route nobody has classified.
 */

/** A trailing `/` means the whole subtree; without one, the route and anything below it. */
export const ANONYMOUS_CONTENT_ROUTES = ['/_emdash/api/search', '/_emdash/api/comments/'] as const;

/**
 * Deliberately wider than Astro's route match: encoding, repeated slashes, backslashes and case are
 * all folded, so no spelling slips past the check.
 */
export function isEmDashContentRoutePath(pathname: string): boolean {
	const path = `${foldPath(pathname).replace(/\/$/, '')}/`;
	return ANONYMOUS_CONTENT_ROUTES.some((route) => path.startsWith(route.endsWith('/') ? route : `${route}/`));
}

/** `/sitemap.xml` and every `/sitemap-*.xml`: they list post URLs and media keys. */
export function isSitemapXmlPath(pathname: string): boolean {
	return /^\/sitemap[^/]*\.xml\/?$/.test(foldPath(pathname));
}

function foldPath(pathname: string): string {
	let path = pathname;
	// Each pass removes one level of percent-encoding; anything that does not decode stays as it is.
	for (let i = 0; i < 10; i += 1) {
		const next = path.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
		if (next === path) break;
		path = next;
	}
	return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
}

/**
 * The refusal for an anonymous content read on a locked site, or null to carry on. Signed in means
 * any one of: an EmDash user already resolved, an active EmDash session (EmDash does not resolve it
 * on every public route), or a Freedom Times session. The site session is read last because reading
 * it can clear the site's cookies.
 */
export async function refuseAnonymousContentRead(params: {
	locked: boolean;
	pathname: string;
	hasEmDashUser: boolean;
	authorizeSiteSession: () => ReturnType<typeof authorizeEditorialApiRequest>;
	hasEmDashSession: () => Promise<boolean>;
}): Promise<Response | null> {
	if (!params.locked || !isEmDashContentRoutePath(params.pathname) || params.hasEmDashUser) {
		return null;
	}
	if (await params.hasEmDashSession()) return null;
	const session = await params.authorizeSiteSession();
	return session instanceof Response ? session : null;
}

/** As EmDash's `resolveSessionUser`: a stalled session read on Workers must not be awaited forever. */
export const SESSION_READ_TIMEOUT_MS = 3_000;

/**
 * Whether the EmDash session belongs to a user who still exists and is not disabled. Any failure or a
 * slow session read answers false.
 */
export async function hasActiveEmDashSession(params: {
	readSessionUser: () => Promise<{ id?: string } | undefined> | undefined;
	findUser: (id: string) => Promise<{ disabled?: unknown } | undefined>;
	waitUntil: (task: Promise<unknown>) => void;
	timeoutMs?: number;
}): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const read = Promise.resolve(params.readSessionUser()).catch(() => undefined);
		// Let the read finish even if this request does not, so it cannot stall later ones.
		params.waitUntil(read);
		const timeout = new Promise<undefined>((resolve) => {
			timer = setTimeout(resolve, params.timeoutMs ?? SESSION_READ_TIMEOUT_MS, undefined);
		});
		const id = (await Promise.race([read, timeout]))?.id;
		if (!id) return false;
		const user = await params.findUser(id);
		return Boolean(user) && !user!.disabled;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}
