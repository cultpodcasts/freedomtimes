/**
 * A Google sign-in that may not use the site still leaves an account record in Auth0. Delete it at
 * once unless the account holds a role or its email is on the staff invite list (#373).
 *
 * Every doubt keeps the record: no credential, an Auth0 or KV error, an unexpected answer.
 * Nothing here may log an email address or a user id.
 */
export type ManagementCredential = { domain: string; clientId: string; clientSecret: string };

export type RefusedSignInOutcome =
	| 'deleted'
	| 'kept-not-configured'
	| 'kept-not-google'
	| 'kept-has-role'
	| 'kept-invited'
	| 'kept-error';

/** The only connection `/auth/login` offers. */
const GOOGLE_SUBJECT_PREFIX = 'google-oauth2|';

export async function removeRefusedSignIn(input: {
	subject: string | undefined;
	credential: ManagementCredential | null;
	isInvited: (email: string) => Promise<boolean>;
	fetch?: typeof fetch;
}): Promise<{ outcome: RefusedSignInOutcome; error?: string }> {
	const { subject, credential, isInvited } = input;
	if (!credential) return { outcome: 'kept-not-configured' };
	if (!subject?.startsWith(GOOGLE_SUBJECT_PREFIX)) return { outcome: 'kept-not-google' };

	const request = input.fetch ?? fetch;
	const base = `https://${credential.domain}`;
	// `step` only: Auth0 error bodies and request URLs can identify the person.
	let step = 'token';
	const call = async (url: string, init: RequestInit): Promise<Response> => {
		const response = await request(url, { ...init, signal: AbortSignal.timeout(5000) });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return response;
	};

	try {
		const token = (await (
			await call(`${base}/oauth/token`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					grant_type: 'client_credentials',
					client_id: credential.clientId,
					client_secret: credential.clientSecret,
					audience: `${base}/api/v2/`,
				}),
			})
		).json()) as { access_token?: unknown };
		if (typeof token.access_token !== 'string') throw new Error('no access_token');

		const headers = { authorization: `Bearer ${token.access_token}` };
		const userUrl = `${base}/api/v2/users/${encodeURIComponent(subject)}`;

		// Ask Auth0 rather than trust the ID token: a missing claim must not delete staff.
		step = 'roles';
		const roles = (await (await call(`${userUrl}/roles`, { headers })).json()) as unknown;
		if (!Array.isArray(roles)) throw new Error('unexpected answer');
		if (roles.length > 0) return { outcome: 'kept-has-role' };

		step = 'user';
		const user = (await (await call(`${userUrl}?fields=email,email_verified`, { headers })).json()) as {
			email?: unknown;
			email_verified?: unknown;
		};

		step = 'invite-list';
		// An unverified address cannot claim an invitation.
		if (typeof user.email === 'string' && user.email_verified === true && (await isInvited(user.email))) {
			return { outcome: 'kept-invited' };
		}

		step = 'delete';
		await call(userUrl, { method: 'DELETE', headers });
		return { outcome: 'deleted' };
	} catch (error) {
		const reason = error instanceof Error && /^(HTTP \d+|no access_token|unexpected answer)$/.test(error.message)
			? error.message
			: error instanceof Error
				? error.name
				: 'error';
		return { outcome: 'kept-error', error: `${step}: ${reason}` };
	}
}
