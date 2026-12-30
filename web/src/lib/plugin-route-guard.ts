/**
 * Locked staging: no anonymous EmDash plugin routes (#256). See web/docs/STAGING_ACCESS.md.
 *
 * `/_emdash/*` bypasses the outer Auth0 wall, and a plugin may declare a route `public: true`
 * (signup, unsubscribe, provider webhooks), which EmDash serves to anyone.
 *
 * One exception, only while an admin has it switched on (#295): Amazon SNS posting bounce and complaint
 * reports, which the route authenticates by SNS signature and topic ARN.
 */

const PLUGIN_ROUTES_ROOT = '/_emdash/api/plugins';
const SES_REPORTS_PATH = `${PLUGIN_ROUTES_ROOT}/emdash-newsletter/email-events`;
const SES_REPORTS_QUERY = '?transport=ses';

/**
 * Exactly `POST <path>?transport=ses`, compared as sent: no case, encoding, slash or parameter variants.
 * Both the path the site routed and the request's own URL must match.
 */
export function isSesReportRequest(request: { method: string; url: string }, pathname: string): boolean {
	if (request.method !== 'POST' || pathname !== SES_REPORTS_PATH) return false;
	// The raw text, not a parsed URL, which would rewrite dot segments and backslashes.
	const afterOrigin = request.url.replace(/^https?:\/\/[^/?#\\]*/i, '');
	return afterOrigin === `${SES_REPORTS_PATH}${SES_REPORTS_QUERY}`;
}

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
 * middleware runs before the site's). Otherwise a Freedom Times session is required, except for an SES
 * report while the testing switch is on. A switch that cannot be read is off.
 */
export async function refuseAnonymousPluginRequest(params: {
	locked: boolean;
	pathname: string;
	request: { method: string; url: string };
	isSesReportsSwitchOn: () => Promise<boolean>;
	hasEmDashUser: boolean;
	authorizeSiteSession: () => Promise<unknown>;
}): Promise<Response | null> {
	if (!params.locked || !isEmDashPluginRoutePath(params.pathname) || params.hasEmDashUser) {
		return null;
	}
	if (isSesReportRequest(params.request, params.pathname)) {
		const open = await params.isSesReportsSwitchOn().catch(() => false);
		if (open === true) return null;
	}
	const session = await params.authorizeSiteSession();
	return session instanceof Response ? session : null;
}
