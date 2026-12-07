/**
 * Satori/Resvg rendering for the official social cards. The wide 1200x675 and square 1200x1200 cards share the classic full-width text layout from main (see `wrapTitle` and `buildClassicTextStack`).
 * Shared by `generate-social-images.ts` and `render-social-card-preview.ts`.
 */
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';

import {
	CLASSIC_FOOTER_FONT_PX,
	CLASSIC_HEADLINE_FONT_PX,
	CLASSIC_INSET_PX,
	CLASSIC_TITLE_BLOCK_MAX_PX,
	DEFAULT_FOCAL,
	OG_HEIGHT,
	OG_WIDTH,
	canvasForFormat,
	classicFooterText,
	classicTextBottomOffsetPx,
	computeCoverCrop,
	wrapTitle,
	type CardFormat,
	type Point,
	type SafeAreaOptions,
} from './og-card.ts';

export type CardFonts = { playfair: ArrayBuffer; noto900: ArrayBuffer };

/** Translucent white behind type (lower alpha = more see-through). */
export const TITLE_PANEL_BG = 'rgba(255, 255, 255, 0.52)';
export const CARD_FONT_FAMILY = '"Playfair Display", "Noto Sans"';
const CARD_LETTER_SPACING = '-0.01em';

function satoriFonts(fonts: CardFonts) {
	return [
		{ name: 'Playfair Display', data: fonts.playfair, weight: 900 as const, style: 'normal' as const },
		{ name: 'Noto Sans', data: fonts.noto900, weight: 900 as const, style: 'normal' as const },
	];
}

async function renderPng(vdom: unknown, fonts: CardFonts, width: number, height: number): Promise<Buffer> {
	const svg = await satori(vdom as never, { width, height, fonts: satoriFonts(fonts) });
	return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng());
}

function canvasNode(children: unknown[], width: number, height: number, background = '#ffffff') {
	return {
		type: 'div',
		props: {
			style: {
				display: 'flex',
				position: 'relative',
				width: `${width}px`,
				height: `${height}px`,
				background,
				overflow: 'hidden',
			},
			children: children.filter(Boolean),
		},
	};
}

/**
 * Cover-crops the background to the card, centred on the focal point, and downscales it before the Satori
 * embed (large masters, e.g. a 2.7 MB PNG, fail silently as white).
 */
export async function prepareBackground(
	input: Buffer,
	focal: Point = DEFAULT_FOCAL,
	outWidth = OG_WIDTH,
	outHeight = OG_HEIGHT,
): Promise<{ buffer: Buffer; mimeType: string }> {
	const { data, info } = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
	const crop = computeCoverCrop(info.width, info.height, outWidth, outHeight, focal);
	const prepared = await sharp(data)
		.extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height })
		.resize(outWidth, outHeight, { fit: 'fill' })
		.jpeg({ quality: 85, mozjpeg: true })
		.toBuffer();
	return { buffer: prepared, mimeType: 'image/jpeg' };
}

export type RenderCardInput = {
	headline: string;
	/** Brand / site / date segments, joined as on main: "a  •  b  •  c". */
	footerSegments: readonly string[];
	fonts: CardFonts;
	/** Raw background image bytes (any format sharp reads); omitted = plain white card. */
	background?: Buffer | null;
	/** Cover-crop focal point for the background only; does not move the text. Default: centre. */
	focal?: Point;
	/** Ignored; kept so older callers do not break. The classic layout does not use a scrim. */
	scrimOpacity?: number;
	/** Ignored; kept so older callers do not break. The classic layout is full-width, not a centred safe area. */
	area?: SafeAreaOptions;
	/** `wide` (default, 1200x675) or `square` (1200x1200). Both use the same text block. */
	format?: CardFormat;
};

export type RenderedCard = {
	/** Full card (unoptimised PNG) at `width` x `height`. */
	png: Buffer;
	width: number;
	height: number;
	format: CardFormat;
	/** Headline rows, from {@link wrapTitle}; the same on the wide and square cards. */
	titleLines: string[];
	footerText: string;
};

