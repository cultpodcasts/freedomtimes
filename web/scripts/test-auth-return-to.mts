import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	authLoginPathForNext,
	loginNextPathFromUrl,
	sanitizeReturnToPath,
} from '../src/lib/auth-return-to.ts';
import { resolveAuthLoginGet, resolvePostLoginLanding } from '../src/lib/root-route.ts';

describe('sanitizeReturnToPath', () => {
	it('keeps same-site admin paths and query strings', () => {
		assert.equal(sanitizeReturnToPath('/admin/analytics?range=1d'), '/admin/analytics?range=1d');
		assert.equal(
			sanitizeReturnToPath('/admin/analytics?range=1d&includeBots=1&path=/posts/example'),
			'/admin/analytics?range=1d&includeBots=1&path=/posts/example',
		);
		assert.equal(sanitizeReturnToPath('/admin/tips?status=new'), '/admin/tips?status=new');
		assert.equal(sanitizeReturnToPath('/admin/tips'), '/admin/tips');
		assert.equal(sanitizeReturnToPath('  /admin  '), '/admin');
	});

	it('rejects open redirects and login-loop targets', () => {
		assert.equal(sanitizeReturnToPath(null), null);
		assert.equal(sanitizeReturnToPath(''), null);
		assert.equal(sanitizeReturnToPath('https://evil.example/admin'), null);
		assert.equal(sanitizeReturnToPath('//evil.example/admin'), null);
		assert.equal(sanitizeReturnToPath('/\\evil.example'), null);
		assert.equal(sanitizeReturnToPath('/admin\\@evil.example'), null);
		assert.equal(sanitizeReturnToPath('/auth/login'), null);
		assert.equal(sanitizeReturnToPath('/auth/callback?code=1'), null);
		assert.equal(sanitizeReturnToPath('/auth'), null);
		assert.equal(sanitizeReturnToPath('/auth?x=1'), null);
		assert.equal(sanitizeReturnToPath('/auth#x'), null);
		assert.equal(sanitizeReturnToPath('/admin\n/analytics'), null);
		assert.equal(sanitizeReturnToPath('admin/analytics'), null);
		assert.equal(sanitizeReturnToPath('/%2F%2Fevil.example'), null);
		assert.equal(sanitizeReturnToPath('/admin/../auth/login'), null);
		assert.equal(sanitizeReturnToPath('/auth/?x=1'), null);
		assert.equal(sanitizeReturnToPath('/./auth'), null);
		assert.equal(sanitizeReturnToPath('/%61uth/login'), null);
		assert.equal(sanitizeReturnToPath('/%2e%2e/auth'), null);
		assert.equal(sanitizeReturnToPath('/%5Cevil.example'), null);
		assert.equal(sanitizeReturnToPath('/authors'), '/authors');
		assert.equal(sanitizeReturnToPath('/authx'), '/authx');
	});

	it('normalises dot-segments on otherwise safe paths', () => {
		assert.equal(
			sanitizeReturnToPath('/admin/../admin/analytics?range=1d'),
			'/admin/analytics?range=1d',
		);
	});
});

describe('loginNextPathFromUrl', () => {
	it('preserves /admin/analytics?range=1d across sign-in', () => {
		assert.equal(
			loginNextPathFromUrl({ pathname: '/admin/analytics', search: '?range=1d' }),
			'/admin/analytics?range=1d',
		);
		assert.equal(
			loginNextPathFromUrl(new URL('https://example.test/admin/analytics?range=1d')),
			'/admin/analytics?range=1d',
		);
	});

	it('falls back when the request URL is not a safe return target', () => {
		assert.equal(loginNextPathFromUrl({ pathname: '//evil.example', search: '' }, '/admin'), '/admin');
		assert.equal(loginNextPathFromUrl({ pathname: '/auth/login', search: '' }, '/admin'), '/admin');
	});
});

describe('authLoginPathForNext', () => {
	it('encodes the full path and query for /auth/login', () => {
		assert.equal(
			authLoginPathForNext('/admin/analytics?range=1d'),
			'/auth/login?next=%2Fadmin%2Fanalytics%3Frange%3D1d',
		);
	});

	it('does not put an open redirect into next=', () => {
		assert.equal(authLoginPathForNext('https://evil.example/'), '/auth/login?next=%2F');
	});
});

describe('post-login landing keeps the original admin URL', () => {
	it('returns a signed-in visitor to /admin/analytics?range=1d', () => {
		assert.deepEqual(
			resolveAuthLoginGet({
				siteAccess: 'public',
				hasEditorialSession: true, // pragma: allowlist secret
				nextPath: sanitizeReturnToPath('/admin/analytics?range=1d'),
			}),
			{ kind: 'redirect', location: '/admin/analytics?range=1d', status: 302 },
		);
		assert.equal(
			resolvePostLoginLanding({
				siteAccess: 'public',
				returnTo: sanitizeReturnToPath('/admin/analytics?range=1d'),
			}),
			'/admin/analytics?range=1d',
		);
	});
});
