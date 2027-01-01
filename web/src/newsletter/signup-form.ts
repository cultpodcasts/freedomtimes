/** The signup form, as in the emdash-newsletter README. Nothing is ticked for the visitor. */
export function newsletterSignupFormResponse(): Response {
	const html =
		'<!doctype html><html lang="en"><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">' +
		'<title>Newsletter signup</title><style>:root{color-scheme:light dark}body{font-family:system-ui,sans-serif;' +
		'max-width:30rem;margin:4rem auto;padding:0 1rem}input,button{font:inherit}input[type=email]{width:100%;box-sizing:border-box;padding:.5rem}' +
		'button{padding:.5rem 1.5rem}</style></head><body><main><h1>Newsletter signup</h1>' +
		'<form method="post" action="/_emdash/api/plugins/emdash-newsletter/signup-form">' +
		'<p><label>Email <input type="email" name="email" required></label></p>' +
		'<p><label><input type="checkbox" name="newsletter" value="weekly" required> Email me the Weekly round-up</label></p>' +
		'<p><a href="/privacy-policy">Privacy Policy</a></p>' +
		'<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">' +
		'<button>Subscribe</button></form><p><a href="/">Back to the site</a></p></main></body></html>';
	return new Response(html, {
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			// "no-referrer" would make the browser send "Origin: null", which EmDash rejects.
			'referrer-policy': 'same-origin',
		},
	});
}
