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

let dialog: HTMLDialogElement | null = null;
let opener: HTMLElement | null = null;

function ensureDialog(): HTMLDialogElement {
	if (dialog?.isConnected) {
		return dialog;
	}
	const el = document.createElement('dialog');
	el.className = LIGHTBOX_DIALOG_CLASS;
	el.setAttribute('aria-label', 'Image viewer');

	const close = document.createElement('button');
	close.type = 'button';
	close.className = 'ft-lightbox__close';
	close.setAttribute('aria-label', 'Close image');
	close.textContent = '\u00d7';

	const figure = document.createElement('figure');
	figure.className = 'ft-lightbox__figure';
	const img = document.createElement('img');
	img.className = 'ft-lightbox__img';
	img.decoding = 'async';
	const caption = document.createElement('figcaption');
	caption.className = 'ft-lightbox__caption';
	figure.append(img, caption);
	el.append(close, figure);

	// Tap anywhere outside the image (backdrop, caption area, close button) closes it.
	el.addEventListener('click', (event) => {
		if (event.target !== img) {
			el.close();
		}
	});
	el.addEventListener('close', () => {
		img.removeAttribute('src');
		opener?.focus({ preventScroll: true });
		opener = null;
	});

	document.body.appendChild(el);
	dialog = el;
	return el;
}

function openLightbox(link: HTMLAnchorElement): void {
	const source = link.querySelector('img');
	const href = link.getAttribute('href');
	if (!href) {
		return;
	}
	const el = ensureDialog();
	const img = el.querySelector<HTMLImageElement>('.ft-lightbox__img');
	const caption = el.querySelector<HTMLElement>('.ft-lightbox__caption');
	if (!img || !caption) {
		return;
	}
	img.alt = source?.getAttribute('alt') ?? '';
	img.src = href;
	const captionText = link.closest('figure')?.querySelector('figcaption')?.textContent?.trim() ?? '';
	caption.textContent = captionText;
	caption.hidden = captionText.length === 0;
	opener = link;
	el.showModal();
}

export function initImageLightbox(root: ParentNode): void {
	if (typeof HTMLDialogElement === 'undefined') {
		return; // no <dialog>: keep the plain link (opens the file in a new tab)
	}
	root.addEventListener('click', (event) => {
		const mouse = event as MouseEvent;
		if (!isPlainPrimaryClick(mouse)) {
			return;
		}
		const target = mouse.target;
		if (!(target instanceof Element)) {
			return;
		}
		const link = target.closest<HTMLAnchorElement>(LIGHTBOX_LINK_SELECTOR);
		if (!link || !root.contains(link)) {
			return;
		}
		mouse.preventDefault();
		openLightbox(link);
	});
}
