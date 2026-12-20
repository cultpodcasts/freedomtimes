import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { requireAdminDashboardSession } from '../src/lib/admin-dashboard-session.ts';
import { authorizeAdminApiRequest, requireAdminPageSession } from '../src/lib/admin-session.ts';
import { requireTipsSession } from '../src/lib/tips-session.ts';
import { env as cfEnv } from './lib/cloudflare-workers-stub.mjs';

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
		AUTH0_DOMAIN: 'example.auth0.test',
		AUTH0_CLIENT_ID: 'client-id',
		AUTH0_CLIENT_SECRET: 'client-secret',
		AUTH0_API_AUDIENCE: 'https://api.example.test',
		SITE_ACCESS_MODE: 'public',
	});
}

describe('admin sign-in redirect behaviour', () => {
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
