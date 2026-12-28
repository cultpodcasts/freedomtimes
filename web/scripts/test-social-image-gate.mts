/**
 * The `ft-social-image-gate` plugin in a real EmDash runtime (the installed version, SQLite in
 * memory): publish and schedule are refused for an oversize share image (#258).
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { after, before, describe, it } from 'node:test';
import type { EmDashRuntime } from 'emdash/internal/plugin-test-runtime';

import type { SocialImageBucket } from '../src/plugins/social-image-gate-policy.ts';

// EmDash imports modules that only its Vite build provides, so stub them before loading it.
register(new URL('./lib/emdash-virtual-stub-loader.mjs', import.meta.url));
const { MediaRepository, SchemaRegistry } = await import('emdash');
const { createDialect } = await import('emdash/db/sqlite');
const { EmDashRuntime: Runtime, waitForDeferredTasks } = await import('emdash/internal/plugin-test-runtime');
const { createSocialImageGate } = await import('../src/plugins/social-image-gate-policy.ts');

const file = (key: string) => `/_emdash/api/media/file/${key}`;
const SIZES: Record<string, number> = { 'ok.png': 300_000, 'big.png': 1_940_057 };
const bucket: SocialImageBucket = {
	head: async (key) => (key in SIZES ? { size: SIZES[key]!, httpMetadata: { contentType: 'image/png' } } : null),
};

/** EmDash's media storage, read when an image is referenced by media id only. */
const storage = {
	download: async (key: string) => ({
		body: new Blob([new Uint8Array(SIZES[key]!)]).stream(),
		contentType: 'image/png',
		size: SIZES[key]!,
	}),
};

describe('ft-social-image-gate in EmDash', () => {
	let runtime: EmDashRuntime;

	before(async () => {
		const database = { entrypoint: 'emdash/db/sqlite', config: { url: ':memory:' }, type: 'sqlite' as const };
		runtime = await Runtime.create({
			config: { database, storage: { entrypoint: 'test', config: {} } },
			plugins: [createSocialImageGate(() => bucket)],
			createDialect,
			createStorage: () => storage as never,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
		const registry = new SchemaRegistry(runtime.db);
		await registry.createCollection({ slug: 'posts', label: 'Posts', supports: ['drafts', 'revisions', 'seo'], hasSeo: true });
		await registry.createField('posts', { slug: 'title', label: 'Title', type: 'string' });
		await registry.createField('posts', { slug: 'seo_image_square', label: 'Square', type: 'string' });
		await registry.createField('posts', { slug: 'social_image', label: 'Social', type: 'image' });
	});

	after(async () => {
		await waitForDeferredTasks();
		await runtime.db.destroy();
	});

	async function draft(wide: string, square = 'ok.png') {
		const created = await runtime.handleContentCreate('posts', {
			data: { title: 'T', seo_image_square: file(square) },
			seo: { image: file(wide) },
		});
		assert.ok(created.success, JSON.stringify(created));
		return created.data.item.id;
	}

	it('publishes and schedules when both images are under the limit', async () => {
		const published = await runtime.handleContentPublish('posts', await draft('ok.png'));
		assert.ok(published.success, JSON.stringify(published));
		const later = new Date(Date.now() + 86_400_000).toISOString();
		const scheduled = await runtime.handleContentSchedule('posts', await draft('ok.png'), later);
		assert.ok(scheduled.success, JSON.stringify(scheduled));
	});

	for (const [name, wide, square, reason] of [
		['an oversize seo.image', 'big.png', 'ok.png', /seo\.image: 1940057 bytes/],
		['an oversize square image', 'ok.png', 'big.png', /seo_image_square: 1940057 bytes/],
		['an image that cannot be read', 'gone.png', 'ok.png', /seo\.image: cannot be read/],
	] as const) {
		it(`refuses to publish or schedule ${name}`, async () => {
			const id = await draft(wide, square);
			const later = new Date(Date.now() + 86_400_000).toISOString();
			for (const result of [
				await runtime.handleContentPublish('posts', id),
				await runtime.handleContentSchedule('posts', id, later),
			]) {
				assert.equal(result.success, false);
				assert.match(result.success ? '' : result.error.message, reason);
			}
		});
	}

	/** A ready media item, referenced the ways the site accepts an id with no file path. */
	async function mediaId(key: string) {
		const item = await new MediaRepository(runtime.db).create({
			filename: key,
			mimeType: 'image/png',
			size: SIZES[key]!,
			storageKey: key,
			status: 'ready',
		});
		return item.id;
	}

	const BY_ID = {
		'a local media object': async (id: string) => create({ social_image: { provider: 'local', id } }),
		'a bare id': async (id: string) => create({ social_image: id }),
		'a bare id in the seo row': async (id: string) => {
			const entry = await create({}, file('ok.png'));
			await runtime.db.updateTable('_emdash_seo' as never).set({ seo_image: id } as never).where('content_id' as never, '=', entry as never).execute();
			return entry;
		},
	};

	async function create(data: Record<string, unknown>, seoImage?: string) {
		const created = await runtime.handleContentCreate('posts', {
			data: { title: 'T', ...data },
			...(seoImage ? { seo: { image: seoImage } } : {}),
		});
		assert.ok(created.success, JSON.stringify(created));
		return created.data.item.id;
	}

	for (const [shape, entryWith] of Object.entries(BY_ID)) {
		it(`publishes a small image given as ${shape}`, async () => {
			const published = await runtime.handleContentPublish('posts', await entryWith(await mediaId('ok.png')));
			assert.ok(published.success, JSON.stringify(published));
		});

		it(`refuses an oversize image given as ${shape}`, async () => {
			const published = await runtime.handleContentPublish('posts', await entryWith(await mediaId('big.png')));
			assert.equal(published.success, false);
			assert.match(published.success ? '' : published.error.message, /1940057 bytes/);
		});
	}

	it('does not run on a seo-only save of a published entry (the documented gap)', async () => {
		const id = await draft('ok.png');
		await runtime.handleContentPublish('posts', id);
		const updated = await runtime.handleContentUpdate('posts', id, { seo: { image: file('big.png') } });
		assert.ok(updated.success, JSON.stringify(updated));
	});
});
