import './lib/register-cloudflare-workers.mjs';

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { inspect } from 'node:util';

import { SignJWT } from 'jose';

const CLIENT_SECRET_BYTES = new TextEncoder().encode('test-client-secret-for-hs256-signing');

const { env: stubEnv } = (await import('./lib/cloudflare-workers-stub.mjs')) as unknown as { env: Record<string, string> };
Object.assign(stubEnv, {
	AUTH0_DOMAIN: 'auth.example.test',
	AUTH0_CLIENT_ID: 'test-client',
	AUTH0_CLIENT_SECRET: Buffer.from(CLIENT_SECRET_BYTES).toString('base64url'),
	AUTH0_API_AUDIENCE: 'https://api.example.test',
	SITE_ACCESS_MODE: 'public',
	COOKIE_BASE_DOMAIN: '',
});

const { getStateCookieName, getReturnToCookieName } = await import('../src/lib/auth.ts');
const callbackRoute = await import('../src/pages/auth/callback.ts');

const PERSONAL = {
	sub: 'auth0|private-subject',
	email: 'private.person@example.test',
	name: 'Private Person',
};
const ACCESS_TOKEN = 'private-access-token';
const REFRESH_TOKEN = 'private-refresh-token';
const CODE = 'private-authorization-code';

const originalFetch = globalThis.fetch;
const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };

afterEach(() => {
	globalThis.fetch = originalFetch;
	Object.assign(console, originalConsole);
});

async function signIn(roles: string[]) {
	const idToken = await new SignJWT({ ...PERSONAL, roles })
		.setProtectedHeader({ alg: 'HS256' })
		.setIssuer('https://auth.example.test/')
		.setAudience('test-client')
		.setIssuedAt()
		.setExpirationTime('1h')
		.sign(CLIENT_SECRET_BYTES);

	globalThis.fetch = (async () =>
		Response.json({ id_token: idToken, access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN })) as typeof fetch;

	let logged = '';
	for (const level of ['log', 'info', 'warn', 'error'] as const) {
		console[level] = (...args: unknown[]) => {
			logged += `${args.map((arg) => inspect(arg, { depth: null })).join(' ')}\n`;
		};
	}

	const cookies = new Map([
		[getStateCookieName(), 'state-1'],
		[getReturnToCookieName(), '/search?q=private-search-term'],
	]);
	const url = new URL(`https://news.example.test/auth/callback?state=state-1&code=${CODE}`);
	const response = await callbackRoute.GET({
		url,
		request: new Request(url),
		cookies: {
			get: (name: string) => (cookies.has(name) ? { value: cookies.get(name) } : undefined),
			set: () => {},
			delete: () => {},
		},
		redirect: (path: string) => new Response(null, { status: 302, headers: { location: path } }),
	} as never);

	return { response, logged, idToken };
}

function assertNothingPersonal(logged: string, idToken: string) {
	const secrets = [...idToken.split('.'), ...Object.values(PERSONAL), ACCESS_TOKEN, REFRESH_TOKEN, CODE, 'private-search-term'];
	for (const secret of secrets) {
		assert.ok(!logged.includes(secret), `log output contains ${secret}`);
	}
}

describe('sign-in logs', () => {
	it('records no token or personal data when a visitor without a staff role is refused', async () => {
		const { response, logged, idToken } = await signIn([]);

		assert.equal(response.headers.get('location'), '/?denied=1');
		assert.match(logged, /missing required staff role claim/);
		assertNothingPersonal(logged, idToken);
	});

	it('records no token or personal data on a successful sign-in', async () => {
		const { logged, idToken } = await signIn(['admin']);

		assert.match(logged, /login successful/);
		assertNothingPersonal(logged, idToken);
	});
});
