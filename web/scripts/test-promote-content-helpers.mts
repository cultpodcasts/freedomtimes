import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	SEO_IMAGE_SQUARE_FIELD,
	planSquareCardPromotion,
	remapSeoImageSquare,
	resolvePublishRev,
	schemaFieldSlugs,
	storageKeyFromMediaPath,
	weeklySlugCreateRefusal,
} from './lib/promote-content-helpers.mjs';

describe('storageKeyFromMediaPath', () => {
	it('extracts the key from an admin file path and rejects anything else', () => {
		assert.equal(storageKeyFromMediaPath('/_emdash/api/media/file/01ABC.png'), '01ABC.png');
		assert.equal(storageKeyFromMediaPath('/_emdash/api/media/file/a%20b.png?x=1'), 'a b.png');
		assert.equal(storageKeyFromMediaPath('/uploads/a.png'), null);
		assert.equal(storageKeyFromMediaPath(null), null);
	});
});

describe('schemaFieldSlugs', () => {
	it('reads array and object field lists at the root, under item, or under collection', () => {
		assert.deepEqual([...schemaFieldSlugs({ fields: [{ slug: 'a' }, { name: 'b' }, 'c'] })!], ['a', 'b', 'c']);
		assert.deepEqual([...schemaFieldSlugs({ item: { fields: [{ slug: 'a' }] } })!], ['a']);
		assert.deepEqual([...schemaFieldSlugs({ collection: { fields: { x: {}, y: {} } } })!], ['x', 'y']);
	});
	it('returns null for an unrecognised shape', () => {
		assert.equal(schemaFieldSlugs(null), null);
		assert.equal(schemaFieldSlugs({ nope: 1 }), null);
	});
});

describe('planSquareCardPromotion', () => {
	const withCard = { [SEO_IMAGE_SQUARE_FIELD]: '/_emdash/api/media/file/sq.png' };

	it('keeps the field when production has it', async () => {
		const plan = await planSquareCardPromotion(withCard, async () => ({ fields: [{ slug: SEO_IMAGE_SQUARE_FIELD }] }));
		assert.deepEqual(plan, { action: 'keep' });
	});

	it('drops the field with a clear warning when production lacks it', async () => {
		const plan = await planSquareCardPromotion(withCard, async () => ({ fields: [{ slug: 'title' }] }));
		assert.equal(plan.action, 'drop');
		assert.match(plan.warning!, /seo_image_square/);
		assert.match(plan.warning!, /migration/);
	});

	it('does not read the schema when the post has no square card', async () => {
		let calls = 0;
		const read = async () => {
			calls += 1;
			return { fields: [] };
		};
		assert.deepEqual(await planSquareCardPromotion({}, read), { action: 'keep' });
		assert.deepEqual(await planSquareCardPromotion({ [SEO_IMAGE_SQUARE_FIELD]: null }, read), { action: 'keep' });
		assert.equal(calls, 0);
	});

	it('fails closed (nothing written) when the schema cannot be read or understood', async () => {
		await assert.rejects(
			planSquareCardPromotion(withCard, async () => {
				throw new Error('boom');
			}),
			/Cannot verify.*boom/,
		);
		await assert.rejects(planSquareCardPromotion(withCard, async () => ({ weird: true })), /unrecognised/);
	});
});

