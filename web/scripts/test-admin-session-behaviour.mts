import './lib/register-cloudflare-workers.mjs';

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { SignJWT } from 'jose';

const CLIENT_SECRET_BYTES = new TextEncoder().encode('test-client-secret-for-hs256-signing');
const CLIENT_SECRET = Buffer.from(CLIENT_SECRET_BYTES).toString('base64url');

const { env: stubEnv } = (await import('./lib/cloudflare-workers-stub.mjs')) as unknown as { env: Record<string, string> };
Object.assign(stubEnv, {
	AUTH0_DOMAIN: 'auth.example.test',
	AUTH0_CLIENT_ID: 'test-client',
	AUTH0_CLIENT_SECRET: CLIENT_SECRET,
	AUTH0_API_AUDIENCE: 'https://api.example.test',
	SITE_ACCESS_MODE: 'public',
	COOKIE_BASE_DOMAIN: '',
});

const { requireAdminDashboardSession } = await import('../src/lib/admin-dashboard-session.ts');
const { authorizeAdminApiRequest, requireAdminPageSession } = await import('../src/lib/admin-session.ts');
const { requireTipsSession } = await import('../src/lib/tips-session.ts');
const { refreshTokenCoalescer } = await import('../src/lib/auth-refresh-coalesce.ts');
const { tryRefreshAuthCookies } = await import('../src/lib/auth.ts');
const logoutRoute = await import('../src/pages/auth/logout.ts');

type CookieWrite = { name: string; value: string; deleted: boolean };

/** Minimal AstroCookies stand-in that records outgoing writes. */
function fakeCookies(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const writes: CookieWrite[] = [];
	return {
		writes,
		get(name: string) {
			const value = values.get(name);
			return value === undefined ? undefined : { value };
		},
		set(name: string, value: string) {
			values.set(name, value);
			writes.push({ name, value, deleted: false });
		},
		delete(name: string) {
			values.delete(name);
			writes.push({ name, value: '', deleted: true });
		},
	};
}

type FakeCookies = ReturnType<typeof fakeCookies>;

function pageContext(url: string, cookies: FakeCookies) {
	return {
		cookies: cookies as never,
		url: new URL(url),
		request: new Request(url),
		redirect: (path: string) => new Response(null, { status: 302, headers: { location: path } }),
	};
}

async function idToken(roles: string[] = ['admin']): Promise<string> {
	return new SignJWT({ roles })
		.setProtectedHeader({ alg: 'HS256' })
		.setIssuer('https://auth.example.test/')
		.setAudience('test-client')
		.setSubject('auth0|test')
		.setIssuedAt()
		.setExpirationTime('1h')
		.sign(CLIENT_SECRET_BYTES);
}

type Exchange = { refreshToken: string; gate?: Promise<void> } | { status: number };

/** Mock Auth0 /oauth/token: maps presented refresh token -> next refresh token (or an error). */
function mockAuth0(exchanges: Record<string, Exchange>) {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (_input: unknown, init?: { body?: URLSearchParams }) => {
		const presented = new URLSearchParams(init?.body).get('refresh_token') ?? '';
		calls.push(presented);
		const exchange = exchanges[presented];
		if (!exchange || 'status' in exchange) {
			return new Response(JSON.stringify({ error: 'invalid_grant' }), {
				status: exchange && 'status' in exchange ? exchange.status : 403,
			});
		}
		if (exchange.gate) {
			await exchange.gate;
		}
		return Response.json({
			id_token: await idToken(),
			access_token: 'access-' + exchange.refreshToken,
			refresh_token: exchange.refreshToken,
		});
	}) as typeof fetch;
	return {
		calls,
		restore() {
			globalThis.fetch = original;
		},
	};
}

function writtenRefresh(cookies: FakeCookies): string | undefined {
	return cookies.writes.find((w) => w.name === 'ft_refresh' && !w.deleted)?.value;
}

function deletedAny(cookies: FakeCookies): boolean {
	return cookies.writes.some((w) => w.deleted);
}

beforeEach(() => {
	refreshTokenCoalescer.reset();
});

