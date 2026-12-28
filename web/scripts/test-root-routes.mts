import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	PRODUCTION_PUBLIC_HOSTNAMES,
	STAGING_HOSTNAME,
} from '../src/lib/homepage-host.ts';
import {
	editorialHomePath,
	hasRefreshableAuthCookies,
	resolveAuthLoginGet,
	resolveHomepageGet,
	resolveLoginWallGet,
	resolvePostLoginLanding,
	resolveRootGet,
	siteAccessFromMode,
	type SiteAccess,
} from '../src/lib/root-route.ts';
import { loginWallPathForUrl } from '../src/lib/auth-return-to.ts';
import { renderSecureAccessWallHtml } from '../src/lib/secure-access-wall.ts';

const PRODUCTION_APEX = [...PRODUCTION_PUBLIC_HOSTNAMES].find((host) => !host.startsWith('www.'))!;
const PRODUCTION_WWW = [...PRODUCTION_PUBLIC_HOSTNAMES].find((host) => host.startsWith('www.'))!;

describe('siteAccessFromMode / editorialHomePath', () => {
	it('treats anything other than public as locked (staging default)', () => {
		assert.equal(siteAccessFromMode('public'), 'public');
		assert.equal(siteAccessFromMode('PUBLIC'), 'public');
		assert.equal(siteAccessFromMode('locked'), 'locked');
		assert.equal(siteAccessFromMode(''), 'locked');
		assert.equal(siteAccessFromMode(undefined), 'locked');
	});

	it('puts the newsroom on /homepage when locked and / when public', () => {
		assert.equal(editorialHomePath('locked'), '/homepage');
		assert.equal(editorialHomePath('public'), '/');
	});
});

describe('GET / (root)', () => {
	it('staging locked: anonymous visitors get the Secure Access wall', () => {
		assert.deepEqual(resolveRootGet({ siteAccess: 'locked', hasEditorialSession: false }), {
			kind: 'login-wall',
		});
	});

	it('staging locked: a live session 302s to /homepage (do not show the wall)', () => {
		assert.deepEqual(resolveRootGet({ siteAccess: 'locked', hasEditorialSession: true }), {
			kind: 'redirect',
			location: '/homepage',
			status: 302,
		});
	});

	it('production public: / always renders the newsroom, signed in or not', () => {
		for (const hasEditorialSession of [false, true]) {
			assert.deepEqual(
				resolveRootGet({ siteAccess: 'public', hasEditorialSession }),
				{ kind: 'render-newsroom' },
				`hasEditorialSession=${hasEditorialSession}`,
			);
		}
	});

	it('production public: / never becomes the login wall or a /homepage bounce', () => {
		const signedIn = resolveRootGet({ siteAccess: 'public', hasEditorialSession: true });
		const anonymous = resolveRootGet({ siteAccess: 'public', hasEditorialSession: false });
		assert.notEqual(signedIn.kind, 'login-wall');
		assert.notEqual(anonymous.kind, 'login-wall');
		assert.notEqual(signedIn.kind, 'redirect');
		assert.notEqual(anonymous.kind, 'redirect');
	});
});