describe('remapSeoImageSquare', () => {
	it('uploads via ensureFile and rewrites the path to the production path', async () => {
		const calls: Array<[string, string]> = [];
		const data: Record<string, unknown> = { [SEO_IMAGE_SQUARE_FIELD]: '/_emdash/api/media/file/stg.png' };
		await remapSeoImageSquare(data, async (key, filename) => {
			calls.push([key, filename]);
			return { prodPath: '/_emdash/api/media/file/prod.png' };
		});
		assert.deepEqual(calls, [['stg.png', 'promoted-og-square.png']]);
		assert.equal(data[SEO_IMAGE_SQUARE_FIELD], '/_emdash/api/media/file/prod.png');
	});

	it('leaves a missing, non-string or non-file-path value untouched', async () => {
		const never = async () => {
			throw new Error('must not upload');
		};
		for (const value of [undefined, null, { id: 'x' }, '/uploads/sq.png', 'bare-id']) {
			const data: Record<string, unknown> = value === undefined ? {} : { [SEO_IMAGE_SQUARE_FIELD]: value };
			await remapSeoImageSquare(data, never);
			assert.equal(data[SEO_IMAGE_SQUARE_FIELD], value);
		}
	});
});

describe('resolvePublishRev', () => {
	const never = async () => {
		throw new Error('must not refetch');
	};
	it('prefers the _rev content_update returned (root or item)', async () => {
		assert.equal(await resolvePublishRev({ _rev: 'r1' }, never), 'r1');
		assert.equal(await resolvePublishRev({ item: { _rev: 'r2' } }, never), 'r2');
	});
	it('falls back to a fresh content_get', async () => {
		assert.equal(await resolvePublishRev({}, async () => ({ _rev: 'r3' })), 'r3');
		assert.equal(await resolvePublishRev(undefined, async () => ({ _rev: 'r4' })), 'r4');
	});
	it('throws when no _rev can be resolved', async () => {
		await assert.rejects(resolvePublishRev({}, async () => ({})), /Could not resolve _rev/);
	});
});

describe('weeklySlugCreateRefusal (promote slug guard)', () => {
	it('refuses to CREATE a production weekly at an edition-id slug', () => {
		const msg = weeklySlugCreateRefusal({ collection: 'posts', slug: 'weekly-summary-13-december-2026', existsOnProduction: false });
		assert.ok(msg);
		assert.match(msg!, /REFUSED/);
		assert.match(msg!, /weekly-summary-13-december-2026/);
		assert.match(msg!, /cult-news-\{d\}-\{month\}-\{yyyy\}/);
	});
	it('allows updating a production weekly that already lives at an edition-id slug', () => {
		assert.equal(weeklySlugCreateRefusal({ collection: 'posts', slug: 'weekly-summary-1-november-2026', existsOnProduction: true }), null);
	});
	it('allows public weekly slugs and ordinary posts, created or updated', () => {
		for (const existsOnProduction of [false, true]) {
			assert.equal(weeklySlugCreateRefusal({ collection: 'posts', slug: 'vivarium-novum-reiki-sspx-resistance-belief-coding-cult-news-13-december-2026', existsOnProduction }), null);
			assert.equal(weeklySlugCreateRefusal({ collection: 'posts', slug: 'opus-dei-spain-investigation', existsOnProduction }), null);
		}
	});
	it('only applies to posts', () => {
		assert.equal(weeklySlugCreateRefusal({ collection: 'pages', slug: 'weekly-summary-x', existsOnProduction: false }), null);
	});
});

describe('weeklySlugCreateRefusal: duplicate edition', () => {
	const PUB = 'vivarium-novum-novara-bestie-cult-news-6-december-2026';
	it('refuses creating a public-slug weekly when production has the same week at its edition id', () => {
		const msg = weeklySlugCreateRefusal({ collection: 'posts', slug: PUB, existsOnProduction: false, editionIdExistsOnProduction: true });
		assert.ok(msg);
		assert.match(msg!, /weekly-summary-6-december-2026/);
		assert.match(msg!, /second weekly/);
	});
	it('allows it when the edition id is not on production, or when updating the public slug', () => {
		assert.equal(weeklySlugCreateRefusal({ collection: 'posts', slug: PUB, existsOnProduction: false, editionIdExistsOnProduction: false }), null);
		assert.equal(weeklySlugCreateRefusal({ collection: 'posts', slug: PUB, existsOnProduction: true, editionIdExistsOnProduction: true }), null);
	});
});