describe('admin sign-in redirect target (behavioural)', () => {
	it('sends signed-out /admin/analytics?range=1d to login with the full path and query', async () => {
		const result = await requireAdminDashboardSession(
			pageContext('https://freedomtimes.news/admin/analytics?range=1d', fakeCookies()),
		);
		assert.ok(result instanceof Response);
		assert.equal(result.status, 302);
		assert.equal(result.headers.get('location'), '/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d');
	});

	it('keeps every analytics query parameter', async () => {
		const result = await requireAdminDashboardSession(
			pageContext(
				'https://freedomtimes.news/admin/analytics?range=1d&includeBots=1&path=/posts/example',
				fakeCookies(),
			),
		);
		assert.ok(result instanceof Response);
		assert.equal(
			result.headers.get('location'),
			'/auth/login?next=' + encodeURIComponent('/admin/analytics?range=1d&includeBots=1&path=/posts/example'),
		);
	});

	it('keeps /admin/tips?status=new', async () => {
		const result = await requireTipsSession(
			pageContext('https://freedomtimes.news/admin/tips?status=new', fakeCookies()),
		);
		assert.ok(result instanceof Response);
		assert.equal(result.headers.get('location'), '/auth/login?next=%2Fadmin%2Ftips%3Fstatus%3Dnew');
	});

	it('falls back to /admin for the bare dashboard path', async () => {
		const result = await requireAdminDashboardSession(
			pageContext('https://freedomtimes.news/admin', fakeCookies()),
		);
		assert.ok(result instanceof Response);
		assert.equal(result.headers.get('location'), '/auth/login?next=%2Fadmin');
	});
});

describe('failed silent refresh keeps cookies (behavioural)', () => {
	it('page gate redirects to login without deleting ft_* cookies when Auth0 rejects the refresh', async () => {
		const auth0 = mockAuth0({ RT_DEAD: { status: 403 } });
		try {
			const cookies = fakeCookies({ ft_refresh: 'RT_DEAD', ft_session: 'expired' });
			const result = await requireAdminDashboardSession(
				pageContext('https://freedomtimes.news/admin/analytics?range=1d', cookies),
			);
			assert.ok(result instanceof Response);
			assert.equal(result.headers.get('location'), '/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d');
			assert.deepEqual(auth0.calls, ['RT_DEAD']);
			assert.equal(deletedAny(cookies), false);
			assert.deepEqual(cookies.writes, []);
		} finally {
			auth0.restore();
		}
	});

	it('API gate returns 401 without deleting ft_* cookies when Auth0 rejects the refresh', async () => {
		const auth0 = mockAuth0({ RT_DEAD: { status: 403 } });
		try {
			const cookies = fakeCookies({ ft_refresh: 'RT_DEAD' });
			const url = new URL('https://freedomtimes.news/api/admin/analytics');
			const result = await authorizeAdminApiRequest({
				cookies: cookies as never,
				request: new Request(url),
				url,
				roleCheck: () => true,
				logPrefix: 'test',
			});
			assert.ok(result instanceof Response);
			assert.equal(result.status, 401);
			assert.equal(deletedAny(cookies), false);
		} finally {
			auth0.restore();
		}
	});

	it('requireAdminPageSession redirects an invalid session with ft_refresh without deleting cookies', async () => {
		const auth0 = mockAuth0({});
		try {
			const cookies = fakeCookies({ ft_session: 'not-a-jwt', ft_refresh: 'RT_UNKNOWN' });
			const result = await requireAdminPageSession({
				context: pageContext('https://freedomtimes.news/admin/outage-alerts', cookies),
				roleCheck: () => true,
				logPrefix: 'test',
			});
			assert.ok(result instanceof Response);
			assert.equal(result.headers.get('location'), '/auth/login?next=%2Fadmin%2Foutage-alerts');
			assert.equal(deletedAny(cookies), false);
		} finally {
			auth0.restore();
		}
	});
});