describe('GET /homepage', () => {
	const lockedStaging = {
		siteAccess: 'locked' as SiteAccess,
		hostname: STAGING_HOSTNAME,
	};
	const publicApex = {
		siteAccess: 'public' as SiteAccess,
		hostname: PRODUCTION_APEX,
	};

	it('staging locked: no auth cookies 302s to / (wall lives only on /)', () => {
		assert.deepEqual(resolveHomepageGet({ ...lockedStaging }), {
			kind: 'redirect',
			location: '/',
			status: 302,
		});
		assert.deepEqual(
			resolveHomepageGet({ ...lockedStaging, sessionCookie: '', refreshCookie: '  ' }),
			{ kind: 'redirect', location: '/', status: 302 },
		);
	});

	it('staging locked: ft_session or ft_refresh alone is enough to attempt the session (stay signed in)', () => {
		assert.deepEqual(
			resolveHomepageGet({ ...lockedStaging, sessionCookie: 'id-token' }),
			{ kind: 'require-session' },
		);
		assert.deepEqual(
			resolveHomepageGet({ ...lockedStaging, refreshCookie: 'refresh-token' }),
			{ kind: 'require-session' },
		);
		assert.deepEqual(
			resolveHomepageGet({
				...lockedStaging,
				sessionCookie: 'id-token',
				refreshCookie: 'refresh-token',
			}),
			{ kind: 'require-session' },
		);
	});

	it('staging host never 301s /homepage to / (even if SITE_ACCESS_MODE is public)', () => {
		assert.deepEqual(
			resolveHomepageGet({
				siteAccess: 'public',
				hostname: STAGING_HOSTNAME,
				sessionCookie: 'id-token',
			}),
			{ kind: 'render-newsroom' },
		);
		assert.notEqual(
			resolveHomepageGet({
				siteAccess: 'locked',
				hostname: STAGING_HOSTNAME,
				sessionCookie: 'id-token',
			}).kind,
			'redirect',
		);
		const anonymous = resolveHomepageGet({ siteAccess: 'locked', hostname: STAGING_HOSTNAME });
		assert.equal(anonymous.kind, 'redirect');
		if (anonymous.kind === 'redirect') {
			assert.equal(anonymous.status, 302);
			assert.equal(anonymous.location, '/');
		}
	});

	it('production apex and www: /homepage 301s to same-host / for every cookie state', () => {
		for (const hostname of [PRODUCTION_APEX, PRODUCTION_WWW]) {
			for (const cookies of [
				{},
				{ sessionCookie: 'id-token' },
				{ refreshCookie: 'refresh-token' },
				{ sessionCookie: 'id-token', refreshCookie: 'refresh-token' },
			]) {
				assert.deepEqual(
					resolveHomepageGet({ siteAccess: 'public', hostname, ...cookies }),
					{ kind: 'redirect', location: '/', status: 301 },
					`${hostname} ${JSON.stringify(cookies)}`,
				);
			}
		}
	});

	it('production /homepage redirect is 301 to / — never to staging and never 302 to /homepage', () => {
		const action = resolveHomepageGet(publicApex);
		assert.equal(action.kind, 'redirect');
		if (action.kind === 'redirect') {
			assert.equal(action.location, '/');
			assert.equal(action.status, 301);
		}
	});

	it('public non-staging worker (localhost smoke test) also 301s /homepage to /', () => {
		assert.deepEqual(
			resolveHomepageGet({ siteAccess: 'public', hostname: 'localhost' }),
			{ kind: 'redirect', location: '/', status: 301 },
		);
	});
});

describe('GET /auth/login', () => {
	it('staging: already signed in skips authorize and goes to /homepage', () => {
		assert.deepEqual(
			resolveAuthLoginGet({ siteAccess: 'locked', hasEditorialSession: true }),
			{ kind: 'redirect', location: '/homepage', status: 302 },
		);
	});

	it('production: already signed in skips authorize and goes to /', () => {
		assert.deepEqual(
			resolveAuthLoginGet({ siteAccess: 'public', hasEditorialSession: true }),
			{ kind: 'redirect', location: '/', status: 302 },
		);
	});

	it('honors a sanitized ?next= when already signed in', () => {
		assert.deepEqual(
			resolveAuthLoginGet({
				siteAccess: 'locked',
				hasEditorialSession: true,
				nextPath: '/admin',
			}),
			{ kind: 'redirect', location: '/admin', status: 302 },
		);
		assert.deepEqual(
			resolveAuthLoginGet({
				siteAccess: 'public',
				hasEditorialSession: true, // pragma: allowlist secret
				nextPath: '/admin/analytics?range=1d',
			}),
			{ kind: 'redirect', location: '/admin/analytics?range=1d', status: 302 },
		);
	});

	it('anonymous visitors start Auth0 authorize on both access modes', () => {
		assert.deepEqual(resolveAuthLoginGet({ siteAccess: 'locked', hasEditorialSession: false }), {
			kind: 'authorize',
		});
		assert.deepEqual(resolveAuthLoginGet({ siteAccess: 'public', hasEditorialSession: false }), {
			kind: 'authorize',
		});
	});
});

