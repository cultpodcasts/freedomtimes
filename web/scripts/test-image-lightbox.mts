import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	LIGHTBOX_DIALOG_CLASS,
	LIGHTBOX_LINK_SELECTOR,
	createImageLightbox,
	isDismissTarget,
	isPlainPrimaryClick,
	lightboxContentFor,
	shouldBlockTouchMove,
	lightboxLabelFor,
	shouldIntercept,
	type LightboxClickLike,
	type LightboxDocument,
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

/**
 * A small fake DOM: just the element behaviour createImageLightbox and lightboxContentFor use
 * (createElement, append, attributes, class lookups, bubbling click/close events, focus, and a
 * <dialog> whose showModal() throws when already open, as the real one does).
 */
interface FakeEvent {
	target: FakeElement;
	type: string;
	defaultPrevented: boolean;
	preventDefault(): void;
	touches?: { length: number };
}

class FakeElement {
	readonly tagName: string;
	parent: FakeElement | null = null;
	readonly children: FakeElement[] = [];
	readonly attributes = new Map<string, string>();
	readonly listeners = new Map<string, Array<(event: FakeEvent) => void>>();
	readonly listenerOptions = new Map<string, unknown>();
	readonly style: Record<string, string> = { overflow: '' };
	className = '';
	textContent: string | null = '';
	hidden = false;
	type = '';
	focusCalls = 0;
	open = false;
	showModalCalls = 0;

	constructor(tagName: string) {
		this.tagName = tagName.toLowerCase();
	}

	get isConnected(): boolean {
		let node: FakeElement | null = this;
		while (node.parent) node = node.parent;
		return node.tagName === '#document';
	}

	append(...nodes: FakeElement[]): void {
		for (const node of nodes) {
			node.parent = this;
			this.children.push(node);
		}
	}

	appendChild(node: FakeElement): FakeElement {
		this.append(node);
		return node;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, String(value));
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	removeAttribute(name: string): void {
		this.attributes.delete(name);
	}

	contains(other: unknown): boolean {
		let node = other instanceof FakeElement ? other : null;
		while (node) {
			if (node === this) return true;
			node = node.parent;
		}
		return false;
	}

	private matches(selector: string): boolean {
		return selector.startsWith('.') ? this.className.split(/\s+/).includes(selector.slice(1)) : this.tagName === selector;
	}

	querySelector(selector: string): FakeElement | null {
		for (const child of this.children) {
			if (child.matches(selector)) return child;
			const found = child.querySelector(selector);
			if (found) return found;
		}
		return null;
	}

	closest(selector: string): FakeElement | null {
		let node: FakeElement | null = this;
		while (node) {
			if (node.matches(selector)) return node;
			node = node.parent;
		}
		return null;
	}

	addEventListener(type: string, listener: (event: FakeEvent) => void, options?: unknown): void {
		if (options !== undefined) this.listenerOptions.set(type, options);
		const list = this.listeners.get(type) ?? [];
		list.push(listener);
		this.listeners.set(type, list);
	}

	/** Dispatches an event at this element and bubbles it to its ancestors; returns the event. */
	dispatch(type: string, extra: Record<string, unknown> = {}): FakeEvent {
		const event: FakeEvent = {
			target: this,
			type,
			defaultPrevented: false,
			preventDefault() {
				event.defaultPrevented = true;
			},
			...extra,
		};
		let node: FakeElement | null = this;
		while (node) {
			for (const listener of node.listeners.get(type) ?? []) listener(event);
			node = node.parent;
		}
		return event;
	}

	/** A touchmove with the given number of fingers; true when the viewer cancelled it. */
	touchMove(fingers: number): boolean {
		return this.dispatch('touchmove', { touches: { length: fingers } }).defaultPrevented;
	}

	click(): void {
		this.dispatch('click');
	}

	focus(): void {
		this.focusCalls++;
	}

	showModal(): void {
		if (this.open) {
			throw new Error('InvalidStateError: the dialog is already open');
		}
		this.open = true;
		this.showModalCalls++;
	}

	close(): void {
		if (!this.open) return;
		this.open = false;
		this.dispatch('close');
	}

	/** What the browser does on Escape for a modal dialog: cancel, then close. */
	pressEscape(): void {
		this.dispatch('cancel');
		this.close();
	}
}

function fakeDocument() {
	const root = new FakeElement('#document');
	const html = new FakeElement('html');
	const body = new FakeElement('body');
	root.append(html);
	html.append(body);
	const doc = {
		createElement: (tag: string) => new FakeElement(tag),
		body,
		documentElement: html,
	};
	return { doc, body, html };
}