describe('rotating refresh cookie writes (behavioural)', () => {
	async function refresh(cookies: FakeCookies) {
		return tryRefreshAuthCookies({
			cookies: cookies as never,
			hostname: 'freedomtimes.news',
			requestId: 'test',
			logPrefix: 'test',
			roleCheck: () => true,
		});
	}

	it('concurrent requests with the same ft_refresh share one Auth0 exchange and both get the new token', async () => {
		const auth0 = mockAuth0({ RT1: { refreshToken: 'RT2' } });
		try {
			const a = fakeCookies({ ft_refresh: 'RT1' });
			const b = fakeCookies({ ft_refresh: 'RT1' });
			const [pa, pb] = await Promise.all([refresh(a), refresh(b)]);
			assert.ok(pa && pb);
			assert.deepEqual(auth0.calls, ['RT1']);
			assert.equal(writtenRefresh(a), 'RT2');
			assert.equal(writtenRefresh(b), 'RT2');
		} finally {
			auth0.restore();
		}
	});

	it('A/B/C ordering: a replay of RT1 answered by Auth0 leeway with RT2 does not overwrite RT3', async () => {
		// Auth0 reuse leeway: presenting the rotated RT1 again returns the same RT2.
		const auth0 = mockAuth0({ RT1: { refreshToken: 'RT2' }, RT2: { refreshToken: 'RT3' } });
		try {
			const a = fakeCookies({ ft_refresh: 'RT1' });
			assert.ok(await refresh(a));
			assert.equal(writtenRefresh(a), 'RT2');

			const c = fakeCookies({ ft_refresh: 'RT2' });
			assert.ok(await refresh(c));
			assert.equal(writtenRefresh(c), 'RT3');

			const b = fakeCookies({ ft_refresh: 'RT1' });
			assert.ok(await refresh(b));
			assert.deepEqual(auth0.calls, ['RT1', 'RT2', 'RT1']);
			assert.equal(b.writes.some((w) => w.name === 'ft_refresh'), false);
		} finally {
			auth0.restore();
		}
	});

	it('logout stops an in-flight refresh from signing the browser back in', async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const auth0 = mockAuth0({ RT1: { refreshToken: 'RT2', gate } });
		try {
			const inflightCookies = fakeCookies({ ft_refresh: 'RT1' });
			const pending = refresh(inflightCookies);

			const logoutCookies = fakeCookies({ ft_refresh: 'RT1' });
			const logoutResponse = await logoutRoute.GET({
				cookies: logoutCookies,
				url: new URL('https://freedomtimes.news/auth/logout'),
				redirect: (path: string) => new Response(null, { status: 302, headers: { location: path } }),
			} as never);
			assert.equal(logoutResponse.status, 302);
			assert.equal(logoutCookies.writes.some((w) => w.name === 'ft_refresh' && w.deleted), true);

			release();
			assert.equal(await pending, null);
			assert.equal(inflightCookies.writes.some((w) => !w.deleted), false);
		} finally {
			auth0.restore();
		}
	});

	it('logout stops a later refresh that still presents the rotated token of the logged-out session', async () => {
		const auth0 = mockAuth0({ RT1: { refreshToken: 'RT2' }, RT2: { refreshToken: 'RT3' } });
		try {
			assert.ok(await refresh(fakeCookies({ ft_refresh: 'RT1' })));
			await logoutRoute.GET({
				cookies: fakeCookies({ ft_refresh: 'RT2' }),
				url: new URL('https://freedomtimes.news/auth/logout'),
				redirect: (path: string) => new Response(null, { status: 302, headers: { location: path } }),
			} as never);

			// Another tab replays RT1 (leeway could make Auth0 accept it) ...
			const replayOld = fakeCookies({ ft_refresh: 'RT1' });
			assert.equal(await refresh(replayOld), null);
			assert.equal(replayOld.writes.some((w) => !w.deleted), false);

			// ... or still carries RT2, which Auth0 has not revoked.
			const replayCurrent = fakeCookies({ ft_refresh: 'RT2' });
			assert.equal(await refresh(replayCurrent), null);
			assert.equal(replayCurrent.writes.some((w) => !w.deleted), false);
		} finally {
			auth0.restore();
		}
	});
});

const { env: cfEnv } = (await import('./lib/cloudflare-workers-stub.mjs')) as unknown as { env: Record<string, string> };

type CookieJar = {
	store: Map<string, string>;
	deleted: string[];
	get: (name: string) => { value: string } | undefined;
	set: (name: string, value: string) => void;
	delete: (name: string) => void;
};

function cookieJar(initial: Record<string, string> = {}): CookieJar {
	const store = new Map(Object.entries(initial));
	const deleted: string[] = [];
	return {
		store,
		deleted,
		get(name: string) {
			const value = store.get(name);
			return value === undefined ? undefined : { value };
		},
		set(name: string, value: string) {
			store.set(name, value);
		},
		delete(name: string) {
			deleted.push(name);
			store.delete(name);
		},
	};
}

