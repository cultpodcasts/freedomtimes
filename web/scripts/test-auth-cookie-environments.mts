import './lib/register-cloudflare-workers.mjs';

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const { env: stubEnv } = (await import('./lib/cloudflare-workers-stub.mjs')) as unknown as { env: Record<string, string> };
const { authCookieNames, clearAuthCookies, getCookieDeleteOptionsForHost, setAuthCookies } = await import(
	'../src/lib/auth.ts'
);

type Site = 'public' | 'locked';

function useSite(site: Site) {
	Object.assign(stubEnv, { SITE_ACCESS_MODE: site, COOKIE_BASE_DOMAIN: 'freedomtimes.news' });
}

/** One parent-domain cookie jar, as both freedomtimes.news and staging.freedomtimes.news see it. */
function sharedJar() {
	const jar = new Map<string, string>();
	const cookies = {
		get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
		set: (name: string, value: string) => void jar.set(name, value),
		delete: (name: string) => void jar.delete(name),
	};
	return { jar, cookies: cookies as never };
}

function signIn(site: Site, cookies: never, who: string) {
	useSite(site);
	setAuthCookies(cookies, {
		idToken: `${who}-id`,
		accessToken: `${who}-access`,
		refreshToken: `${who}-refresh`,
		csrfToken: `${who}-csrf`,
		cookieDomain: '.freedomtimes.news',
	});
}

function signOut(site: Site, cookies: never) {
	useSite(site);
	clearAuthCookies(cookies, getCookieDeleteOptionsForHost('staging.freedomtimes.news'));
}

function session(site: Site, jar: Map<string, string>) {
	useSite(site);
	return Object.values(authCookieNames()).map((name) => jar.get(name));
}

const expected = (who: string) => [`${who}-id`, `${who}-access`, `${who}-csrf`, `${who}-refresh`];

describe('#332: production and staging sessions in one cookie jar', () => {
	it('keeps the production cookie names, so nobody is signed out there', () => {
		useSite('public');
		assert.deepEqual(Object.values(authCookieNames()), ['ft_session', 'ft_access_token', 'ft_csrf', 'ft_refresh']);
	});

	it('shares no name between the environments', () => {
		useSite('public');
		const production: string[] = Object.values(authCookieNames());
		useSite('locked');
		assert.equal(Object.values(authCookieNames()).some((name) => production.includes(name)), false);
	});

	it('signing in to one environment leaves the other signed in', () => {
		const { jar, cookies } = sharedJar();
		signIn('locked', cookies, 'staging');
		signIn('public', cookies, 'production');
		assert.deepEqual(session('locked', jar), expected('staging'));
		assert.deepEqual(session('public', jar), expected('production'));
	});

	it('signing out of one environment leaves the other signed in', () => {
		for (const [out, kept] of [['locked', 'public'], ['public', 'locked']] as const) {
			const { jar, cookies } = sharedJar();
			signIn('locked', cookies, 'locked');
			signIn('public', cookies, 'public');
			signOut(out, cookies);
			assert.deepEqual(session(out, jar), [undefined, undefined, undefined, undefined]);
			assert.deepEqual(session(kept, jar), expected(kept));
		}
	});

	it('no source file outside auth.ts hard-codes an auth cookie name in code', () => {
		const root = new URL('../src/', import.meta.url);
		const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
			.map((file) => file.replaceAll('\\', '/'))
			.filter((file) => /\.(ts|astro)$/.test(file) && file !== 'lib/auth.ts')
			.filter((file) =>
				/(get|set|delete|readCookie)\(\s*['"]ft_(session|access_token|csrf|refresh)/.test(
					readFileSync(new URL(file, root), 'utf8'),
				),
			);
		assert.deepEqual(offenders, []);
	});
});
