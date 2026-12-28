/** Social images must be under 1,000,000 bytes before anything writes or publishes them (#258). */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import { resolveSocialImageWith, readSquareSocialImageSrc } from '../src/lib/content/socialImage.ts';
import { BLUESKY_CARD_IMAGE_MAX_BYTES } from '../src/lib/social-share/bluesky.ts';
import { checkPublishSocialImages } from './lib/publish-social-image-gate.mjs';
import { writeSocialCardPng } from './lib/social-card-png.ts';
import {
	SOCIAL_IMAGE_MAX_BYTES,
	assertSocialImageBytes,
	checkSocialImages,
	emdashImageReader,
	socialImageRefs,
} from '../src/lib/social-image-size.mjs';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const file = (key: string) => `/_emdash/api/media/file/${key}`;

/** Sizes by field value; anything unlisted cannot be read. */
const sizes = (table: Record<string, number>) => async (value: unknown) => {
	const bytes = table[String(value)];
	if (bytes === undefined) throw new Error('404');
	return bytes;
};

describe('social image limit', () => {
	it('is the Bluesky limit, and a file must be strictly under it', () => {
		assert.equal(SOCIAL_IMAGE_MAX_BYTES, BLUESKY_CARD_IMAGE_MAX_BYTES);
		assert.doesNotThrow(() => assertSocialImageBytes(999_999, 'x'));
		for (const bytes of [1_000_000, 1_940_057, 0, Number.NaN]) {
			assert.throws(() => assertSocialImageBytes(bytes, 'x'), String(bytes));
		}
	});

	it('checks the wide card, or what og:image falls back to, and the square card', () => {
		assert.deepEqual(
			socialImageRefs({ seo: { image: file('w.png') }, data: { featured_image: file('f.png'), seo_image_square: file('s.png') } }),
			[
				{ label: 'seo.image', value: file('w.png') },
				{ label: 'data.seo_image_square', value: file('s.png') },
			],
		);
		assert.deepEqual(socialImageRefs({ seo: { image: null }, data: { socialImage: file('c.png'), featured_image: file('f.png') } }), [
			{ label: 'data.socialImage', value: file('c.png') },
		]);
		assert.deepEqual(socialImageRefs({ data: {} }), []);
	});

	it('picks the same files as the site does', async () => {
		const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
		const values = [
			undefined,
			'',
			file('a.png'),
			`https://staging.example${file('b.png')}?v=1`,
			'https://cdn.example/c.png',
			'/d.png',
			'e.png',
			id,
			{ id },
			{ id, meta: { storageKey: 'g.png' } },
			{ src: file('h.png') },
			{ src: 'https://cdn.example/i.png' },
			{ alt: 'no file' },
			JSON.stringify({ storageKey: 'j.png' }),
		];
		// The site's media lookup, as the gate's reader would resolve the same id.
		const client = () => ({ execute: async () => ({ rows: [{ storage_key: 'byid.png' }] }) });
		const resolved = (value: string | undefined) => (value === id ? file('byid.png') : (value ?? null));
		for (const seoImage of values) {
			for (const social of values) {
				for (const hero of [undefined, file('hero.png'), '/ignored.png', { id }]) {
					const data = { social_image: social, featured_image: hero, seo_image_square: social };
					const seo = { image: seoImage };
					const [wide, square] = ['wide', 'square'].map((kind) =>
						socialImageRefs({ data, seo }).find((r) => (r.label === 'data.seo_image_square') === (kind === 'square'))?.value,
					);
					const label = JSON.stringify({ seoImage, social, hero });
					assert.equal(resolved(wide), (await resolveSocialImageWith(client, data, seo)).src, label);
					assert.equal(square ?? null, readSquareSocialImageSrc(data), label);
				}
			}
		}
	});

	it('stops when either image is over the limit or cannot be read', async () => {
		const [w, s] = [file('w.png'), file('s.png')];
		const post = { seo: { image: w }, data: { seo_image_square: s } };
		await assert.rejects(checkSocialImages(post, sizes({ [w]: 1_940_057, [s]: 1000 })), /seo\.image: 1940057 bytes/);
		await assert.rejects(checkSocialImages(post, sizes({ [w]: 1000, [s]: 1_000_000 })), /seo_image_square: 1000000 bytes/);
		await assert.rejects(checkSocialImages(post, sizes({ [w]: 1000 })), /seo_image_square: cannot be read/);
		await assert.rejects(checkSocialImages(post, sizes({ [s]: 1000 })), /seo\.image: cannot be read/);
		assert.equal((await checkSocialImages(post, sizes({ [w]: 1000, [s]: 999_999 }))).length, 2);
	});
});

describe('emdashImageReader', () => {
	const base = 'https://example.test';
	const calls: string[] = [];
	const fakeFetch = (async (url: string) => {
		calls.push(url);
		if (url === `${base}/_emdash/api/media/01ARZ3NDEKTSV4RRFFQ69G5FAV`) {
			return Response.json({ data: { item: { storageKey: 'byid.png' } } });
		}
		if (url.endsWith('missing.png')) return new Response('no', { status: 404 });
		if (url.endsWith('wall.png')) return new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } });
		return new Response(new Uint8Array(1234), { headers: { 'content-type': 'image/png' } });
	}) as unknown as typeof fetch;
	const readBytes = emdashImageReader(base, 'token', fakeFetch);

	it('downloads a media-file path or media id from its own site and counts it', async () => {
		assert.equal(await readBytes(file('a.png')), 1234);
		assert.equal(await readBytes('01ARZ3NDEKTSV4RRFFQ69G5FAV'), 1234);
		assert.ok(calls.includes(`${base}${file('byid.png')}`));
		assert.ok(calls.every((url) => url.startsWith(base)));
	});

	it('fails on a missing file, a 200 that is not an image, or an unrecognised value', async () => {
		await assert.rejects(readBytes(file('missing.png')), /404/);
		await assert.rejects(readBytes(file('wall.png')), /text\/html, not an image/);
		await assert.rejects(readBytes('/some/path'), /unrecognised/);
	});
});

