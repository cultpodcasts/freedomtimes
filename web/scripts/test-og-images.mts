import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readSquareSocialImageSrc } from '../src/lib/content/socialImage.ts';
import {
	OG_SQUARE_HEIGHT,
	OG_SQUARE_WIDTH,
	OG_WIDE_HEIGHT,
	OG_WIDE_WIDTH,
	SEO_IMAGE_SQUARE_FIELD,
	buildOgImageList,
	twitterImageSrc,
	type OgImageSpec,
} from '../src/lib/seo/og-images.ts';

const wide: OgImageSpec = {
	src: 'https://freedomtimes.news/_emdash/api/media/file/wide.png',
	width: OG_WIDE_WIDTH,
	height: OG_WIDE_HEIGHT,
	alt: 'wide',
};
const square: OgImageSpec = {
	src: 'https://freedomtimes.news/_emdash/api/media/file/square.png',
	width: OG_SQUARE_WIDTH,
	height: OG_SQUARE_HEIGHT,
	alt: 'square',
};

describe('buildOgImageList', () => {
	it('emits the wide card first and the square card second', () => {
		const list = buildOgImageList(wide, square);
		assert.equal(list.length, 2);
		assert.equal(list[0]?.src, wide.src);
		assert.equal(list[0]?.width, 1200);
		assert.equal(list[0]?.height, 675);
		assert.equal(list[1]?.src, square.src);
		assert.equal(list[1]?.width, 1200);
		assert.equal(list[1]?.height, 1200);
	});

	it('falls back to the wide card only when the square is missing, empty, or the same file', () => {
		assert.deepEqual(buildOgImageList(wide, null).map((i) => i.src), [wide.src]);
		assert.deepEqual(buildOgImageList(wide, { ...square, src: '   ' }).map((i) => i.src), [wide.src]);
		assert.deepEqual(buildOgImageList(wide, { ...square, src: wide.src }).map((i) => i.src), [wide.src]);
		assert.deepEqual(buildOgImageList(null, square), [square]);
		assert.deepEqual(buildOgImageList(null, null), []);
	});
});

describe('twitterImageSrc', () => {
	it('always uses the wide card, never the square, so X and Bluesky keep the 1200x675 preview', () => {
		assert.equal(twitterImageSrc(wide, square), wide.src);
		assert.equal(twitterImageSrc(wide, null), wide.src);
		assert.equal(twitterImageSrc(null, square), null);
	});
});

describe('readSquareSocialImageSrc', () => {
	it('reads the seo_image_square file path and ignores a missing field', () => {
		assert.equal(SEO_IMAGE_SQUARE_FIELD, 'seo_image_square');
		assert.equal(
			readSquareSocialImageSrc({ seo_image_square: '/_emdash/api/media/file/01SQUARE.png' }),
			'/_emdash/api/media/file/01SQUARE.png',
		);
		assert.equal(readSquareSocialImageSrc({}), null);
		assert.equal(readSquareSocialImageSrc(null), null);
	});
});
