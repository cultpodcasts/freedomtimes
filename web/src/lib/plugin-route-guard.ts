/**
 * Locked staging: no anonymous EmDash plugin routes (#256). See web/docs/STAGING_ACCESS.md.
 *
 * `/_emdash/*` bypasses the outer Auth0 wall, and a plugin may declare a route `public: true`
 * (signup, unsubscribe, provider webhooks), which EmDash serves to anyone.
 */

const PLUGIN_ROUTES_ROOT = '/_emdash/api/plugins';

/**
 * Deliberately wider than Astro's route match (which is case-sensitive and keeps `%2F`): encoding,
 * repeated slashes, backslashes and case are all folded, so no spelling slips past the check.
 */
export function isEmDashPluginRoutePath(pathname: string): boolean {
	let path = pathname;
	// Each pass removes one level of percent-encoding; anything that does not decode stays as it is.
	for (let i = 0; i < 10; i += 1) {
		const next = path.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
		if (next === path) break;
		path = next;
	}
	path = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
	return path === PLUGIN_ROUTES_ROOT || path.startsWith(`${PLUGIN_ROUTES_ROOT}/`);
}

/**
 * The refusal for an anonymous plugin-route request on a locked site, or null to carry on.
 * `hasEmDashUser` covers the EmDash admin session and API/OAuth bearer tokens (EmDash's auth
 * middleware runs before the site's). Otherwise a Freedom Times session is required.
 */
export async function refuseAnonymousPluginRequest(params: {
	locked: boolean;
	pathname: string;
	hasEmDashUser: boolean;
	authorizeSiteSession: () => Promise<unknown>;
}): Promise<Response | null> {
	if (!params.locked || !isEmDashPluginRoutePath(params.pathname) || params.hasEmDashUser) {
		return null;
	}
	const session = await params.authorizeSiteSession();
	return session instanceof Response ? session : null;
}