/** An article figure: <figure><a class="emdash-image-link" href><img alt></a><figcaption></figure>. */
function imageLink(opts: { href?: string; alt?: string; caption?: string } = {}) {
	const figure = new FakeElement('figure');
	const link = new FakeElement('a');
	link.className = 'emdash-image-link';
	if (opts.href !== undefined) link.setAttribute('href', opts.href);
	const img = new FakeElement('img');
	if (opts.alt !== undefined) img.setAttribute('alt', opts.alt);
	link.append(img);
	figure.append(link);
	if (opts.caption !== undefined) {
		const cap = new FakeElement('figcaption');
		cap.textContent = opts.caption;
		figure.append(cap);
	}
	return link;
}

function setup(viewport = { scale: 1 }) {
	const { doc, body, html } = fakeDocument();
	const lightbox = createImageLightbox(doc as unknown as LightboxDocument, { viewportScale: () => viewport.scale });
	const dialog = lightbox.dialog as unknown as FakeElement;
	const part = (cls: string) => {
		const el = dialog.querySelector('.' + cls);
		assert.ok(el, 'missing .' + cls);
		return el;
	};
	return {
		lightbox,
		body,
		html,
		dialog,
		img: part('ft-lightbox__img'),
		caption: part('ft-lightbox__caption'),
		figure: part('ft-lightbox__figure'),
		close: part('ft-lightbox__close'),
		viewport,
		open: (link: FakeElement) => lightbox.open(link as unknown as HTMLAnchorElement),
	};
}

describe('image lightbox click gate', () => {
	it('opens the viewer for a plain primary click or tap', () => {
		assert.equal(isPlainPrimaryClick(click()), true);
		assert.equal(shouldIntercept(click(), imageLink({ href: '/m/a.jpg' })), true);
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
			assert.equal(shouldIntercept(click(over), imageLink({ href: '/m/a.jpg' })), false, JSON.stringify(over));
		}
	});

	it('ignores clicks that are not on an image link', () => {
		assert.equal(shouldIntercept(click(), null), false);
	});
});

describe('image lightbox content', () => {
	it('shows the full media URL, the image alt and the figure caption', () => {
		assert.deepEqual(
			lightboxContentFor(imageLink({ href: ' /media/full.jpg ', alt: ' A protest outside the court ', caption: '  Photo: Example News  ' })),
			{ src: '/media/full.jpg', alt: 'A protest outside the court', caption: 'Photo: Example News' },
		);
	});

	it('has an empty alt and caption when the image has none', () => {
		assert.deepEqual(lightboxContentFor(imageLink({ href: '/m/a.jpg' })), { src: '/m/a.jpg', alt: '', caption: '' });
	});

	it('has nothing to show for a link without an href', () => {
		assert.equal(lightboxContentFor(imageLink({ alt: 'x' })), null);
		assert.equal(lightboxContentFor(imageLink({ href: '   ' })), null);
	});

	it('blocks only single-finger, unzoomed drags outside the caption', () => {
		const caption = new FakeElement('figcaption');
		const inner = new FakeElement('span');
		caption.append(inner);
		const other = new FakeElement('img');
		assert.equal(shouldBlockTouchMove(1, other, caption, 1), true);
		assert.equal(shouldBlockTouchMove(1, inner, caption, 1), false);
		assert.equal(shouldBlockTouchMove(2, other, caption, 1), false);
		assert.equal(shouldBlockTouchMove(1, other, caption, 1.5), false);
		assert.equal(shouldBlockTouchMove(0, other, caption, 1), false);
	});

	it('names the dialog after the image', () => {
		assert.equal(lightboxLabelFor('A protest'), 'Image: A protest');
		assert.equal(lightboxLabelFor('  '), 'Image viewer');
	});

	it('dismisses only on the backdrop, the empty figure padding or the close button', () => {
		const dialog = new FakeElement('dialog');
		const figure = new FakeElement('figure');
		const close = new FakeElement('button');
		const glyph = new FakeElement('span');
		close.append(glyph);
		const img = new FakeElement('img');
		const caption = new FakeElement('figcaption');
		const captionLink = new FakeElement('a');
		caption.append(captionLink);
		figure.append(img, caption);
		dialog.append(close, figure);
		const parts = { dialog, figure, close };
		assert.equal(isDismissTarget(dialog, parts), true);
		assert.equal(isDismissTarget(figure, parts), true);
		assert.equal(isDismissTarget(close, parts), true);
		assert.equal(isDismissTarget(glyph, parts), true);
		assert.equal(isDismissTarget(img, parts), false);
		assert.equal(isDismissTarget(caption, parts), false);
		assert.equal(isDismissTarget(captionLink, parts), false);
		assert.equal(isDismissTarget(null, parts), false);
	});
});