function fakeContext(path: string, cookies: CookieJar) {
	const url = new URL(path, 'https://example.test');
	return {
		cookies,
		url,
		request: new Request(url),
		redirect(next: string) {
			return new Response(null, { status: 302, headers: { Location: next } });
		},
	};
}

function setAuthEnv() {
	Object.assign(cfEnv, {
		AUTH0_DOMAIN: 'auth.example.test',
		AUTH0_CLIENT_ID: 'test-client',
		AUTH0_CLIENT_SECRET: CLIENT_SECRET,
		AUTH0_API_AUDIENCE: 'https://api.example.test',
		SITE_ACCESS_MODE: 'public',
		COOKIE_BASE_DOMAIN: '',
	});
}

describe('admin sign-in redirect behaviour (parallel review pass)', () => {
	it('sends signed-out /admin/analytics?range=1d back through login with the query string', async () => {
		setAuthEnv();
		const cookies = cookieJar();
		const result = await requireAdminDashboardSession(
			fakeContext('/admin/analytics?range=1d', cookies) as never,
		);
		assert.ok(result instanceof Response);
		assert.equal(result.status, 302);
		assert.equal(
			result.headers.get('Location'),
			'/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d',
		);
	});

	it('sends signed-out /admin/tips?status=new back through login with the query string', async () => {
		setAuthEnv();
		const cookies = cookieJar();
		const result = await requireTipsSession(fakeContext('/admin/tips?status=new', cookies) as never);
		assert.ok(result instanceof Response);
		assert.equal(
			result.headers.get('Location'),
			'/auth/login?next=%2Fadmin%2Ftips%3Fstatus%3Dnew',
		);
	});

	it('uses the live request URL even when a fallback loginNextPath is /admin', async () => {
		setAuthEnv();
		const cookies = cookieJar();
		const result = await requireAdminPageSession({
			context: fakeContext('/admin/analytics?range=1d', cookies) as never,
			roleCheck: () => true, // pragma: allowlist secret
			loginNextPath: '/admin',
			logPrefix: 'test-admin-session',
		});
		assert.ok(result instanceof Response);
		assert.equal(
			result.headers.get('Location'),
			'/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d',
		);
	});
});

describe('failed refresh cookie behaviour', () => {
	it('does not delete cookies when a presented ft_refresh fails to exchange', async () => {
		setAuthEnv();
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 403 })) as typeof fetch;

		try {
			const cookies = cookieJar({
				ft_session: 'expired-id-token',
				ft_refresh: 'refresh-token-1',
				ft_csrf: 'csrf',
				ft_access_token: 'access',
			});
			const result = await requireAdminDashboardSession(
				fakeContext('/admin/analytics?range=1d', cookies) as never,
			);
			assert.ok(result instanceof Response);
			assert.equal(
				result.headers.get('Location'),
				'/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d',
			);
			assert.deepEqual(cookies.deleted, []);
			assert.equal(cookies.store.get('ft_refresh'), 'refresh-token-1');
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('does not delete cookies on admin API 401 when ft_refresh was presented', async () => {
		setAuthEnv();
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 403 })) as typeof fetch;

		try {
			const cookies = cookieJar({ ft_refresh: 'refresh-token-1' });
			const url = new URL('https://example.test/api/admin/analytics?range=1d');
			const result = await authorizeAdminApiRequest({
				cookies: cookies as never,
				request: new Request(url),
				url,
				roleCheck: () => true, // pragma: allowlist secret
				logPrefix: 'test-admin-api',
			});
			assert.ok(result instanceof Response);
			assert.equal(result.status, 401);
			assert.deepEqual(cookies.deleted, []);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('clears cookies on signed-out admin access when no refresh cookie was sent', async () => {
		setAuthEnv();
		const cookies = cookieJar({ ft_session: 'stale' });
		const result = await requireAdminDashboardSession(
			fakeContext('/admin/analytics?range=1d', cookies) as never,
		);
		assert.ok(result instanceof Response);
		assert.ok(cookies.deleted.includes('ft_session'));
		assert.ok(cookies.deleted.includes('ft_refresh'));
	});
});
