/**
 * Automatic X and Bluesky posts on publish. Nothing here reaches either
 * network. Nothing emails.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';

import { blueskyProvider } from '../src/lib/social-share/bluesky.ts';
import { handleSharePanel, type ShareKv } from '../src/lib/social-share/panel.ts';
import { X_AUTO_ALLOWED_HOSTS, X_AUTO_CAPABILITIES } from '../src/lib/x-auto/manifest.ts';
import { effectiveXAutoMode } from '../src/lib/x-auto/mode.ts';
import {
	BLUESKY_SIGN_IN_TIMEOUT_MS,
	SHARE_CREATE_TIMEOUT_MS,
	X_TOKEN_TIMEOUT_MS,
} from '../src/lib/social-share/policy.ts';
import { BLUESKY_CARD_IMAGE_FETCH_TIMEOUT_MS } from '../src/lib/social-share/bluesky.ts';
import { RENDER_LOOKUP_TIMEOUT_MS } from '../src/lib/content/renderLookup.ts';
import { handleXAutoPublish, type XAutoDeps } from '../src/lib/x-auto/run.ts';

const ARTICLE = 'https://freedomtimes.news/posts/cult-news-weekly';
const PROD = {
	SITE_ACCESS_MODE: 'public',
	X_AUTO_POST_ALLOW_SEND: 'yes',
};
const SECRETS = {
	X_CLIENT_ID: 'client-id',
	X_CLIENT_SECRET: 'client-secret',
	X_REFRESH_TOKEN: 'refresh-token',
	BLUESKY_HANDLE: 'freedomtimes.bsky.social',
	BLUESKY_APP_PASSWORD: 'app-pass',
};

class FakeKv implements ShareKv {
	data = new Map<string, { value: unknown; revision: string }>();
	private n = 0;
	async getVersioned<T>(key: string) {
		const hit = this.data.get(key);
		return hit ? { value: structuredClone(hit.value) as T, revision: hit.revision } : null;
	}
	async compareAndSet(key: string, expected: string | null, value: unknown) {
		const hit = this.data.get(key);
		const revision = hit?.revision ?? null;
		if (revision !== expected) return { applied: false as const };
		const next = String(++this.n);
		this.data.set(key, { value: structuredClone(value), revision: next });
		return { applied: true as const, revision: next };
	}
	async compareAndDelete(key: string, expected: string) {
		const hit = this.data.get(key);
		if (!hit || hit.revision !== expected) return { applied: false };
		this.data.delete(key);
		return { applied: true };
	}
	async set(key: string, value: unknown) {
		this.data.set(key, { value: structuredClone(value), revision: String(++this.n) });
	}
}

function post(overrides: Record<string, unknown> = {}) {
	return {
		id: 'post-1',
		slug: 'cult-news-weekly',
		status: 'published',
		data: { title: 'Cult news this week', lede: 'A short hook about the week.' },
		...overrides,
	};
}

function networkResponse(url: string, status = 200): Response {
	if (url.includes('oauth2/token')) {
		return new Response(
			JSON.stringify({ token_type: 'bearer', expires_in: 7200, access_token: 'access-token', scope: 'tweet.read tweet.write users.read offline.access' }),
			{ status },
		);
	}
	if (url.includes('createSession')) {
		return new Response(JSON.stringify({ accessJwt: 'jwt', did: 'did:plc:abc' }), { status });
	}
	if (url.includes('createRecord')) {
		return new Response(JSON.stringify({ uri: 'at://did:plc:abc/app.bsky.feed.post/xyz' }), { status });
	}
	return new Response(JSON.stringify({ data: { id: '1851234567890123456' } }), { status });
}

function harness(env: Record<string, unknown>) {
	const kv = new FakeKv();
	const calls: string[] = [];
	const logs: string[] = [];
	let now = new Date('2026-11-01T12:44:00.000Z');
	const deps: XAutoDeps = {
		env,
		kv,
		now: () => now,
		fetch: async (url) => {
			calls.push(url);
			return networkResponse(url);
		},
		log: (level, message) => logs.push(`${level}:${message}`),
		resolveCardImageUrl: async () => null,
		readCardImageBytes: async () => null,
	};
	return {
		deps,
		kv,
		calls,
		logs,
		setNow(date: Date) {
			now = date;
		},
	};
}

describe('production gate', () => {
	it('posts only when production mode and the allow flag are both set', () => {
		assert.equal(effectiveXAutoMode({ ...PROD, X_AUTO_POST_MODE: 'api' }), 'api');
		assert.equal(effectiveXAutoMode({ SITE_ACCESS_MODE: 'public', X_AUTO_POST_MODE: 'api' }), 'dry-run');
		assert.equal(
			effectiveXAutoMode({ SITE_ACCESS_MODE: 'locked', X_AUTO_POST_MODE: 'api', X_AUTO_POST_ALLOW_SEND: 'yes' }),
			'dry-run',
		);
		assert.equal(effectiveXAutoMode({ ...PROD, X_AUTO_POST_MODE: 'off' }), 'off');
		assert.equal(effectiveXAutoMode({ ...PROD, X_AUTO_POST_MODE: 'intent' }), 'dry-run');
		assert.equal(effectiveXAutoMode({}), 'dry-run');
	});
});

describe('publish hook', () => {
	it('dry-run logs both intent links and records nothing', async () => {
		const { deps, kv, calls, logs } = harness({
			...PROD,
			...SECRETS,
			SITE_ACCESS_MODE: 'locked',
			X_AUTO_POST_MODE: 'api',
		});
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(result.action, 'dry-run');
		assert.deepEqual(result.networks.map((n) => n.action), ['dry-run', 'dry-run']);
		assert.equal(result.networks[0]?.text, `Cult news this week\n\n#Cult\n\n${ARTICLE}`);
		assert.match(result.networks[0]?.intentUrl ?? '', /^https:\/\/x\.com\/intent\/post\?text=/);
		assert.match(result.networks[1]?.intentUrl ?? '', /^https:\/\/bsky\.app\/intent\/compose\?text=/);
		assert.match(logs[0] ?? '', /^info:dry-run x post-1 \(\d+ weighted\) https:\/\/x\.com\/intent\/post\?text=/);
		assert.match(logs[1] ?? '', /^info:dry-run bluesky post-1 \(\d+ chars\) https:\/\/bsky\.app\/intent\/compose\?text=/);
		assert.equal(calls.length, 0);
		assert.equal(kv.data.size, 0);
	});

	it('skips a network that has no secrets and still posts the other', async () => {
		const { deps, calls, logs } = harness({
			...PROD,
			X_AUTO_POST_MODE: 'api',
			BLUESKY_HANDLE: SECRETS.BLUESKY_HANDLE,
			BLUESKY_APP_PASSWORD: SECRETS.BLUESKY_APP_PASSWORD,
		});
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(result.action, 'api');
		assert.equal(result.networks[0]?.action, 'skipped');
		assert.equal(result.networks[0]?.reason, 'not-configured');
		assert.match(result.networks[0]?.intentUrl ?? '', /^https:\/\/x\.com\/intent\/post\?text=/);
		assert.equal(result.networks[1]?.action, 'posted');
		assert.equal(result.networks[1]?.remoteUrl, 'https://bsky.app/profile/did:plc:abc/post/xyz');
		assert.equal(calls.some((url) => url.includes('api.x.com')), false);
		assert.match(logs.join('\n'), /x post-1 not configured/);
	});

	it('posts both networks once, then ignores a republish', async () => {
		const { deps, kv, calls } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		const first = await handleXAutoPublish(post(), 'posts', deps);
		assert.deepEqual(first.networks.map((n) => n.action), ['posted', 'posted']);
		assert.equal((kv.data.get('share:x:post-1')?.value as { status: string }).status, 'posted');
		assert.equal((kv.data.get('share:bluesky:post-1')?.value as { status: string }).status, 'posted');
		const sent = calls.length;
		const again = await handleXAutoPublish(post(), 'posts', deps);
		assert.deepEqual(again.networks.map((n) => n.reason), ['already-posted', 'already-posted']);
		assert.equal(calls.length, sent);
	});

	it('a 4xx releases the claim and an unknown outcome keeps it', async () => {
		const refused = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		refused.deps.fetch = async (url) => {
			if (url.includes('api.x.com')) return networkResponse(url, 403);
			return networkResponse(url);
		};
		const failed = await handleXAutoPublish(post(), 'posts', refused.deps);
		assert.equal(failed.networks[0]?.action, 'failed');
		assert.equal(refused.kv.data.has('share:x:post-1'), false);
		assert.equal((refused.kv.data.get('share:bluesky:post-1')?.value as { status: string }).status, 'posted');

		const lost = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		lost.deps.fetch = async (url) => {
			if (url.includes('/2/tweets')) throw new Error('socket hang up');
			return networkResponse(url);
		};
		const uncertain = await handleXAutoPublish(post(), 'posts', lost.deps);
		assert.equal(uncertain.networks[0]?.action, 'failed');
		assert.equal((lost.kv.data.get('share:x:post-1')?.value as { status: string }).status, 'uncertain');
		const blocked = await handleXAutoPublish(post(), 'posts', lost.deps);
		assert.equal(blocked.networks[0]?.reason, 'uncertain');
	});

	for (const status of ['pending', 'uncertain'] as const) {
		it(`a republish never posts over an old ${status} record`, async () => {
			const { deps, kv, calls, logs, setNow } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
			const record = { network: 'x', postId: 'post-1', status, text: 't', claimedAt: '2026-11-01T12:44:00.000Z', claimedBy: 'publish' };
			await kv.set('share:x:post-1', record);
			setNow(new Date('2026-11-08T12:44:00.000Z'));
			const result = await handleXAutoPublish(post(), 'posts', deps);
			assert.equal(result.networks[0]?.action, 'skipped');
			assert.equal(result.networks[0]?.reason, status);
			assert.equal(result.networks[1]?.action, 'posted');
			assert.equal(calls.some((url) => url.includes('api.x.com')), false);
			assert.deepEqual(kv.data.get('share:x:post-1')?.value, record);
			assert.match(logs.join('\n'), new RegExp(`warn:x post-1 not posted: an earlier attempt is ${status}`));
		});
	}

	it('every network call has a time limit, and the slower network fits inside the hook timeout', async () => {
		const { deps } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		const limits = new Map<AbortSignal, number>();
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		const spy = mock.method(AbortSignal, 'timeout', (ms: number) => {
			const signal = timeout(ms);
			limits.set(signal, ms);
			return signal;
		});
		const seen: Record<string, number | undefined> = {};
		deps.resolveCardImageUrl = async () => 'https://freedomtimes.news/_emdash/api/media/file/og.png';
		deps.readCardImageBytes = async () => ({ bytes: new Uint8Array(4), mimeType: 'image/png' });
		deps.fetch = async (url, init) => {
			seen[url.split('/').pop() ?? url] = init?.signal ? limits.get(init.signal) : undefined;
			if (url.includes('uploadBlob')) return new Response(JSON.stringify({ blob: {} }), { status: 200 });
			return networkResponse(url);
		};
		try {
			await handleXAutoPublish(post(), 'posts', deps);
		} finally {
			spy.mock.restore();
		}
		assert.deepEqual(seen, {
			token: X_TOKEN_TIMEOUT_MS,
			tweets: SHARE_CREATE_TIMEOUT_MS,
			'com.atproto.server.createSession': BLUESKY_SIGN_IN_TIMEOUT_MS,
			'com.atproto.repo.uploadBlob': BLUESKY_CARD_IMAGE_FETCH_TIMEOUT_MS,
			'com.atproto.repo.createRecord': SHARE_CREATE_TIMEOUT_MS,
		});
		const x = X_TOKEN_TIMEOUT_MS + SHARE_CREATE_TIMEOUT_MS;
		const bluesky = BLUESKY_SIGN_IN_TIMEOUT_MS + BLUESKY_CARD_IMAGE_FETCH_TIMEOUT_MS + SHARE_CREATE_TIMEOUT_MS;
		const src = readFileSync(new URL('../src/plugins/x-auto-post.ts', import.meta.url), 'utf8');
		const hook = Number(/timeout: ([\d_]+)/.exec(src)?.[1]?.replaceAll('_', ''));
		assert.ok(RENDER_LOOKUP_TIMEOUT_MS + Math.max(x, bluesky) < hook);
	});

	it('a slow X does not hold up Bluesky', async () => {
		const { deps, calls } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		deps.fetch = async (url) => {
			calls.push(url);
			if (url.includes('api.x.com')) await held;
			return networkResponse(url);
		};
		const run = handleXAutoPublish(post(), 'posts', deps);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(calls.some((url) => url.includes('createRecord')), true);
		release();
		assert.deepEqual((await run).networks.map((n) => n.action), ['posted', 'posted']);
	});

	it('a KV error on one network waits for the other and reports both', async () => {
		const { deps, kv, logs } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		const read = kv.getVersioned.bind(kv);
		kv.getVersioned = async <T,>(key: string) => {
			if (key === 'share:x:post-1') throw new Error('KV down');
			return read<T>(key);
		};
		deps.fetch = async (url) => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return networkResponse(url);
		};
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.deepEqual(result.networks.map((n) => n.action), ['failed', 'posted']);
		assert.equal((kv.data.get('share:bluesky:post-1')?.value as { status: string }).status, 'posted');
		assert.match(logs.join('\n'), /error:x auto post failed for post-1: KV down/);
	});

	it('a 5xx on the token refresh releases the claim and sends no post', async () => {
		const { deps, kv, calls } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		deps.fetch = async (url) => {
			calls.push(url);
			return networkResponse(url, url.includes('oauth2/token') ? 503 : 200);
		};
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(result.networks[0]?.action, 'failed');
		assert.equal(kv.data.has('share:x:post-1'), false);
		assert.equal(calls.some((url) => url.includes('/2/tweets')), false);
	});

	it('a token refresh that times out releases the claim; a post that times out keeps it', async () => {
		const token = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		token.deps.fetch = async (url) => {
			if (url.includes('oauth2/token')) throw new DOMException('timed out', 'TimeoutError');
			return networkResponse(url);
		};
		await handleXAutoPublish(post(), 'posts', token.deps);
		assert.equal(token.kv.data.has('share:x:post-1'), false);

		const create = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		create.deps.fetch = async (url) => {
			if (url.includes('createRecord')) throw new DOMException('timed out', 'TimeoutError');
			return networkResponse(url);
		};
		await handleXAutoPublish(post(), 'posts', create.deps);
		assert.equal((create.kv.data.get('share:bluesky:post-1')?.value as { status: string }).status, 'uncertain');
	});

	it('does not post pages, drafts, or a switched-off Worker', async () => {
		const { deps, calls } = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' });
		assert.equal((await handleXAutoPublish(post(), 'pages', deps)).reason, 'not-a-post');
		assert.equal((await handleXAutoPublish(post({ status: 'draft' }), 'posts', deps)).reason, 'not-a-published-post');
		const off = harness({ ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'off' });
		assert.equal((await handleXAutoPublish(post(), 'posts', off.deps)).reason, 'off');
		assert.equal(calls.length, 0);
	});
});

describe('card image (#285)', () => {
	const IMAGE_URL = 'https://freedomtimes.news/_emdash/api/media/file/og.png';
	const BLOB = { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/png', size: 4 };

	function imageHarness(env: Record<string, unknown> = { ...PROD, ...SECRETS, X_AUTO_POST_MODE: 'api' }) {
		const h = harness(env);
		const keys: string[] = [];
		const records: Array<{ embed: { external: { thumb?: unknown } } }> = [];
		h.deps.resolveCardImageUrl = async () => IMAGE_URL;
		h.deps.readCardImageBytes = async (key) => {
			keys.push(key);
			return { bytes: new Uint8Array(4), mimeType: 'image/png' };
		};
		h.deps.fetch = async (url, init) => {
			h.calls.push(url);
			if (url.includes('uploadBlob')) return new Response(JSON.stringify({ blob: BLOB }), { status: 200 });
			if (url.includes('createRecord')) records.push(JSON.parse(String(init?.body)).record);
			return networkResponse(url);
		};
		return { ...h, keys, records };
	}

	it('posting on publish uploads the image and sends it as the card thumbnail', async () => {
		const { deps, calls, keys, records } = imageHarness();
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(result.networks[1]?.action, 'posted');
		assert.deepEqual(keys, ['og.png']);
		assert.equal(calls.filter((url) => url.includes('uploadBlob')).length, 1);
		assert.deepEqual(records[0]?.embed.external.thumb, BLOB);
		assert.equal(calls.includes(IMAGE_URL), false);
	});

	it('an image over the limit is left off, and the record and log say so', async () => {
		const { deps, kv, calls, logs, records } = imageHarness();
		deps.readCardImageBytes = async () => ({ leftOff: 'too-large' });
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(result.networks[1]?.action, 'posted');
		assert.equal(calls.some((url) => url.includes('uploadBlob')), false);
		assert.equal(records[0]?.embed.external.thumb, undefined);
		assert.match((kv.data.get('share:bluesky:post-1')?.value as { warning?: string }).warning ?? '', /1 MB/);
		assert.match(logs.join('\n'), /warn:bluesky post-1: The card image was left off/);
	});

	it('a failed image lookup still posts, and the panel says the image was left off', async () => {
		const { deps, kv, logs, records } = imageHarness();
		deps.resolveCardImageUrl = async () => {
			throw new Error('Turso down');
		};
		const result = await handleXAutoPublish(post(), 'posts', deps);
		assert.deepEqual(result.networks.map((n) => n.action), ['posted', 'posted']);
		assert.equal(records[0]?.embed.external.thumb, undefined);
		assert.match(logs.join('\n'), /warn:card image lookup failed for post-1/);
		assert.equal((kv.data.get('share:x:post-1')?.value as { warning?: string }).warning, undefined);

		const panel = await handleSharePanel(
			{
				input: { type: 'panel_load' },
				ui: { surface: 'content-editor-panel', entry: { collection: 'posts', id: 'post-1' } },
				user: { id: 'admin-1', role: 50 },
				requestUrl: 'https://freedomtimes.news/_emdash/api/plugins/ft-social-share/bluesky',
			},
			{ provider: blueskyProvider, env: deps.env, kv, getPost: async () => null, fetch: deps.fetch, now: deps.now },
		);
		const problem = panel.blocks.find((block) => block.title === 'Posted with a problem');
		assert.equal(problem?.description, 'The card image was left off the post: it could not be read.');
	});

	it('a dry run looks up and reads no image', async () => {
		const { deps, keys } = imageHarness({ ...PROD, SITE_ACCESS_MODE: 'locked', X_AUTO_POST_MODE: 'api' });
		let lookups = 0;
		deps.resolveCardImageUrl = async () => {
			lookups += 1;
			return IMAGE_URL;
		};
		await handleXAutoPublish(post(), 'posts', deps);
		assert.equal(lookups, 0);
		assert.deepEqual(keys, []);
	});

	it('the publish plugin wires the same image lookup and reader as the panel', () => {
		const src = readFileSync(new URL('../src/plugins/x-auto-post.ts', import.meta.url), 'utf8');
		assert.match(src, /readShareCardImageUrl\(content, PRODUCTION_SITE_ORIGIN\)/);
		assert.match(src, /readCardImageBytes: readShareCardImageBytes/);
	});
});

describe('plugin registration', () => {
	it('astro.config grants exactly the capabilities and hosts the plugin declares', () => {
		const src = readFileSync(new URL('../src/plugins/x-auto-post.ts', import.meta.url), 'utf8');
		assert.match(src, /capabilities: \[\.\.\.X_AUTO_CAPABILITIES\]/);
		assert.match(src, /allowedHosts: \[\.\.\.X_AUTO_ALLOWED_HOSTS\]/);
		assert.match(src, /content:afterPublish/);
		assert.doesNotMatch(src, /email:send|sendEmail/);
		assert.doesNotMatch(src, /public\s*:\s*true/);
		const config = readFileSync(new URL('../astro.config.ts', import.meta.url), 'utf8');
		const descriptor = /id: 'ft-x-auto-post',[\s\S]*?allowedHosts: \[[^\]]*\]/.exec(config)?.[0] ?? '';
		const list = (name: string) =>
			[...(new RegExp(`${name}: \\[([^\\]]*)\\]`).exec(descriptor)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
		assert.deepEqual(list('capabilities'), [...X_AUTO_CAPABILITIES]);
		assert.deepEqual(list('allowedHosts'), [...X_AUTO_ALLOWED_HOSTS]);
	});

	it('neither environment posts on publish', () => {
		const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
		const production = /"production": \{[\s\S]*?\n\t\t\}/.exec(wrangler)?.[0] ?? '';
		const staging = /"staging": \{[\s\S]*$/.exec(wrangler)?.[0] ?? '';
		assert.match(production, /"X_AUTO_POST_MODE": "dry-run"/);
		assert.doesNotMatch(production, /X_AUTO_POST_ALLOW_SEND/);
		assert.doesNotMatch(production, /X_AUTO_POST_NOTIFY_TO/);
		assert.match(staging, /"X_AUTO_POST_MODE": "off"/);
		assert.doesNotMatch(staging, /X_AUTO_POST_ALLOW_SEND/);
	});
});
