/**
 * Satori/Resvg rendering for the social card (see `og-card.ts` for the layout maths and safe-area rules).
 * Shared by `generate-social-images.ts` and `render-social-card-preview.ts`.
 */
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';

import {
	FOOTER_LINE_GAP_PX,
	FOOTER_PAD_X_PX,
	FOOTER_PAD_Y_PX,
	FOOTER_LINE_HEIGHT,
	FOOTER_TOP_GAP_PX,
	HEADLINE_LINE_GAP_PX,
	HEADLINE_LINE_HEIGHT,
	HEADLINE_PAD_X_PX,
	HEADLINE_PAD_Y_PX,
	OG_HEIGHT,
	OG_WIDTH,
	DEFAULT_FOCAL,
	DEFAULT_SCRIM_OPACITY,
	OgCardLayoutError,
	assertBoxesInside,
	computeCoverCrop,
	layoutCard,
	opaqueBounds,
	optionsForFormat,
	scrimGradient,
	type CardFormat,
	type CardLayout,
	type Point,
	type Rect,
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

function satoriFonts(fonts: CardFonts) {
	return [
		{ name: 'Playfair Display', data: fonts.playfair, weight: 900 as const, style: 'normal' as const },
		{ name: 'Noto Sans', data: fonts.noto900, weight: 900 as const, style: 'normal' as const },
	];
}

async function renderPixels(vdom: unknown, fonts: CardFonts, width: number, height: number) {
	const svg = await satori(vdom as never, { width, height, fonts: satoriFonts(fonts) });
	const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
	return { svg, rendered, rgba: rendered.pixels as Uint8Array, width: rendered.width, height: rendered.height };
}

export type SatoriMeasurer = {
	/** Measures every word (and the space) so `measure` can be used synchronously afterwards. */
	prime(texts: readonly string[]): Promise<void>;
	measure: TextMeasure;
};

/**
 * Text-width measurer backed by the real renderer: lays a word out in Satori at a reference size and reads
 * the width of its (opaque) box back from the pixels. Multi-word strings are the sum of their words plus
 * the width of a space, scaled linearly to the requested font size.
 */
export function createSatoriMeasurer(fonts: CardFonts): SatoriMeasurer {
	const wordWidths = new Map<string, number>();
	let spaceWidth: number | null = null;

	async function measureRaw(text: string): Promise<number> {
		const vdom = {
			type: 'div',
			props: {
				style: { display: 'flex', width: `${MEASURE_CANVAS_WIDTH}px`, height: `${MEASURE_REF_PX * 2}px` },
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
							},
							children: text,
						},
					},
				],
			},
		};
		const { rgba, width, height } = await renderPixels(vdom, fonts, MEASURE_CANVAS_WIDTH, MEASURE_REF_PX * 2);
		const b = opaqueBounds(rgba, width, height);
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

type StackColors = { panel: string; text: string };

/** The text stack (headline panels, then the brand/date footer) as a Satori node, anchored per `layout`. */
export function buildTextStackNode(layout: CardLayout, colors: StackColors) {
	const { textRegion } = layout.area;
	const rowStyle = (extra: Record<string, unknown>) => ({
		display: 'flex',
		backgroundColor: colors.panel,
		color: colors.text,
		fontFamily: CARD_FONT_FAMILY,
		fontWeight: 900,
		letterSpacing: CARD_LETTER_SPACING,
		maxWidth: `${textRegion.width}px`,
		...extra,
	});
	const headlineNodes = layout.headline.lines.map((line, i) => ({
		type: 'div',
		props: {
			style: rowStyle({
				fontSize: `${layout.headline.fontSizePx}px`,
				lineHeight: HEADLINE_LINE_HEIGHT,
				padding: `${HEADLINE_PAD_Y_PX}px ${HEADLINE_PAD_X_PX}px`,
				marginBottom: i < layout.headline.lines.length - 1 ? `${HEADLINE_LINE_GAP_PX}px` : '0px',
			}),
			children: line,
		},
	}));
	const footerNodes = layout.footer.lines.map((line, i) => ({
		type: 'div',
		props: {
			style: rowStyle({
				fontSize: `${layout.footer.fontSizePx}px`,
				lineHeight: FOOTER_LINE_HEIGHT,
				padding: `${FOOTER_PAD_Y_PX}px ${FOOTER_PAD_X_PX}px`,
				marginBottom: i < layout.footer.lines.length - 1 ? `${FOOTER_LINE_GAP_PX}px` : '0px',
			}),
			children: line,
		},
	}));
	return {
		type: 'div',
		props: {
			style: {
				position: 'absolute',
				left: `${textRegion.left}px`,
				top: `${layout.stackTopPx}px`,
				width: `${textRegion.width}px`,
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'flex-start',
			},
			children: [
				{
					type: 'div',
					props: {
						style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', marginBottom: `${FOOTER_TOP_GAP_PX}px` },
						children: headlineNodes,
					},
				},
				{
					type: 'div',
					props: { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }, children: footerNodes },
				},
			],
		},
	};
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

