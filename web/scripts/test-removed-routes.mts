/** Retired `/archives*` URLs answer 410 on the public site only (#214). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isStorableResponse } from '../src/lib/page-cache-policy.ts';
import { isRemovedArchivesPath, resolveRemovedRouteResponse } from '../src/lib/removed-routes.ts';

const get = (pathname: string, locked = false, method = 'GET') => resolveRemovedRouteResponse({ method, pathname, locked });

describe('removed archives routes', () => {
	it('/archives, /archives/, /archives/foo and /archives/a/b are 410 on a public site', () => {
		for (const p of ['/archives', '/archives/', '/archives/foo', '/archives/a/b']) {
			assert.equal(get(p)?.status, 410, p);
		}
	});
	it('does not match look-alike paths', () => {
		for (const p of ['/', '/archivesx', '/posts/archives', '/archive']) assert.equal(isRemovedArchivesPath(p), false, p);
		assert.equal(get('/archivesx'), null);
	});
	it('locked staging is not answered with 410 (the auth wall answers first)', () => {
		assert.equal(get('/archives', true), null);
		assert.equal(get('/archives/foo', true), null);
	});
	it('is noindex, no-store, not page-cacheable and carries no links', async () => {
		const res = get('/archives/foo')!;
		assert.equal(res.headers.get('x-robots-tag'), 'noindex');
		assert.equal(res.headers.get('cache-control'), 'no-store');
		assert.equal(isStorableResponse({ status: res.status } as Parameters<typeof isStorableResponse>[0]), false);
		const body = await res.text();
		assert.match(body, /noindex/);
		assert.doesNotMatch(body, /<a |href=|<script/i);
	});
	it('HEAD returns the headers without a body; other methods pass through', async () => {
		const head = get('/archives', false, 'HEAD')!;
		assert.equal(head.status, 410);
		assert.equal(await head.text(), '');
		assert.equal(get('/archives', false, 'POST'), null);
	});
	it('the middleware consults the helper with the locked flag and no redirect', () => {
		const mw = readFileSync(fileURLToPath(new URL('../src/middleware.ts', import.meta.url)), 'utf8');
		assert.match(mw, /resolveRemovedRouteResponse\(\{[\s\S]*?locked: isLockedSiteAccess\(\)/);
	});
});