/**
 * Classic full-width text stack from main: 60px insets, 72px headline panels, 32px footer panel,
 * bottom-anchored (60px + 45px X title-strip reserve). The square card reuses this exact block;
 * only the canvas height changes, so the photo fills the space above the text.
 */
export function buildClassicTextStack(titleLines: string[], footerText: string) {
	const titleLineStyle = {
		marginBottom: '8px',
		display: 'flex' as const,
		maxWidth: `${CLASSIC_TITLE_BLOCK_MAX_PX}px`,
		backgroundColor: TITLE_PANEL_BG,
		padding: '16px 24px',
		color: '#000000',
		lineHeight: 1.08,
		fontFamily: CARD_FONT_FAMILY,
	};
	const titleNodes = titleLines.map((line) => ({
		type: 'div',
		props: { style: titleLineStyle, children: line },
	}));
	return {
		type: 'div',
		props: {
			style: {
				position: 'absolute' as const,
				left: `${CLASSIC_INSET_PX}px`,
				right: `${CLASSIC_INSET_PX}px`,
				bottom: `${classicTextBottomOffsetPx()}px`,
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'flex-start',
				justifyContent: 'flex-end',
			},
			children: [
				{
					type: 'div',
					props: {
						style: {
							display: 'flex',
							flexDirection: 'column',
							alignItems: 'flex-start',
							maxWidth: `${CLASSIC_TITLE_BLOCK_MAX_PX}px`,
							fontSize: `${CLASSIC_HEADLINE_FONT_PX}px`,
							fontWeight: 900,
							letterSpacing: CARD_LETTER_SPACING,
						},
						children: titleNodes,
					},
				},
				{
					type: 'div',
					props: {
						style: {
							display: 'flex',
							fontSize: `${CLASSIC_FOOTER_FONT_PX}px`,
							fontWeight: 900,
							color: '#000000',
							fontFamily: CARD_FONT_FAMILY,
							letterSpacing: CARD_LETTER_SPACING,
							marginTop: '16px',
							maxWidth: `${CLASSIC_TITLE_BLOCK_MAX_PX}px`,
							backgroundColor: TITLE_PANEL_BG,
							padding: '12px 24px',
						},
						children: footerText,
					},
				},
			],
		},
	};
}

/**
 * Renders the official wide or square social card with the classic full-width text layout from main.
 * The text is not constrained to a centred square, and there is no safe-area failure path.
 * A background focal point, if given, only affects the photo crop.
 */
export async function renderSocialCard(input: RenderCardInput): Promise<RenderedCard> {
	const format: CardFormat = input.format ?? 'wide';
	const { width, height } = canvasForFormat(format);
	const titleLines = wrapTitle(input.headline);
	const footerText = classicFooterText(input.footerSegments);

	let bgNode: unknown = null;
	if (input.background) {
		const { buffer, mimeType } = await prepareBackground(
			input.background,
			input.focal ?? DEFAULT_FOCAL,
			width,
			height,
		);
		bgNode = {
			type: 'div',
			props: {
				style: {
					position: 'absolute',
					left: 0,
					top: 0,
					width: `${width}px`,
					height: `${height}px`,
					backgroundImage: `url('data:${mimeType};base64,${buffer.toString('base64')}')`,
					backgroundSize: 'cover',
					backgroundPosition: 'center',
				},
			},
		};
	}

	const png = await renderPng(
		canvasNode([bgNode, buildClassicTextStack(titleLines, footerText)], width, height),
		input.fonts,
		width,
		height,
	);
	return { png, width, height, format, titleLines, footerText };
}

/** Playfair Display 900 + Noto Sans 900 (fallback glyphs) from Google Fonts, as TTF for Satori. */
export async function loadCardFonts(): Promise<CardFonts> {
	const { loadGoogleFontTtf } = await import('./load-google-font-ttf.mjs');
	const [playfair, noto900] = await Promise.all([
		loadGoogleFontTtf('Playfair Display', 900).catch(() => null),
		loadGoogleFontTtf('Noto Sans', 900).catch(() => null),
	]);
	if (!playfair || !noto900) {
		throw new Error('Could not load fonts (Playfair Display and Noto Sans required)');
	}
	return { playfair, noto900 };
}
