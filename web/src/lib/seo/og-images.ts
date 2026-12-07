/**
 * Open Graph image tags for social cards.
 *
 * EmDash `ContentSeo` has a single `image: string | null` (`seo.image`) — there is no second SEO
 * image column. The wide 1200x675 card lives there (and is the only `twitter:image`, for X and
 * Bluesky). The square 1200x1200 card is a companion posts field, {@link SEO_IMAGE_SQUARE_FIELD},
 * and is emitted as a *second* `og:image` (with its own width/height) so Reddit and WhatsApp can
 * pick it. If the square is missing, only the wide card is emitted.
 */

/** Posts data field holding the square card's admin file path (`/_emdash/api/media/file/<storageKey>`). */
export const SEO_IMAGE_SQUARE_FIELD = 'seo_image_square';

/**
 * Single source of truth for card pixel sizes. The generator (`scripts/lib/og-card.ts`) renders to these
 * and the head tags advertise them, so they must never be redeclared elsewhere.
 */
export const OG_WIDE_WIDTH = 1200;
export const OG_WIDE_HEIGHT = 675;
export const OG_SQUARE_WIDTH = 1200;
export const OG_SQUARE_HEIGHT = 1200;

export type OgImageSpec = {
	src: string;
	width: number;
	height: number;
	alt: string;
};

/**
 * Ordered OG images: wide first (required for X / Bluesky / the first `og:image`), then the square
 * when present and distinct. An empty or missing square falls back to the wide list only.
 */
export function buildOgImageList(wide: OgImageSpec | null, square: OgImageSpec | null): OgImageSpec[] {
	const list: OgImageSpec[] = [];
	if (wide?.src.trim()) list.push(wide);
	if (square?.src.trim() && square.src.trim() !== wide?.src.trim()) list.push(square);
	return list;
}

/** The image X and Bluesky should use: always the wide card, never the square, so it takes only the wide spec. */
export function twitterImageSrc(wide: OgImageSpec | null): string | null {
	const src = wide?.src.trim() ?? '';
	return src.length > 0 ? src : null;
}
