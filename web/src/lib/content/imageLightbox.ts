/**
 * In-page image viewer for inline article images.
 *
 * Inline images are wrapped in `<a class="emdash-image-link" href="<full media>" target="_blank">`
 * (see ImageWithLink.astro). Left alone, a tap on a phone opens the raw file as a
 * standalone image document: mobile browsers lay that out at the file's natural
 * pixel size (a 1280px wide photo on a ~360px wide viewport), so it opens zoomed in
 * and runs off screen. Instead, a plain tap opens the image in a full-viewport
 * <dialog> that fits the screen (object-fit: contain). The link stays as the
 * no-JS fallback, and modified clicks (new tab, new window, download) still use it.
 *
 * The decisions (what to show, which clicks to take, which taps dismiss) are pure
 * helpers; the DOM wiring is `createImageLightbox(doc)`, which only uses a small
 * slice of the DOM so tests can drive it with a fake document
 * (web/scripts/test-image-lightbox.mts).
 */

export const LIGHTBOX_LINK_SELECTOR = 'a.emdash-image-link';
export const LIGHTBOX_DIALOG_CLASS = 'ft-lightbox';

/** Minimal shape of the click event fields we read (keeps this testable without a DOM). */
export interface LightboxClickLike {
	button: number;
	metaKey: boolean;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	defaultPrevented: boolean;
}

/** True for a plain primary click or tap; false for modified clicks that should keep the link. */
export function isPlainPrimaryClick(event: LightboxClickLike): boolean {
	return (
		!event.defaultPrevented
		&& event.button === 0
		&& !event.metaKey
		&& !event.ctrlKey
		&& !event.shiftKey
		&& !event.altKey
	);
}

/** True when a click should open the viewer instead of following the image link. */
export function shouldIntercept(event: LightboxClickLike, link: unknown): boolean {
	return link != null && isPlainPrimaryClick(event);
}

/** The parts of an image link we read. */
export interface LightboxLinkLike {
	getAttribute(name: string): string | null;
	querySelector(selector: 'img'): { getAttribute(name: string): string | null } | null;
	closest(selector: 'figure'): { querySelector(selector: 'figcaption'): { textContent: string | null } | null } | null;
}

export interface LightboxContent {
	/** Full-size media URL (the link's href). */
	src: string;
	/** The inline image's alt text ('' when it has none). */
	alt: string;
	/** The figure's caption text, trimmed ('' when there is none). */
	caption: string;
}

/** What the viewer shows for a link, or null when the link has no href to show. */
export function lightboxContentFor(link: LightboxLinkLike): LightboxContent | null {
	const src = link.getAttribute('href')?.trim() ?? '';
	if (!src) {
		return null;
	}
	return {
		src,
		alt: link.querySelector('img')?.getAttribute('alt')?.trim() ?? '',
		caption: link.closest('figure')?.querySelector('figcaption')?.textContent?.trim() ?? '',
	};
}

/** Accessible name of the open dialog: names the image when it has alt text. */
export function lightboxLabelFor(alt: string): string {
	const text = alt.trim();
	return text ? 'Image: ' + text : 'Image viewer';
}

/** Something that can tell whether it contains a node (Element / Node). */
interface ContainsLike {
	contains(other: unknown): boolean;
}

/**
 * True when a click inside the dialog should close it: a tap on the dialog itself or on the
 * empty figure padding (both read as the dark backdrop around the image), or on the close button.
 * Taps on the image and on the (scrollable) caption keep the viewer open.
 */
export function isDismissTarget(
	target: unknown,
	parts: { dialog: unknown; figure: unknown; close: ContainsLike },
): boolean {
	if (target == null) {
		return false;
	}
	return target === parts.dialog || target === parts.figure || parts.close.contains(target);
}

/**
 * True when a touchmove inside the open viewer should be cancelled. iOS Safari before 16 ignores
 * overflow: hidden on the root and rubber-bands the page behind a modal dialog; cancelling a
 * one-finger drag outside the caption stops that. The caption keeps its own scrolling, two-finger
 * pinch-zoom is never touched, and once the page is pinch-zoomed (scale > 1) one-finger panning is
 * left alone so a zoomed image can still be explored.
 */
export function shouldBlockTouchMove(
	touchCount: number,
	target: unknown,
	caption: ContainsLike,
	viewportScale: number,
): boolean {
	return touchCount === 1 && viewportScale <= 1.01 && !caption.contains(target);
}

