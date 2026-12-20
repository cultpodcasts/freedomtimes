/**
 * Satori/Resvg rendering for the official social cards.
 * The wide 1200x675 card defaults to the classic full-width layout from main (`wrapTitle`).
 * `--mode safe-compact` / `--mode safe-large` keep the headline and footer inside the centred
 * 675x675 square so a Reddit 1:1 crop does not clip the type.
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
	DEFAULT_CARD_LAYOUT_MODE,
	DEFAULT_FOCAL,
	FOOTER_PAD_X_PX,
	FOOTER_PAD_Y_PX,
	FOOTER_TOP_GAP_PX,
	HEADLINE_LINE_GAP_PX,
	HEADLINE_PAD_X_PX,
	HEADLINE_PAD_Y_PX,
	OG_HEIGHT,
	OG_WIDTH,
	OgCardLayoutError,
	canvasForFormat,
	classicFooterText,
	classicTextBottomOffsetPx,
	computeCoverCrop,
	computeSafeArea,
	fitSquareTitle,
	isSafeLayoutMode,
	layoutSafeCard,
	opaqueBounds,
	safeFooterText,
	wrapTitle,
	type CardFormat,
	type CardLayout,
	type CardLayoutMode,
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
	/** Ignored on classic cards; kept so older callers do not break. */
	scrimOpacity?: number;
	/** Safe-square geometry. Used by `safe-compact` and `safe-large`; ignored by `classic`. */
	area?: SafeAreaOptions;
	/** `wide` (default, 1200x675) or `square` (1200x1200, independent wrap and larger type). */
	format?: CardFormat;
	/**
	 * Wide-card layout. Default `classic` (full-width). `safe-compact` and `safe-large` apply to the
	 * wide card only; the square card ignores this and keeps its own wrap.
	 */
	mode?: CardLayoutMode;
};

export type RenderedCard = {
	/** Full card (unoptimised PNG) at `width` x `height`. */
	png: Buffer;
	width: number;
	height: number;
	format: CardFormat;
	mode: CardLayoutMode;
	/** Headline rows (classic wrapTitle on wide; fitSquareTitle on square; safe wrap on safe modes). */
	titleLines: string[];
	footerText: string;
	headlineFontPx: number;
	footerFontPx: number;
	/** Present for safe-mode wide cards so tests can inspect the planned safe square. */
	safeLayout?: CardLayout;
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
 * Safe-area text stack: panels centred inside the inset text region, anchored above the X title-strip
 * reserve. Used by `safe-compact` and `safe-large`.
 */
export function buildSafeTextStack(layout: CardLayout, canvasHeight: number) {
	const region = layout.area.textRegion;
	const bottomPx = canvasHeight - layout.area.anchorBottom;
	const titleLineStyle = {
		marginBottom: `${HEADLINE_LINE_GAP_PX}px`,
		display: 'flex' as const,
		maxWidth: `${region.width}px`,
		backgroundColor: TITLE_PANEL_BG,
		padding: `${HEADLINE_PAD_Y_PX}px ${HEADLINE_PAD_X_PX}px`,
		color: '#000000',
		lineHeight: 1.08,
		fontFamily: CARD_FONT_FAMILY,
	};
	const titleNodes = layout.headline.lines.map((line, i) => ({
		type: 'div',
		props: {
			style: {
				...titleLineStyle,
				marginBottom: i === layout.headline.lines.length - 1 ? '0px' : `${HEADLINE_LINE_GAP_PX}px`,
			},
			children: line,
		},
	}));
	return {
		type: 'div',
		props: {
			style: {
				position: 'absolute' as const,
				left: `${region.left}px`,
				width: `${region.width}px`,
				bottom: `${bottomPx}px`,
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'center',
				justifyContent: 'flex-end',
			},
			children: [
				{
					type: 'div',
					props: {
						style: {
							display: 'flex',
							flexDirection: 'column',
							alignItems: 'center',
							maxWidth: `${region.width}px`,
							fontSize: `${layout.headline.fontSizePx}px`,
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
							fontSize: `${layout.footer.fontSizePx}px`,
							fontWeight: 900,
							color: '#000000',
							fontFamily: CARD_FONT_FAMILY,
							letterSpacing: CARD_LETTER_SPACING,
							marginTop: `${FOOTER_TOP_GAP_PX}px`,
							maxWidth: `${region.width}px`,
							backgroundColor: TITLE_PANEL_BG,
							padding: `${FOOTER_PAD_Y_PX}px ${FOOTER_PAD_X_PX}px`,
						},
						children: layout.footer.lines[0] ?? '',
					},
				},
			],
		},
	};
}

/**
 * Centred square crop of a wide card, matching Reddit's 1:1 thumbnail window.
 */
export async function cropWideCardCentreSquare(png: Buffer, area?: SafeAreaOptions): Promise<Buffer> {
	const safe = computeSafeArea(area).safe;
	return sharp(png)
		.extract({ left: safe.left, top: safe.top, width: safe.width, height: safe.height })
		.png()
		.toBuffer();
}

/**
 * Renders the official wide or square social card.
 * Wide default: classic full-width layout from main (72px, wrapTitle). Safe modes constrain type to
 * the centred square. Square: same style, independently wrapped and sized (`fitSquareTitle`, 100–130px).
 * A background focal point, if given, only affects the photo crop.
 */
export async function renderSocialCard(input: RenderCardInput): Promise<RenderedCard> {
	const format: CardFormat = input.format ?? 'wide';
	const mode: CardLayoutMode = input.mode ?? DEFAULT_CARD_LAYOUT_MODE;
	const { width, height } = canvasForFormat(format);
	const useSafe = format === 'wide' && isSafeLayoutMode(mode);
	const footerText = useSafe ? safeFooterText(input.footerSegments) : classicFooterText(input.footerSegments);
	let titleLines: string[];
	let headlineFontPx = CLASSIC_HEADLINE_FONT_PX;
	let footerFontPx = CLASSIC_FOOTER_FONT_PX;
	let safeLayout: CardLayout | undefined;
	let textStack: unknown;
	if (format === 'square') {
		const measurer = createSatoriMeasurer(input.fonts);
		await measurer.prime([input.headline, footerText, ...input.footerSegments]);
		const fit = fitSquareTitle(input.headline, measurer.measure);
		titleLines = fit.lines;
		headlineFontPx = fit.fontSizePx;
		footerFontPx = fit.footerFontPx;
		textStack = buildClassicTextStack(titleLines, footerText, { headlineFontPx, footerFontPx });
	} else if (useSafe && isSafeLayoutMode(mode)) {
		const measurer = createSatoriMeasurer(input.fonts);
		await measurer.prime([input.headline, footerText, ...input.footerSegments]);
		safeLayout = layoutSafeCard({
			mode,
			headline: input.headline,
			footerSegments: input.footerSegments,
			measureHeadline: measurer.measure,
			measureFooter: measurer.measure,
			area: input.area,
		});
		titleLines = safeLayout.headline.lines;
		headlineFontPx = safeLayout.headline.fontSizePx;
		footerFontPx = safeLayout.footer.fontSizePx;
		textStack = buildSafeTextStack(safeLayout, height);
	} else {
		titleLines = wrapTitle(input.headline);
		textStack = buildClassicTextStack(titleLines, footerText, { headlineFontPx, footerFontPx });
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
		canvasNode([bgNode, textStack], width, height),
		input.fonts,
		width,
		height,
	);
	return { png, width, height, format, mode: format === 'square' ? DEFAULT_CARD_LAYOUT_MODE : mode, titleLines, footerText, headlineFontPx, footerFontPx, safeLayout };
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
