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
	let path = pathname;
	// Each pass removes one level of percent-encoding; anything that does not decode stays as it is.
	for (let i = 0; i < 10; i += 1) {
		const next = path.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
		if (next === path) break;
		path = next;
	}
	path = `${path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase().replace(/\/$/, '')}/`;
	return ANONYMOUS_CONTENT_ROUTES.some((route) => path.startsWith(route.endsWith('/') ? route : `${route}/`));
}

/**
 * The refusal for an anonymous content read on a locked site, or null to carry on. Signed in means
 * any one of: an EmDash user already resolved, a Freedom Times session, or an EmDash session
 * (EmDash does not resolve it on every public route).
 */
export async function refuseAnonymousContentRead(params: {
	locked: boolean;
	pathname: string;
	hasEmDashUser: boolean;
	authorizeSiteSession: () => Promise<unknown>;
	hasEmDashSession: () => Promise<boolean>;
}): Promise<Response | null> {
	if (!params.locked || !isEmDashContentRoutePath(params.pathname) || params.hasEmDashUser) {
		return null;
	}
	const session = await params.authorizeSiteSession();
	if (!(session instanceof Response) || (await params.hasEmDashSession())) return null;
	return session;
}