function canvasNodeTransparent(children: unknown[], width: number, height: number) {
	return canvasNode(children, width, height, 'transparent');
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
	/** Brand / site / date segments, joined with the separator when they fit on one line. */
	footerSegments: readonly string[];
	fonts: CardFonts;
	/** Raw background image bytes (any format sharp reads); omitted = plain white card. */
	background?: Buffer | null;
	focal?: Point;
	scrimOpacity?: number;
	area?: SafeAreaOptions;
	/** `wide` (default, 1200x675) or `square` (1200x1200, laid out for the square, not a crop). */
	format?: CardFormat;
};

export type RenderedCard = {
	/** Full card (unoptimised PNG) at `width` x `height`. */
	png: Buffer;
	width: number;
	height: number;
	format: CardFormat;
	/**
	 * Wide card only: centred-square crop of the wide canvas, for checking the safe-area layout.
	 * Not a published asset. On a square card this is omitted (the card itself is the square).
	 */
	squarePreviewPng?: Buffer;
	layout: CardLayout;
	/** Rendered bounds of the text stack, measured from pixels. */
	measuredTextBounds: Rect;
};

export const FOOTER_SEPARATOR = ' \u2022 ';

/**
 * Lays out and renders the card, then measures the rendered text (a text-only render with opaque panels)
 * and asserts it sits inside the safe area. Throws `OgCardLayoutError` on any failure.
 */
export async function renderSocialCard(input: RenderCardInput): Promise<RenderedCard> {
	const format: CardFormat = input.format ?? 'wide';
	const fmt = optionsForFormat(format, input.area ?? {});
	const { width, height, area, maxFontPx } = fmt;
	const measurer = createSatoriMeasurer(input.fonts);
	await measurer.prime([input.headline, ...input.footerSegments, input.footerSegments.join(FOOTER_SEPARATOR)]);
	const layout = layoutCard({
		headline: input.headline,
		footerSegments: input.footerSegments,
		footerSeparator: FOOTER_SEPARATOR,
		measureHeadline: measurer.measure,
		measureFooter: measurer.measure,
		area,
		maxFontPx,
	});

	// Measure what is actually rendered: text stack only, opaque panels, transparent canvas.
	const probe = await renderPixels(
		canvasNodeTransparent([buildTextStackNode(layout, { panel: '#ff0000', text: '#000000' })], width, height),
		input.fonts,
		width,
		height,
	);
	const measured = opaqueBounds(probe.rgba, probe.width, probe.height);
	if (!measured) throw new OgCardLayoutError('Rendered card has no text');
	assertBoxesInside([{ label: 'text stack', rect: measured }], layout.area.textRegion, 1);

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
	const gradient = scrimGradient(input.scrimOpacity ?? DEFAULT_SCRIM_OPACITY);
	const scrimNode = gradient
		? {
			type: 'div',
			props: {
				style: { position: 'absolute', left: 0, top: 0, width: `${width}px`, height: `${height}px`, backgroundImage: gradient },
			},
		}
		: null;

	const card = await renderPixels(
		canvasNode([bgNode, scrimNode, buildTextStackNode(layout, { panel: TITLE_PANEL_BG, text: '#000000' })], width, height),
		input.fonts,
		width,
		height,
	);
	const png = Buffer.from(card.rendered.asPng());
	let squarePreviewPng: Buffer | undefined;
	if (format === 'wide') {
		const { safe } = layout.area;
		squarePreviewPng = await sharp(png)
			.extract({ left: safe.left, top: safe.top, width: safe.width, height: safe.height })
			.png()
			.toBuffer();
	}
	return { png, width, height, format, squarePreviewPng, layout, measuredTextBounds: measured };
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