/** Current pinch-zoom scale of the visual viewport (1 when the browser has no visualViewport). */
function currentViewportScale(): number {
	return typeof visualViewport !== 'undefined' && visualViewport ? visualViewport.scale : 1;
}

/** The DOM slice createImageLightbox uses (a real Document satisfies it). */
export type LightboxDocument = Pick<Document, 'createElement' | 'body' | 'documentElement'>;

export interface ImageLightbox {
	readonly dialog: HTMLDialogElement;
	/**
	 * Opens the viewer for an image link. Returns false when there is nothing to show (the link is
	 * then left to the browser). A call while the viewer is already open is a no-op that returns true.
	 */
	open(link: HTMLAnchorElement): boolean;
	close(): void;
}

/** Builds the viewer dialog, appends it to the body and wires its events. */
export function createImageLightbox(
	doc: LightboxDocument,
	options: { viewportScale?: () => number } = {},
): ImageLightbox {
	const viewportScale = options.viewportScale ?? currentViewportScale;
	const dialog = doc.createElement('dialog');
	dialog.className = LIGHTBOX_DIALOG_CLASS;
	dialog.setAttribute('aria-label', lightboxLabelFor(''));

	const close = doc.createElement('button');
	close.type = 'button';
	close.className = 'ft-lightbox__close';
	close.setAttribute('aria-label', 'Close image');
	close.textContent = '\u00d7';

	const figure = doc.createElement('figure');
	figure.className = 'ft-lightbox__figure';
	const img = doc.createElement('img');
	img.className = 'ft-lightbox__img';
	img.setAttribute('decoding', 'async');
	const caption = doc.createElement('figcaption');
	caption.className = 'ft-lightbox__caption';
	figure.append(img, caption);
	dialog.append(close, figure);

	let opener: HTMLElement | null = null;
	// iOS Safari keeps scrolling the page under a modal <dialog>; lock the root while open.
	let savedRootOverflow: string | null = null;

	dialog.addEventListener('click', (event) => {
		if (isDismissTarget(event.target, { dialog, figure, close })) {
			dialog.close();
		}
	});
	// Not passive: preventDefault() must be allowed to cancel the drag (iOS < 16 rubber-banding).
	dialog.addEventListener(
		'touchmove',
		(event) => {
			const touch = event as TouchEvent;
			if (shouldBlockTouchMove(touch.touches?.length ?? 0, touch.target, caption, viewportScale())) {
				touch.preventDefault();
			}
		},
		{ passive: false },
	);
	// Escape fires the dialog's native cancel then close, so it lands here too.
	dialog.addEventListener('close', () => {
		img.removeAttribute('src');
		if (savedRootOverflow !== null) {
			doc.documentElement.style.overflow = savedRootOverflow;
			savedRootOverflow = null;
		}
		const returnTo = opener;
		opener = null;
		returnTo?.focus({ preventScroll: true });
	});

	doc.body.appendChild(dialog);

	return {
		dialog,
		open(link) {
			if (dialog.open) {
				return true; // already showing; showModal() on an open dialog throws InvalidStateError
			}
			const content = lightboxContentFor(link);
			if (!content) {
				return false;
			}
			img.setAttribute('alt', content.alt);
			img.setAttribute('src', content.src);
			caption.textContent = content.caption;
			caption.hidden = content.caption.length === 0;
			dialog.setAttribute('aria-label', lightboxLabelFor(content.alt));
			opener = link;
			savedRootOverflow = doc.documentElement.style.overflow;
			doc.documentElement.style.overflow = 'hidden';
			dialog.showModal();
			return true;
		},
		close() {
			if (dialog.open) {
				dialog.close();
			}
		},
	};
}

let lightbox: ImageLightbox | null = null;

function getLightbox(): ImageLightbox {
	if (!lightbox || !lightbox.dialog.isConnected) {
		lightbox = createImageLightbox(document);
	}
	return lightbox;
}

export function initImageLightbox(root: ParentNode): void {
	if (typeof HTMLDialogElement === 'undefined') {
		return; // no <dialog>: keep the plain link (opens the file in a new tab)
	}
	root.addEventListener('click', (event) => {
		const mouse = event as MouseEvent;
		const target = mouse.target;
		if (!(target instanceof Element)) {
			return;
		}
		const link = target.closest<HTMLAnchorElement>(LIGHTBOX_LINK_SELECTOR);
		if (!link || !root.contains(link) || !shouldIntercept(mouse, link)) {
			return;
		}
		if (getLightbox().open(link)) {
			mouse.preventDefault();
		}
	});
}
