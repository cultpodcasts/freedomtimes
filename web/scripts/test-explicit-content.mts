import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	hidesExplicit,
	isHiddenEntry,
	isHiddenPost,
	NOTHING_HIDDEN,
	readExplicitPosts,
} from '../src/lib/explicit-content';
import { decidePageCacheRequest } from '../src/lib/page-cache-policy';

const APP_UA = 'Mozilla/5.0 (Linux; Android 16) FreedomTimesCapacitorApp/Android';

describe('explicit content (#371)', () => {
	it('is hidden in the store app until the reader opts in, and never on the website', () => {
		assert.equal(hidesExplicit(new Headers({ 'user-agent': APP_UA })), true);
		assert.equal(hidesExplicit(new Headers({ cookie: 'ft_native_app=1' })), true);
		assert.equal(hidesExplicit(new Headers({ 'user-agent': APP_UA, cookie: 'a=b; ft_show_explicit=1' })), false);
		assert.equal(hidesExplicit(new Headers({ 'user-agent': 'Mozilla/5.0' })), false);
	});

	it('matches posts by id or slug', async () => {
		const hidden = await readExplicitPosts(async () => [{ id: '01A', slug: 'a' }]);
		assert.equal(isHiddenPost(hidden, { slug: 'a' }), true);
		assert.equal(isHiddenPost(hidden, { id: '01A' }), true);
		assert.equal(isHiddenPost(hidden, { id: '01B', slug: 'b' }), false);
		assert.equal(isHiddenEntry(hidden, { id: 'a', data: {} }), true);
		assert.equal(isHiddenEntry(hidden, { id: 'x', data: { id: '01A' } }), true);
		assert.equal(isHiddenEntry(NOTHING_HIDDEN, { id: 'a', data: { id: '01A' } }), false);
	});

	it('flags nothing before the field exists, and fails on any other error', async () => {
		const missing = await readExplicitPosts(async () => {
			throw new Error('SQLITE_ERROR: no such column: explicit');
		});
		assert.equal(missing.slugs.size, 0);
		await assert.rejects(
			readExplicitPosts(async () => {
				throw new Error('database unavailable');
			}),
		);
	});

	it('never serves or stores a cached page for the app', () => {
		const env = { PAGE_CACHE: 'on', SITE_ACCESS_MODE: 'public' };
		const request = { method: 'GET', pathname: '/', search: '', cookie: null, authorization: null };
		assert.deepEqual(decidePageCacheRequest(env, { ...request, userAgent: APP_UA }), { cacheable: false, reason: 'app' });
		assert.equal(decidePageCacheRequest(env, { ...request, userAgent: 'Mozilla/5.0' }).cacheable, true);
	});

	it('is applied where every list and article is produced', () => {
		for (const file of [
			'pages/index.astro',
			'pages/homepage.astro',
			'pages/[slug].astro',
			'pages/posts/[slug].astro',
			'pages/search.astro',
			'pages/subjects/[slug].astro',
			'pages/authors/[slug].astro',
			'components/EmDashContentView.astro',
		]) {
			const source = readFileSync(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8');
			assert.match(source, /hiddenPostsFor\(Astro\.request\)/, file);
		}
	});
});
