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
const { SchemaRegistry } = await import('emdash');
const { createDialect } = await import('emdash/db/sqlite');
const { EmDashRuntime: Runtime, waitForDeferredTasks } = await import('emdash/internal/plugin-test-runtime');
const { createSocialImageGate } = await import('../src/plugins/social-image-gate-policy.ts');

const file = (key: string) => `/_emdash/api/media/file/${key}`;
const SIZES: Record<string, number> = { 'ok.png': 300_000, 'big.png': 1_940_057 };
const bucket: SocialImageBucket = {
	head: async (key) => (key in SIZES ? { size: SIZES[key]!, httpMetadata: { contentType: 'image/png' } } : null),
};

describe('ft-social-image-gate in EmDash', () => {
	let runtime: EmDashRuntime;

	before(async () => {
		const database = { entrypoint: 'emdash/db/sqlite', config: { url: ':memory:' }, type: 'sqlite' as const };
		runtime = await Runtime.create({
			config: { database },
			plugins: [createSocialImageGate(() => bucket)],
			createDialect,
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
		const registry = new SchemaRegistry(runtime.db);
		await registry.createCollection({ slug: 'posts', label: 'Posts', supports: ['drafts', 'revisions', 'seo'], hasSeo: true });
		await registry.createField('posts', { slug: 'title', label: 'Title', type: 'string' });
		await registry.createField('posts', { slug: 'seo_image_square', label: 'Square', type: 'string' });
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

	it('does not run on a seo-only save of a published entry (the documented gap)', async () => {
		const id = await draft('ok.png');
		await runtime.handleContentPublish('posts', id);
		const updated = await runtime.handleContentUpdate('posts', id, { seo: { image: file('big.png') } });
		assert.ok(updated.success, JSON.stringify(updated));
	});
});
