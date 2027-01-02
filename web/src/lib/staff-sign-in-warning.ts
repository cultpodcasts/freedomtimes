/**
 * `GET /auth/login` first answers with this page (#373): sign-in is for site staff and gives
 * readers nothing. Auth0 creates an account record as soon as a Google sign-in completes, so the
 * way back has to come before the visitor is sent there. A complete Response, like the locked
 * staging wall, with the native shell bridge so "Continue" opens the system browser in the app.
 */
import { sanitizeReturnToPath } from './auth-return-to';
import { SECURE_ACCESS_WALL_NATIVE_BRIDGE_SCRIPT } from './secure-access-wall';

/** Query parameter set by the "Continue" link; without it no Auth0 sign-in starts. */
export const STAFF_SIGN_IN_PARAM = 'staff';

export function isStaffSignInConfirmed(url: URL): boolean {
	return url.searchParams.get(STAFF_SIGN_IN_PARAM) === '1';
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export function renderStaffSignInWarningHtml(input: { next?: string | null; native?: boolean }): string {
	const next = sanitizeReturnToPath(input.next);
	const query = new URLSearchParams({ [STAFF_SIGN_IN_PARAM]: '1' });
	if (input.native) query.set('native', '1');
	if (next) query.set('next', next);
	// Going back to a staff-only page would only ask for sign-in again.
	const back = next && !/^\/(admin|_emdash|signed-in)(?=$|[/?#])/.test(next) ? next : '/';

	return `<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1.0" />
		<meta name="robots" content="noindex,nofollow" />
		<title>Staff sign-in</title>
		${SECURE_ACCESS_WALL_NATIVE_BRIDGE_SCRIPT}
		<style>
			body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #ffffff; color: #111111; font-family: Inter, system-ui, sans-serif; }
			main { max-width: 26rem; padding: 2rem; text-align: center; }
			h1 { font-size: 1.4rem; }
			p { color: #444444; line-height: 1.5; }
			a { display: block; margin-top: 1rem; padding: 0.9rem 1.5rem; border: 2px solid #111111; border-radius: 4px; color: #111111; font-weight: 700; text-decoration: none; }
			a.back { background: #111111; color: #ffffff; }
		</style>
	</head>
	<body>
		<main>
			<h1>Sign-in is for site staff only</h1>
			<p>It is for the editors and administrators who run Freedom Times. It offers readers nothing: you do not need an account to read or to use the app.</p>
			<p>If you are not staff, go back now and no account will be created.</p>
			<a class="back" href="${escapeAttribute(back)}">Go back</a>
			<a href="${escapeAttribute(`/auth/login?${query}`)}">I am staff: continue with Google</a>
		</main>
	</body>
</html>
`;
}

export function staffSignInWarningResponse(input: { next?: string | null; native?: boolean }): Response {
	return new Response(renderStaffSignInWarningHtml(input), {
		status: 200,
		headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
	});
}