describe('generated card files', () => {
	it('fails on an oversize output and leaves no file to upload', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'ft-social-'));
		try {
			// Noise barely compresses: 800x800 RGB is about 1.9 MB as PNG, like the card in #258.
			const noise = await sharp(randomBytes(800 * 800 * 3), { raw: { width: 800, height: 800, channels: 3 } })
				.png()
				.toBuffer();
			assert.ok(noise.byteLength > SOCIAL_IMAGE_MAX_BYTES);
			const outPath = path.join(dir, 'card-social.png');
			// The 1,000,000 byte gate applies even when the target is looser.
			await writeFile(outPath, 'a previous run');
			await assert.rejects(writeSocialCardPng(noise, outPath, 50_000_000), /under 1000000 bytes/);
			assert.equal(existsSync(outPath), false);

			// A card the palette ladder cannot bring to the target (small input, so this stays quick).
			const small = await sharp(randomBytes(100 * 100 * 3), { raw: { width: 100, height: 100, channels: 3 } })
				.png()
				.toBuffer();
			await assert.rejects(writeSocialCardPng(small, outPath, 1000), /after optimization/);
			assert.equal(existsSync(outPath), false);

			const flat = await sharp({ create: { width: 1200, height: 675, channels: 3, background: '#336699' } })
				.png()
				.toBuffer();
			assert.ok((await writeSocialCardPng(flat, outPath)) < SOCIAL_IMAGE_MAX_BYTES);
			assert.equal(existsSync(outPath), true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('the committed social images are under the limit', () => {
		const dir = fileURLToPath(new URL('../public/social/', import.meta.url));
		for (const name of readdirSync(dir).filter((n) => n.endsWith('.png'))) {
			assert.ok(statSync(path.join(dir, name)).size < SOCIAL_IMAGE_MAX_BYTES, name);
		}
	});
});

describe('MCP helper', () => {
	const big = file('big.png');
	const ok = file('ok.png');
	const readBytes = async (value: string) => (value === big ? 2_000_000 : 1000);
	const run = (tool: string, args: Record<string, unknown>, item: unknown = { data: {}, seo: {} }) =>
		checkPublishSocialImages('u', 't', tool, args, { getContent: async () => ({ item }), readBytes } as never);

	it('stops every call that publishes or sets an oversize share image', async () => {
		const stored = { data: {}, seo: { image: big } };
		for (const [tool, args, item] of [
			['content_publish', {}, stored],
			['content_schedule', {}, stored],
			['content_update', { status: 'published' }, stored],
			['content_update', { seo: { image: big } }],
			['content_update', { data: { seo_image_square: big } }],
			['content_update', { status: 'published', data: { featured_image: big } }],
			['content_create', { status: 'published', data: { featured_image: big } }],
			['content_create', { seo: { image: big } }],
		] as const) {
			await assert.rejects(run(tool, args, item), /STOPPED/, `${tool} ${JSON.stringify(args)}`);
		}
		await run('content_publish', {}, { data: {}, seo: { image: ok } });
		await run('content_update', { seo: { image: ok } }, stored);
	});

	it('leaves calls that neither publish nor set a share image alone', async () => {
		const unread = { getContent: async () => assert.fail('not read') } as never;
		await checkPublishSocialImages('u', 't', 'content_update', { data: { title: 'x' } }, unread);
		await checkPublishSocialImages('u', 't', 'content_create', { data: { featured_image: big } }, unread);
		await checkPublishSocialImages('u', 't', 'content_get', {}, unread);
	});

	it('reads the locale that is published', async () => {
		let asked: unknown;
		await checkPublishSocialImages('u', 't', 'content_publish', { collection: 'posts', id: 'a', locale: 'fr' }, {
			getContent: async (_url: string, _token: string, query: unknown) => {
				asked = query;
				return { item: { data: {} } };
			},
			readBytes,
		} as never);
		assert.deepEqual(asked, { collection: 'posts', id: 'a', locale: 'fr' });
	});
});

describe('publish scripts check before the first write', () => {
	for (const [script, check, write] of [
		['./promote-post-staging-to-production.mjs', 'await checkSocialImages({ data: payloadData', 'const mediaCache = new Map()'],
		['./promote-post-staging-to-production.mjs', 'await checkSocialImages(pending', '"content_publish"'],
		['./merge-staging-post-from-patch.mjs', 'await checkSocialImages({ data: mergedData', '"content_update", {'],
		['./merge-staging-post-from-patch.mjs', 'await checkSocialImages(pending', '"content_publish", {'],
		['./migrate-pt-content.mjs', 'await checkSocialImages(item', "mcp(url, token, 'content_update'"],
		['./emdash-mcp-tools-call.mjs', 'await checkPublishSocialImages(', 'await emdashMcpToolsCall('],
		['./generate-social-images.ts', 'await checkSocialImages(afterPut.item', 'await emdashContentPublishRest('],
		['./generate-social-images.ts', 'seo: { image: imageValue } },', 'const seoPayload = { ...existingSeo, image: imageValue }'],
		['./generate-social-images.ts', 'assertSocialImageBytes(fileBuffer.byteLength', '/_emdash/api/media`'],
	] as const) {
		it(`${script} checks before ${write}`, () => {
			const source = read(script).replace(/\r\n/g, '\n');
			const at = source.indexOf(check);
			assert.ok(at >= 0, `missing ${check}`);
			assert.ok(at < source.indexOf(write), `${check} must precede the first ${write}`);
		});
	}
});
