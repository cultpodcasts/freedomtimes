import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	REFRESH_COALESCE_MAX_INFLIGHT,
	createRefreshCoalescer,
	digestRefreshTokenKey,
} from '../src/lib/auth-refresh-coalesce.ts';

describe('refresh token coalescer', () => {
	it('runs the factory once for concurrent callers of the same refresh token', async () => {
		const coalescer = createRefreshCoalescer<{ n: number }>();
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
		assert.equal(coalescer.inflightCount(), 0);
	});

	it('does not reuse a settled result after the in-flight exchange completes (A/B/C ordering)', async () => {
		const coalescer = createRefreshCoalescer<string>();
		let calls = 0;
		const factory = async () => {
			calls += 1;
			return `token-${calls}`;
		};

		// A and B overlap on RT1 and share one exchange → RT2.
		const [a, b] = await Promise.all([
			coalescer.run('rt-1', factory),
			coalescer.run('rt-1', factory),
		]);
		assert.equal(a, 'token-1');
		assert.equal(b, 'token-1');
		assert.equal(calls, 1);

		// C later presents RT2 and rotates to RT3.
		assert.equal(await coalescer.run('rt-2', factory), 'token-2');

		// A slow B must not receive a cached RT1→RT2 result after C has moved on.
		assert.equal(await coalescer.run('rt-1', factory), 'token-3');
		assert.equal(calls, 3);
	});

	it('does not cache a failed exchange', async () => {
		const coalescer = createRefreshCoalescer<string>();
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

	it('does not grow the in-flight map without bound', async () => {
		const coalescer = createRefreshCoalescer<string>(2);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = coalescer.run('a', async () => {
			await gate;
			return 'a';
		});
		const second = coalescer.run('b', async () => {
			await gate;
			return 'b';
		});
		assert.equal(coalescer.inflightCount(), 2);
		const overflow = coalescer.run('c', async () => 'c');
		assert.equal(await overflow, 'c');
		assert.equal(coalescer.inflightCount(), 2);
		release();
		assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
		assert.equal(REFRESH_COALESCE_MAX_INFLIGHT, 256);
	});
});

describe('refresh token digest key', () => {
	it('hashes the secret so the map key is not the raw token', async () => {
		const digest = await digestRefreshTokenKey('refresh-secret-value');
		assert.equal(digest.length, 64);
		assert.match(digest, /^[0-9a-f]+$/);
		assert.notEqual(digest, 'refresh-secret-value');
		assert.equal(digest, await digestRefreshTokenKey('refresh-secret-value'));
		assert.notEqual(digest, await digestRefreshTokenKey('other-secret'));
	});
});
