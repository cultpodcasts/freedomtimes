import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	REFRESH_ROTATION_MEMORY_MAX_ENTRIES,
	digestRefreshTokenKey,
	createRefreshCoalescer,
} from '../src/lib/auth-refresh-coalesce.ts';

function result(refreshToken: string) {
	return { idToken: 'id-' + refreshToken, accessToken: 'access-' + refreshToken, refreshToken };
}

describe('refresh token coalescer', () => {
	it('runs the factory once for concurrent callers of the same refresh token', async () => {
		const coalescer = createRefreshCoalescer();
		let calls = 0;
		const factory = async () => {
			calls += 1;
			await new Promise((resolve) => setTimeout(resolve, 20));
			return result('RT' + calls);
		};

		const [a, b, c] = await Promise.all([
			coalescer.run('rt-1', factory),
			coalescer.run('rt-1', factory),
			coalescer.run('rt-1', factory),
		]);

		assert.equal(calls, 1);
		assert.deepEqual(a, result('RT1'));
		assert.deepEqual(b, result('RT1'));
		assert.deepEqual(c, result('RT1'));
	});

	it('does not reuse a completed result: a later caller presenting the same token runs the factory again', async () => {
		const coalescer = createRefreshCoalescer();
		let calls = 0;
		const factory = async () => {
			calls += 1;
			return result('RT-' + calls);
		};

		assert.deepEqual(await coalescer.run('rt-old', factory), result('RT-1'));
		assert.deepEqual(await coalescer.run('rt-old', factory), result('RT-2'));
		assert.equal(calls, 2);
	});

	it('does not cache a failed exchange', async () => {
		const coalescer = createRefreshCoalescer();
		let calls = 0;
		const factory = async () => {
			calls += 1;
			if (calls === 1) {
				throw new Error('invalid_grant');
			}
			return result('recovered');
		};

		await assert.rejects(() => coalescer.run('rt-1', factory), /invalid_grant/);
		assert.deepEqual(await coalescer.run('rt-1', factory), result('recovered'));
		assert.equal(calls, 2);
		assert.equal(coalescer.sizes().inflight, 0);
	});
});

describe('refresh cookie write decisions', () => {
	it('A/B/C ordering: RT2 is superseded once RT2 has been rotated to RT3', async () => {
		const coalescer = createRefreshCoalescer();
		await coalescer.run('RT1', async () => result('RT2'));
		assert.equal(await coalescer.decideCookieWrite('RT1', 'RT2'), 'write');

		await coalescer.run('RT2', async () => result('RT3'));
		// B, which shared or replayed RT1 -> RT2, must not write RT2 over RT3.
		assert.equal(await coalescer.decideCookieWrite('RT1', 'RT2'), 'superseded');
		assert.equal(await coalescer.decideCookieWrite('RT2', 'RT3'), 'write');
	});

	it('follows a longer rotation chain', async () => {
		const coalescer = createRefreshCoalescer();
		await coalescer.run('RT1', async () => result('RT2'));
		await coalescer.run('RT2', async () => result('RT3'));
		await coalescer.run('RT3', async () => result('RT4'));
		assert.equal(await coalescer.decideCookieWrite('RT2', 'RT3'), 'superseded');
		assert.equal(await coalescer.decideCookieWrite('RT3', 'RT4'), 'write');
	});

	it('forgets rotation history after the memory TTL', async () => {
		const coalescer = createRefreshCoalescer({ memoryTtlMs: 1_000 });
		await coalescer.run('RT1', async () => result('RT2'));
		await coalescer.run('RT2', async () => result('RT3'));
		const later = Date.now() + 5_000;
		assert.equal(await coalescer.decideCookieWrite('RT1', 'RT2', later), 'write');
		assert.equal(coalescer.sizes().rotations, 0);
	});

	it('logout marks the logged-out token and tokens linked by rotation', async () => {
		const coalescer = createRefreshCoalescer();
		await coalescer.run('RT1', async () => result('RT2'));
		await coalescer.markLoggedOut('RT2');
		assert.equal(await coalescer.decideCookieWrite('RT2', 'RT3'), 'logged-out');
		assert.equal(await coalescer.decideCookieWrite('RT1', 'RT2'), 'logged-out');
		assert.equal(await coalescer.decideCookieWrite('OTHER', 'OTHER2'), 'write');
	});

	it('logout during an in-flight exchange marks the token that exchange issues', async () => {
		const coalescer = createRefreshCoalescer();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const pending = coalescer.run('RT1', async () => {
			await gate;
			return result('RT2');
		});
		await coalescer.markLoggedOut('RT1');
		release();
		await pending;
		assert.equal(await coalescer.decideCookieWrite('RT1', 'RT2'), 'logged-out');
		assert.equal(await coalescer.decideCookieWrite('RT2', 'RT3'), 'logged-out');
	});

	it('caps remembered entries', async () => {
		const coalescer = createRefreshCoalescer({ maxEntries: 10 });
		for (let i = 0; i < 50; i += 1) {
			await coalescer.run('p-' + i, async () => result('i-' + i));
			await coalescer.markLoggedOut('logout-' + i);
		}
		const sizes = coalescer.sizes();
		assert.ok(sizes.rotations <= 10, 'rotations ' + sizes.rotations);
		assert.ok(sizes.loggedOut <= 10, 'loggedOut ' + sizes.loggedOut);
		assert.equal(REFRESH_ROTATION_MEMORY_MAX_ENTRIES, 1_000);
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
