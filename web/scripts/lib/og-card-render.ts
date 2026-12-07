/**
 * Satori/Resvg rendering for the official social cards.
 * The wide 1200x675 card uses the classic full-width layout from main (`wrapTitle`).
 * The square 1200x1200 card keeps the same visual style but wraps and sizes the title independently (`fitSquareTitle`).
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
	OgCardLayoutError,
	canvasForFormat,
	classicFooterText,
	classicTextBottomOffsetPx,
	computeCoverCrop,
	fitSquareTitle,
	opaqueBounds,
	wrapTitle,
	type CardFormat,
	type Point,
	type SafeAreaOptions,
	type TextMeasure,
} from './og-card.ts';

export type CardFonts = { playfair: ArrayBuffer; noto900: ArrayBuffer };

/** Translucent white behind type (lower alpha = more see-through). */
export const TITLE_PANEL_BG = 'rgba(255, 255, 255, 0.52)';
export const CARD_FONT_FAMILY = '"Playfair Display", "Noto Sans"';
const CARD_LETTER_SPACING = '-0.01em';
const MEASURE_REF_PX = 100;
const MEASURE_CANVAS_WIDTH = 5000;

export type SatoriMeasurer = {
	prime(texts: readonly string[]): Promise<void>;
	measure: TextMeasure;
};

/**
 * Word-width measurer backed by Satori + sharp (scale linearly from a 100px reference).
 * Used only by the square card, so the wrap is based on real glyph widths rather than character counts.
 */
export function createSatoriMeasurer(fonts: CardFonts): SatoriMeasurer {
	const wordWidths = new Map<string, number>();
	let spaceWidth: number | null = null;

	async function measureRaw(text: string): Promise<number> {
		const height = MEASURE_REF_PX * 2;
		const vdom = {
			type: 'div',
			props: {
				style: { display: 'flex', width: `${MEASURE_CANVAS_WIDTH}px`, height: `${height}px`, background: 'transparent' },
				children: [
					{
						type: 'div',
						props: {
							style: {
								display: 'flex',
								backgroundColor: '#ff0000',
								fontSize: `${MEASURE_REF_PX}px`,
								fontWeight: 900,
								letterSpacing: CARD_LETTER_SPACING,
								fontFamily: CARD_FONT_FAMILY,
								lineHeight: 1,
							},
							children: text,
						},
					},
				],
			},
		};
		const png = await renderPng(vdom, fonts, MEASURE_CANVAS_WIDTH, height);
		const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
		const b = opaqueBounds(data, info.width, info.height);
		if (!b) throw new OgCardLayoutError(`Could not measure text "${text}"`);
		return b.width;
	}

	return {
		async prime(texts) {
			if (spaceWidth === null) {
				spaceWidth = (await measureRaw('a a')) - (await measureRaw('aa'));
			}
			for (const text of texts) {
				for (const word of text.split(/\s+/).filter(Boolean)) {
					if (!wordWidths.has(word)) wordWidths.set(word, await measureRaw(word));
				}
			}
		},
		measure(text, fontSizePx) {
			const words = text.split(/\s+/).filter(Boolean);
			if (spaceWidth === null) throw new OgCardLayoutError('Measurer used before prime()');
			let total = Math.max(0, words.length - 1) * spaceWidth;
			for (const w of words) {
				const width = wordWidths.get(w);
				if (width === undefined) throw new OgCardLayoutError(`Word "${w}" was not primed for measuring`);
				total += width;
			}
			return (total * fontSizePx) / MEASURE_REF_PX;
		},
	};
}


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
	/** `wide` (default, 1200x675, classic layout) or `square` (1200x1200, independent wrap and larger type). */
	format?: CardFormat;
};

export type RenderedCard = {
	/** Full card (unoptimised PNG) at `width` x `height`. */
	png: Buffer;
	width: number;
	height: number;
	format: CardFormat;
	/** Headline rows (classic wrapTitle on wide; fitSquareTitle on square). */
	titleLines: string[];
	footerText: string;
	headlineFontPx: number;
	footerFontPx: number;
};

export type TextStackTypeOptions = {
	headlineFontPx?: number;
	footerFontPx?: number;
};

/**
 * Classic full-width text stack: 60px insets, translucent white panels, bottom-anchored
 * (60px + 45px X title-strip reserve). The wide card uses 72px / 32px; the square card
 * passes a larger fitted size. The photo fills the space above the stack.
 */
export function buildClassicTextStack(titleLines: string[], footerText: string, type?: TextStackTypeOptions) {
	const headlineFontPx = type?.headlineFontPx ?? CLASSIC_HEADLINE_FONT_PX;
	const footerFontPx = type?.footerFontPx ?? CLASSIC_FOOTER_FONT_PX;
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
							fontSize: `${headlineFontPx}px`,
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
							fontSize: `${footerFontPx}px`,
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
 * Renders the official wide or square social card.
 * Wide: classic full-width layout from main (72px, wrapTitle). Square: same style, independently
 * wrapped and sized (`fitSquareTitle`, 100–130px). A background focal point, if given, only affects the photo crop.
 */
export async function renderSocialCard(input: RenderCardInput): Promise<RenderedCard> {
	const format: CardFormat = input.format ?? 'wide';
	const { width, height } = canvasForFormat(format);
	const footerText = classicFooterText(input.footerSegments);
	let titleLines: string[];
	let headlineFontPx = CLASSIC_HEADLINE_FONT_PX;
	let footerFontPx = CLASSIC_FOOTER_FONT_PX;
	if (format === 'square') {
		const measurer = createSatoriMeasurer(input.fonts);
		await measurer.prime([input.headline, footerText, ...input.footerSegments]);
		const fit = fitSquareTitle(input.headline, measurer.measure);
		titleLines = fit.lines;
		headlineFontPx = fit.fontSizePx;
		footerFontPx = fit.footerFontPx;
	} else {
		titleLines = wrapTitle(input.headline);
	}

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
		canvasNode([bgNode, buildClassicTextStack(titleLines, footerText, { headlineFontPx, footerFontPx })], width, height),
		input.fonts,
		width,
		height,
	);
	return { png, width, height, format, titleLines, footerText, headlineFontPx, footerFontPx };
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