describe('GET /login-wall', () => {
	it('is only a real page on locked staging; public workers 404 it', () => {
		assert.equal(resolveLoginWallGet('locked'), 'render-wall');
		assert.equal(resolveLoginWallGet('public'), 'not-found');
	});
});

describe('post-login landing', () => {
	it('defaults to editorial home for the access mode', () => {
		assert.equal(resolvePostLoginLanding({ siteAccess: 'locked' }), '/homepage');
		assert.equal(resolvePostLoginLanding({ siteAccess: 'public' }), '/');
	});

	it('uses a sanitized returnTo when present', () => {
		assert.equal(
			resolvePostLoginLanding({ siteAccess: 'locked', returnTo: '/admin/tips' }),
			'/admin/tips',
		);
		assert.equal(resolvePostLoginLanding({ siteAccess: 'public', returnTo: '/signed-in' }), '/signed-in');
	});
});

describe('secure access wall document', () => {
	it('is a complete HTML document with Inter and centered body, not newsroom CSS', () => {
		const html = renderSecureAccessWallHtml(false);
		assert.match(html, /<!doctype html>/i);
		assert.match(html, /Secure Access/);
		assert.match(html, /place-items:\s*center/);
		assert.match(html, /font-family:\s*'Inter'/);
		assert.doesNotMatch(html, /Access denied/);
		assert.doesNotMatch(html, /Source Serif/);
		assert.doesNotMatch(html, /front-grid/);
		assert.match(renderSecureAccessWallHtml(true), /Access denied/);
	});

	it('loads the native shell bridge so the mobile app can sign in from the wall (PR #198)', () => {
		const html = renderSecureAccessWallHtml(false);
		assert.match(html, /<script src="\/native-shell-bridge\.js" defer data-ft-native-shell-bridge="1"><\/script>/);
		assert.ok(html.indexOf('native-shell-bridge.js') < html.indexOf('</head>'), 'bridge loads in <head>');
		assert.match(html, /href="\/auth\/login"/, 'the bridge intercepts this link and opens the system browser');
	});
});

describe('hasRefreshableAuthCookies', () => {
	it('is true when either cookie is present', () => {
		assert.equal(hasRefreshableAuthCookies({}), false);
		assert.equal(hasRefreshableAuthCookies({ sessionCookie: 'x' }), true);
		assert.equal(hasRefreshableAuthCookies({ refreshCookie: 'y' }), true);
		assert.equal(hasRefreshableAuthCookies({ sessionCookie: '', refreshCookie: '' }), false);
	});
});

describe('the wall remembers the page asked for', () => {
	it('builds /?next= for a gated page, keeping its query', () => {
		assert.equal(loginWallPathForUrl({ pathname: '/newsletter', search: '' }), '/?next=%2Fnewsletter');
		assert.equal(
			loginWallPathForUrl({ pathname: '/newsletter', search: '?token=abc' }),
			'/?next=%2Fnewsletter%3Ftoken%3Dabc',
		);
	});

	it('adds nothing for the pages sign-in lands on anyway, or an unsafe path', () => {
		for (const pathname of ['/', '/homepage', '//evil.example', '/auth/logout']) {
			assert.equal(loginWallPathForUrl({ pathname }), '/', pathname);
		}
	});

	it('puts a safe next on the login button and drops an off-site one', () => {
		assert.match(renderSecureAccessWallHtml(false, '/newsletter'), /href="\/auth\/login\?next=%2Fnewsletter"/);
		for (const next of [null, 'https://evil.example/', '//evil.example', '"><script>']) {
			assert.match(renderSecureAccessWallHtml(false, next), /href="\/auth\/login"/);
		}
	});
});
