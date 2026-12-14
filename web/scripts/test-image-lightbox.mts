import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	LIGHTBOX_LINK_SELECTOR,
	isPlainPrimaryClick,
	type LightboxClickLike,
} from '../src/lib/content/imageLightbox.ts';

const read = (rel: string) =>
	readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const click = (over: Partial<LightboxClickLike> = {}): LightboxClickLike => ({
	button: 0,
	metaKey: false,
	ctrlKey: false,
	shiftKey: false,
	altKey: false,
	defaultPrevented: false,
	...over,
});

describe('image lightbox click gate', () => {
	it('opens the viewer for a plain primary click or tap', () => {
		assert.equal(isPlainPrimaryClick(click()), true);
	});

	it('leaves modified and non-primary clicks to the link (new tab, download)', () => {
		for (const over of [
			{ button: 1 },
			{ button: 2 },
			{ metaKey: true },
			{ ctrlKey: true },
			{ shiftKey: true },
			{ altKey: true },
			{ defaultPrevented: true },
		]) {
			assert.equal(isPlainPrimaryClick(click(over)), false, JSON.stringify(over));
		}
	});
});

describe('image lightbox wiring and styles', () => {
	const view = read('../src/components/EmDashContentView.astro');
	const link = read('../src/components/ImageWithLink.astro');
	const enhancements = read('../src/lib/content/contentEnhancements.ts');

	it('targets the link class ImageWithLink renders', () => {
		const cls = LIGHTBOX_LINK_SELECTOR.replace(/^a\./, '');
		assert.match(link, new RegExp('class="' + cls + '"'));
	});

	it('is initialised with the other content enhancements', () => {
		assert.match(enhancements, /initImageLightbox\(contentRoot\)/);
	});

	it('sizes the viewer from the viewport, never from the image natural size', () => {
		const dialog = view.match(/dialog\.ft-lightbox\) \{([^}]+)\}/)?.[1] ?? '';
		assert.match(dialog, /position:\s*fixed/);
		assert.match(dialog, /inset:\s*0/);
		assert.match(dialog, /max-width:\s*100vw/);
		assert.match(dialog, /max-height:\s*100dvh/);
		const img = view.match(/\.ft-lightbox__img\) \{([^}]+)\}/)?.[1] ?? '';
		assert.match(img, /max-width:\s*100%/);
		assert.match(img, /max-height:\s*calc\(100dvh/);
		assert.match(img, /object-fit:\s*contain/);
		assert.doesNotMatch(img, /(?<![\w-])width:\s*\d+(px|vw)/);
	});
});
