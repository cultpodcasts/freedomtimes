/**
 * `Referrer-Policy: strict-origin` on every response the Worker makes (#376).
 *
 * Invocation logs keep request headers, and `redact_query_string` does not apply to them. A page
 * whose own URL holds a token or a return-to (`/?next=`, `?token=`, `?unsubscribe=`, magic links)
 * would send it as `Referer` on the next request. With this policy the browser sends the origin only.
 * Site-wide because token URLs come from several places (the login wall, plugin pages, EmDash) and
 * nothing here needs the full same-origin referrer.
 *
 * EmDash sets its own `strict-origin-when-cross-origin` only when the header is absent, and that is
 * already on the response when the outer middleware sees it, so this overwrites it.
 */
export const REFERRER_POLICY = 'strict-origin';

/** Astro keeps cookies set with `context.cookies` on the response object under this key. */
const ASTRO_COOKIES = Symbol.for('astro.cookies');

export function withOriginOnlyReferrer(response: Response): Response {
	// `no-referrer` (EmDash plugin routes) is stricter: leave it.
	if (response.headers.get('Referrer-Policy') === 'no-referrer') return response;
	try {
		response.headers.set('Referrer-Policy', REFERRER_POLICY);
		return response;
	} catch {
		// Immutable headers (`Response.redirect`, a Cache API hit): copy.
		const copy = new Response(response.body, response);
		copy.headers.set('Referrer-Policy', REFERRER_POLICY);
		const cookies = Reflect.get(response, ASTRO_COOKIES);
		if (cookies) Reflect.set(copy, ASTRO_COOKIES, cookies);
		return copy;
	}
}
