/** Token-bearing page URLs must not reach Worker logs as `Referer` (#376). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { withOriginOnlyReferrer } from '../src/lib/referrer-policy.ts';

describe('Referrer-Policy', () => {
	it('replaces the browser-default policy EmDash sets, keeping the response', () => {
		const response = new Response('<html></html>', {
			headers: { 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Set-Cookie': 'a=1' },
		});
		const out = withOriginOnlyReferrer(response);
		assert.equal(out, response);
		assert.equal(out.headers.get('Referrer-Policy'), 'strict-origin');
		assert.equal(out.headers.get('Set-Cookie'), 'a=1');
	});

	it('covers a redirect with immutable headers, keeping Astro cookies', () => {
		const redirect = Response.redirect('https://freedomtimes.news/?next=%2Fnewsletter', 302);
		const cookies = {};
		Reflect.set(redirect, Symbol.for('astro.cookies'), cookies);
		const out = withOriginOnlyReferrer(redirect);
		assert.equal(out.status, 302);
		assert.equal(out.headers.get('Location'), 'https://freedomtimes.news/?next=%2Fnewsletter');
		assert.equal(out.headers.get('Referrer-Policy'), 'strict-origin');
		assert.equal(Reflect.get(out, Symbol.for('astro.cookies')), cookies);
	});

	it('leaves the stricter no-referrer alone', () => {
		const out = withOriginOnlyReferrer(new Response(null, { headers: { 'Referrer-Policy': 'no-referrer' } }));
		assert.equal(out.headers.get('Referrer-Policy'), 'no-referrer');
	});

	it('is applied by the outer middleware, around every response including cache hits', () => {
		const outer = readFileSync(new URL('../src/emdash-outer-middleware.ts', import.meta.url), 'utf8');
		assert.match(outer, /return withOriginOnlyReferrer\(\s*await handlePageCache\(/);
	});
});
