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

import { BLUESKY_CARD_IMAGE_MAX_BYTES } from '../src/lib/social-share/bluesky.ts';
import { checkPublishSocialImages } from './lib/publish-social-image-gate.mjs';
import { writeSocialCardPng } from './lib/social-card-png.ts';
import {
	SOCIAL_IMAGE_MAX_BYTES,
	assertSocialImageBytes,
	checkSocialImages,
	emdashImageReader,
	socialImageRefs,
} from './lib/social-image-size.mjs';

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
			socialImageRefs({ seo: { image: 'w' }, data: { featured_image: 'f', seo_image_square: 's' } }),
			[{ label: 'seo.image', value: 'w' }, { label: 'data.seo_image_square', value: 's' }],
		);
		assert.deepEqual(socialImageRefs({ seo: { image: null }, data: { featured_image: 'f' } }), [
			{ label: 'data.featured_image', value: 'f' },
		]);
		assert.deepEqual(socialImageRefs({ data: {} }), []);
	});

	it('stops when either image is over the limit or cannot be read', async () => {
		const post = { seo: { image: 'w' }, data: { seo_image_square: 's' } };
		await assert.rejects(checkSocialImages(post, sizes({ w: 1_940_057, s: 1000 })), /seo\.image: 1940057 bytes/);
		await assert.rejects(checkSocialImages(post, sizes({ w: 1000, s: 1_000_000 })), /seo_image_square: 1000000 bytes/);
		await assert.rejects(checkSocialImages(post, sizes({ w: 1000 })), /seo_image_square: cannot be read/);
		await assert.rejects(checkSocialImages(post, sizes({ s: 1000 })), /seo\.image: cannot be read/);
		assert.equal((await checkSocialImages(post, sizes({ w: 1000, s: 999_999 }))).length, 2);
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
		return new Response(new Uint8Array(1234));
	}) as unknown as typeof fetch;
	const readBytes = emdashImageReader(base, 'token', fakeFetch);

	it('downloads the file behind a path, media id, media object or JSON string and counts it', async () => {
		for (const value of [
			file('a.png'),
			`${base}${file('a.png')}`,
			'01ARZ3NDEKTSV4RRFFQ69G5FAV',
			{ id: 'x', meta: { storageKey: 'a.png' } },
			JSON.stringify({ storageKey: 'a.png' }),
		]) {
			assert.equal(await readBytes(value), 1234, JSON.stringify(value));
		}
		assert.ok(calls.includes(`${base}${file('byid.png')}`));
	});

	it('fails on a missing file or an unrecognised value', async () => {
		await assert.rejects(readBytes(file('missing.png')), /404/);
		await assert.rejects(readBytes({}), /unrecognised/);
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

describe('publish paths are gated', () => {
	const item = { seo: { image: 'w' }, data: {} };
	const deps = (bytes: number) => ({ getContent: async () => ({ item }), readBytes: async () => bytes });

	it('the MCP helper stops content_publish and content_schedule, and leaves other tools alone', async () => {
		for (const tool of ['content_publish', 'content_schedule']) {
			await assert.rejects(checkPublishSocialImages('u', 't', tool, {}, deps(2_000_000) as never), /STOPPED/);
			await checkPublishSocialImages('u', 't', tool, {}, deps(1000) as never);
		}
		await checkPublishSocialImages('u', 't', 'content_update', {}, {
			getContent: async () => assert.fail('not read'),
		} as never);
	});

	/** The check must come before the first write (or publish) in each script. */
	for (const [script, check, write] of [
		['./promote-post-staging-to-production.mjs', 'await checkSocialImages({ data: payloadData', 'const mediaCache = new Map()'],
		['./promote-post-staging-to-production.mjs', 'await checkSocialImages(pending', '"content_publish"'],
		['./merge-staging-post-from-patch.mjs', 'await checkSocialImages({ data: mergedData', '"content_update", {'],
		['./merge-staging-post-from-patch.mjs', 'await checkSocialImages(pending', '"content_publish", {'],
		['./migrate-pt-content.mjs', 'await checkSocialImages(item', "mcp(url, token, 'content_update'"],
		['./emdash-mcp-tools-call.mjs', 'await checkPublishSocialImages(', 'await emdashMcpToolsCall('],
		['./generate-social-images.ts', 'await checkSocialImages(afterPut.item', 'await emdashContentPublishRest('],
		['./generate-social-images.ts', 'await checkSocialImages(\n', 'const seoPayload = { ...existingSeo, image: imageValue }'],
		['./generate-social-images.ts', 'assertSocialImageBytes(fileBuffer.byteLength', '/_emdash/api/media`'],
	] as const) {
		it(`${script} checks before ${write}`, () => {
			const source = read(script).replace(/\r\n/g, '\n');
			const at = source.indexOf(check);
			assert.ok(at >= 0, `missing ${check}`);
			assert.ok(at < source.lastIndexOf(write), `${check} must precede ${write}`);
		});
	}
});
