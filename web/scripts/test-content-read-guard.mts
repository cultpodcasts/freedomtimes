/** Locked staging: EmDash's public content routes are not anonymous (#264). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	hasActiveEmDashSession,
	isEmDashContentRoutePath,
	isSitemapXmlPath,
	refuseAnonymousContentRead,
} from '../src/lib/content-read-guard.ts';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

const refusal = new Response(null, { status: 401 });
const anonymous = {
	locked: true,
	pathname: '/_emdash/api/search',
	hasEmDashUser: false,
	authorizeSiteSession: async () => refusal,
	hasEmDashSession: async () => false,
};
const refuse = (overrides: Partial<typeof anonymous> = {}) => refuseAnonymousContentRead({ ...anonymous, ...overrides });

describe('content route paths', () => {
	it('matches the content routes however they are spelled', () => {
		for (const path of [
			'/_emdash/api/search',
			'/_emdash/api/search/',
			'/_emdash/api/search/suggest',
			'/_EMDASH/api/Search',
			'/_emdash//api/search',
			'/_emdash/api/%73earch',
			'/_emdash/api/%2573earch',
			'/_emdash%2Fapi%2Fsearch',
			'/_emdash\\api\\search',
			'/_emdash/api/comments/posts/abc',
		]) {
			assert.equal(isEmDashContentRoutePath(path), true, path);
		}
	});

	it('leaves sign-in, OAuth, MCP, setup, media and other routes alone', () => {
		for (const path of [
			'/_emdash/api/searching',
			'/_emdash/api/mcp',
			'/_emdash/api/oauth/token',
			'/_emdash/api/auth/passkey/options',
			'/_emdash/api/auth/magic-link/verify',
			'/_emdash/api/setup/status',
			'/_emdash/api/media/file/a.png',
			'/_emdash/api/admin/comments',
			'/_emdash/admin',
			'/_emdash/.well-known/auth',
			'/search',
		]) {
			assert.equal(isEmDashContentRoutePath(path), false, path);
		}
	});
});

describe('refusal', () => {
	it('refuses an anonymous read on a locked site only', async () => {
		assert.equal(await refuse(), refusal);
		assert.equal(await refuse({ locked: false }), null);
		assert.equal(await refuse({ pathname: '/_emdash/api/health' }), null);
	});

	it('lets an EmDash user, a site session or an EmDash session through', async () => {
		assert.equal(await refuse({ hasEmDashUser: true }), null);
		assert.equal(await refuse({ authorizeSiteSession: async () => ({ user: 'reader' }) as never }), null);
		assert.equal(await refuse({ hasEmDashSession: async () => true }), null);
	});

	it('does not read the site session when the EmDash session is enough', async () => {
		let reads = 0;
		const authorizeSiteSession = async () => {
			reads += 1;
			return refusal;
		};
		assert.equal(await refuse({ hasEmDashSession: async () => true, authorizeSiteSession }), null);
		assert.equal(reads, 0);
	});
});

describe('EmDash session', () => {
	const active = {
		readSessionUser: async () => ({ id: 'u1' }),
		findUser: async () => ({ disabled: 0 }),
		waitUntil: () => {},
	};
	const check = (overrides: Partial<Parameters<typeof hasActiveEmDashSession>[0]> = {}) =>
		hasActiveEmDashSession({ ...active, ...overrides });

	it('counts only for a user who exists and is not disabled', async () => {
		assert.equal(await check(), true);
		assert.equal(await check({ findUser: async () => ({ disabled: 1 }) }), false);
		assert.equal(await check({ findUser: async () => undefined }), false);
		assert.equal(await check({ readSessionUser: async () => undefined }), false);
		assert.equal(await check({ readSessionUser: () => undefined }), false);
	});

	it('fails closed on errors and on a session read that never settles', async () => {
		assert.equal(await check({ readSessionUser: async () => Promise.reject(new Error('kv')) }), false);
		assert.equal(await check({ findUser: async () => Promise.reject(new Error('db')) }), false);
		const anchored: Promise<unknown>[] = [];
		const stalled = check({
			readSessionUser: () => new Promise(() => {}),
			timeoutMs: 20,
			waitUntil: (task) => anchored.push(task),
		});
		assert.equal(await stalled, false);
		assert.equal(anchored.length, 1);
	});
});

describe('sitemaps', () => {
	it('matches every sitemap XML path', () => {
		for (const path of ['/sitemap.xml', '/sitemap-posts.xml', '/sitemap-posts-2.xml', '/sitemap-pages.xml', '/sitemap-site-pages.xml', '/SITEMAP.XML', '/%73itemap.xml', '//sitemap.xml', '/sitemap.xml/']) {
			assert.equal(isSitemapXmlPath(path), true, path);
		}
		for (const path of ['/sitemap', '/posts/sitemap.xml', '/robots.txt']) {
			assert.equal(isSitemapXmlPath(path), false, path);
		}
	});

	it('are refused on a locked site before anything generates them', () => {
		const middleware = read('../src/middleware.ts');
		const gate = middleware.indexOf('if (isLockedSiteAccess() && isSitemapXmlPath(path))');
		assert.ok(gate > 0 && gate < middleware.indexOf('serveSitemapResiliently({'));
	});
});

describe('EmDash public API routes', () => {
	/** Reviewed: these give no site content to an anonymous caller. */
	const HARMLESS = [
		'/_emdash/api/setup',
		'/_emdash/api/auth/',
		'/_emdash/api/oauth/',
		'/_emdash/.well-known/',
		// Public files by exact storage key: the site, emails and social previews load them.
		'/_emdash/api/media/file/',
		'/_emdash/api/health',
		'/_emdash/api/site/domain-proof',
		// Refused by the route itself without a signed preview header or a user.
		'/_emdash/api/snapshot',
		'/_emdash/api/visual-editing/toolbar-labels',
	];

	it('are all either guarded or reviewed as harmless', () => {
		const source = read('../node_modules/emdash/src/astro/middleware/auth.ts');
		const lists = ['const PUBLIC_API_PREFIXES = [', 'const PUBLIC_API_EXACT = new Set(['].map((start) => {
			const from = source.indexOf(start);
			assert.ok(from >= 0, `EmDash no longer has "${start}": review its public routes`);
			const body = source.slice(from + start.length, source.indexOf('\n]', from + start.length));
			return [...body.matchAll(/^\s*"([^"]+)",/gm)].map((match) => match[1]!);
		});
		const routes = lists.flat();
		assert.ok(routes.includes('/_emdash/api/search') && routes.length > 20, routes.join());
		for (const route of routes) {
			const harmless = HARMLESS.some((entry) => (entry.endsWith('/') ? route.startsWith(entry) : route === entry));
			assert.ok(harmless || isEmDashContentRoutePath(route), `unclassified EmDash public route ${route}`);
		}
	});

	it('the guard runs ahead of the /_emdash auth bypass', () => {
		const middleware = read('../src/middleware.ts');
		const gate = middleware.indexOf('await refuseAnonymousContentRead({');
		assert.ok(gate > 0 && gate < middleware.indexOf('if (isAuthBypassPath(path))'));
	});
});
