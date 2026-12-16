/**
 * Retired reader routes (#214): the `archives` section was removed, so `/archives` and everything
 * below it answer 410 Gone (the strongest de-index signal; no redirect). Only the public site
 * answers it: on locked staging the auth wall must answer first, so callers pass `locked`.
 *
 * The response is never stored by the page cache (`isStorableResponse` only stores 200) and
 * is explicitly `no-store`, `noindex`, with no CMS or site links.
 */
export function isRemovedArchivesPath(pathname: string): boolean {
	return pathname === '/archives' || pathname.startsWith('/archives/');
}

const BODY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Removed</title></head><body><h1>This section has been removed</h1><p>The archives are no longer published.</p></body></html>`;

/** The 410 response for a retired path, or `null` when the request is not one (or the site is locked). */
export function resolveRemovedRouteResponse(input: { method: string; pathname: string; locked: boolean }): Response | null {
	if (input.locked || !isRemovedArchivesPath(input.pathname)) return null;
	if (input.method !== 'GET' && input.method !== 'HEAD') return null;
	return new Response(input.method === 'HEAD' ? null : BODY, {
		status: 410,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'x-robots-tag': 'noindex',
		},
	});
}