describe('image lightbox behaviour (fake DOM)', () => {
	it('builds one dialog in the body with a labelled close button', () => {
		const ui = setup();
		assert.equal(ui.dialog.tagName, 'dialog');
		assert.equal(ui.dialog.className, LIGHTBOX_DIALOG_CLASS);
		assert.equal(ui.dialog.parent, ui.body);
		assert.equal(ui.close.getAttribute('aria-label'), 'Close image');
		assert.equal(ui.dialog.open, false);
	});

	it('opens with the image, alt, caption and an accessible name, and locks page scroll', () => {
		const ui = setup();
		ui.html.style.overflow = 'auto';
		const link = imageLink({ href: '/media/full.jpg', alt: 'A protest', caption: 'Photo: Example News' });
		assert.equal(ui.open(link), true);
		assert.equal(ui.dialog.open, true);
		assert.equal(ui.img.getAttribute('src'), '/media/full.jpg');
		assert.equal(ui.img.getAttribute('alt'), 'A protest');
		assert.equal(ui.caption.textContent, 'Photo: Example News');
		assert.equal(ui.caption.hidden, false);
		assert.equal(ui.dialog.getAttribute('aria-label'), 'Image: A protest');
		assert.equal(ui.html.style.overflow, 'hidden');
	});

	it('hides an empty caption', () => {
		const ui = setup();
		ui.open(imageLink({ href: '/m/a.jpg', alt: '' }));
		assert.equal(ui.caption.hidden, true);
		assert.equal(ui.dialog.getAttribute('aria-label'), 'Image viewer');
	});

	it('does nothing for a link without an href', () => {
		const ui = setup();
		assert.equal(ui.open(imageLink({ alt: 'x' })), false);
		assert.equal(ui.dialog.open, false);
		assert.equal(ui.html.style.overflow, '');
	});

	it('ignores a second open while already open (no InvalidStateError)', () => {
		const ui = setup();
		ui.open(imageLink({ href: '/m/a.jpg' }));
		assert.doesNotThrow(() => ui.open(imageLink({ href: '/m/b.jpg' })));
		assert.equal(ui.dialog.showModalCalls, 1);
		assert.equal(ui.img.getAttribute('src'), '/m/a.jpg');
	});

	for (const [how, act] of [
		['the close button', (ui: ReturnType<typeof setup>) => ui.close.click()],
		['a backdrop tap', (ui: ReturnType<typeof setup>) => ui.dialog.click()],
		['a tap on the figure padding', (ui: ReturnType<typeof setup>) => ui.figure.click()],
		['Escape', (ui: ReturnType<typeof setup>) => ui.dialog.pressEscape()],
		['close()', (ui: ReturnType<typeof setup>) => ui.lightbox.close()],
	] as const) {
		it('closes on ' + how + ', restores page scroll and returns focus to the image link', () => {
			const ui = setup();
			ui.html.style.overflow = 'auto';
			const link = imageLink({ href: '/m/a.jpg', alt: 'A' });
			ui.open(link);
			act(ui);
			assert.equal(ui.dialog.open, false);
			assert.equal(ui.img.getAttribute('src'), null);
			assert.equal(ui.html.style.overflow, 'auto');
			assert.equal(link.focusCalls, 1);
		});
	}

	it('stays open on a tap on the image or the caption (scrolling the caption)', () => {
		const ui = setup();
		ui.open(imageLink({ href: '/m/a.jpg', caption: 'A long caption' }));
		ui.img.click();
		ui.caption.click();
		assert.equal(ui.dialog.open, true);
	});

	it('stops one-finger drags behind the viewer (iOS < 16 rubber-banding) but not caption scrolling or pinch-zoom', () => {
		const ui = setup();
		ui.open(imageLink({ href: '/m/a.jpg', caption: 'A long caption' }));
		assert.deepEqual(ui.dialog.listenerOptions.get('touchmove'), { passive: false });
		assert.equal(ui.dialog.touchMove(1), true, 'backdrop drag cancelled');
		assert.equal(ui.figure.touchMove(1), true, 'figure padding drag cancelled');
		assert.equal(ui.img.touchMove(1), true, 'image drag cancelled');
		assert.equal(ui.caption.touchMove(1), false, 'caption scroll kept');
		assert.equal(ui.img.touchMove(2), false, 'pinch-zoom kept');
		ui.viewport.scale = 2;
		assert.equal(ui.img.touchMove(1), false, 'panning a pinch-zoomed page kept');
	});

	it('can be opened again after closing', () => {
		const ui = setup();
		ui.open(imageLink({ href: '/m/a.jpg' }));
		ui.dialog.pressEscape();
		assert.equal(ui.open(imageLink({ href: '/m/b.jpg', alt: 'B' })), true);
		assert.equal(ui.img.getAttribute('src'), '/m/b.jpg');
		assert.equal(ui.dialog.getAttribute('aria-label'), 'Image: B');
	});
});

describe('image lightbox wiring and fit', () => {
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

	it('caps the image at the viewport height with a vh fallback before dvh (old WebViews drop dvh)', () => {
		const img = view.match(/\.ft-lightbox__img\) \{([^}]+)\}/)?.[1] ?? '';
		assert.match(img, /max-height:\s*calc\(100vh - 5rem\);[\s\S]*max-height:\s*calc\(100dvh - 5rem\);/);
	});
});
