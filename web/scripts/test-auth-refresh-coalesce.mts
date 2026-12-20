import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	REFRESH_COALESCE_TTL_MS,
	createRefreshCoalescer,
} from '../src/lib/auth-refresh-coalesce.ts';

const authSource = readFileSync(fileURLToPath(new URL('../src/lib/auth.ts', import.meta.url)), 'utf8');
const adminSessionSource = readFileSync(
	fileURLToPath(new URL('../src/lib/admin-session.ts', import.meta.url)),
	'utf8',
);
const editorialSessionSource = readFileSync(
	fileURLToPath(new URL('../src/lib/editorial-session.ts', import.meta.url)),
	'utf8',
);
const signedInSource = readFileSync(
	fileURLToPath(new URL('../src/pages/signed-in.astro', import.meta.url)),
	'utf8',
);

describe('refresh token coalescer', () => {
	it('runs the factory once for concurrent callers of the same refresh token', async () => {
		const coalescer = createRefreshCoalescer<{ n: number }>(REFRESH_COALESCE_TTL_MS);
		let calls = 0;
		const factory = async () => {
			calls += 1;
			await new Promise((resolve) => setTimeout(resolve, 20));
			return { n: calls };
		};

		const [a, b, c] = await Promise.all([
			coalescer.run('rt-1', factory),
			coalescer.run('rt-1', factory),
			coalescer.run('rt-1', factory),
		]);

		assert.equal(calls, 1);
		assert.deepEqual(a, { n: 1 });
		assert.deepEqual(b, { n: 1 });
		assert.deepEqual(c, { n: 1 });
	});

	it('reuses a successful result for the same presented token during the TTL', async () => {
		const coalescer = createRefreshCoalescer<string>(60_000);
		let calls = 0;
		const factory = async () => {
			calls += 1;
			return `token-${calls}`;
		};

		assert.equal(await coalescer.run('rt-old', factory, 1_000), 'token-1');
		assert.equal(await coalescer.run('rt-old', factory, 1_500), 'token-1');
		assert.equal(calls, 1);
	});

	it('does not reuse a cached result after the TTL or for a different token', async () => {
		const coalescer = createRefreshCoalescer<string>(100);
		let calls = 0;
		const factory = async () => {
			calls += 1;
			return `token-${calls}`;
		};

		assert.equal(await coalescer.run('rt-old', factory, 1_000), 'token-1');
		assert.equal(await coalescer.run('rt-old', factory, 1_200), 'token-2');
		assert.equal(await coalescer.run('rt-other', factory, 1_200), 'token-3');
		assert.equal(calls, 3);
	});

	it('does not cache a failed exchange', async () => {
		const coalescer = createRefreshCoalescer<string>(60_000);
		let calls = 0;
		const factory = async () => {
			calls += 1;
			if (calls === 1) {
				throw new Error('invalid_grant');
			}
			return 'recovered';
		};

		await assert.rejects(() => coalescer.run('rt-1', factory), /invalid_grant/);
		assert.equal(await coalescer.run('rt-1', factory), 'recovered');
		assert.equal(calls, 2);
	});
});

describe('silent refresh wiring', () => {
	it('coalesces Auth0 refresh exchanges in tryRefreshAuthCookies', () => {
		assert.match(authSource, /refreshTokenCoalescer\.run\(refreshToken/);
		assert.match(authSource, /exchangeRefreshTokenForTokens\(\{ refreshToken, config \}\)/);
	});

	it('does not wipe ft_* cookies after a failed silent refresh', () => {
		assert.doesNotMatch(adminSessionSource, /wipeAuthCookies/);
		assert.doesNotMatch(adminSessionSource, /clearAuthCookies/);
		assert.match(
			adminSessionSource,
			/Do not clear cookies here[\s\S]*loginNextPathFromUrl/,
		);
		assert.match(
			adminSessionSource,
			/a 401 must not delete cookies another request just refreshed/,
		);
		assert.match(
			editorialSessionSource,
			/Keep cookies: a concurrent silent refresh may already have issued a new/,
		);
		assert.doesNotMatch(
			editorialSessionSource,
			/clearAuthCookies\(context\.cookies, deleteOptionsList\);\s*return context\.redirect\('\/'\);/,
		);
		assert.match(signedInSource, /Do not clear cookies after a failed silent refresh/);
		assert.match(signedInSource, /clearAuthCookies\(Astro\.cookies, deleteOptionsList\);/);
	});
});
