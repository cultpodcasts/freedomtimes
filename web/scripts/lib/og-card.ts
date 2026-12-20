/**
 * Social (OG) card layout, including selectable wide-card modes.
 *
 * Why safe modes exist: Reddit (r/cults), WhatsApp and iMessage crop the 1200x675 card to a centred
 * square thumbnail. Text that runs the full card width loses the start and end of every line.
 *
 * Modes (`--mode`):
 * - `classic` (default): full-width 16:9 from main (`wrapTitle`, 72px). Long titles may ellipsize.
 * - `safe-compact` / `safe-large`: headline and footer stay inside a centred square (default 675x675)
 *   inset by a margin (default 6%). Safe modes never truncate with an ellipsis: if the headline
 *   cannot fit they throw `OgCardLayoutError`.
 *
 * Pure layout maths (no I/O) lives here so it can be unit-tested; `generate-social-images.ts` supplies
 * the font measurer and does the rendering.
 */

import { OG_SQUARE_HEIGHT, OG_SQUARE_WIDTH, OG_WIDE_HEIGHT, OG_WIDE_WIDTH } from '../../src/lib/seo/og-images';

/**
 * Card pixel sizes are owned by `src/lib/seo/og-images.ts` (the head tags advertise the same numbers);
 * these aliases keep the generator's names. The square card (Reddit, WhatsApp, iMessage) has an
 * independent wrap and a larger type size than the wide card.
 */
export const OG_WIDTH = OG_WIDE_WIDTH;
export const OG_HEIGHT = OG_WIDE_HEIGHT;
/** The square card is `SQUARE_SIZE` x `SQUARE_SIZE`; the shared constants must stay equal. */
export const SQUARE_SIZE = OG_SQUARE_WIDTH;

/** Side margins on the classic (main) full-width text layout (wide card, and the square card's insets). */
export const CLASSIC_INSET_PX = 60;
/** Width available to the headline/footer panels: 1200 - 2 x 60. */
export const CLASSIC_TITLE_BLOCK_MAX_PX = OG_WIDTH - 2 * CLASSIC_INSET_PX;
/** Clearance above the bottom inset for X/Twitter's title strip (wide card; the square card keeps the same bottom anchor). */
export const CLASSIC_BOTTOM_RESERVE_PX = 45;
export const CLASSIC_HEADLINE_FONT_PX = 72;
export const CLASSIC_FOOTER_FONT_PX = 32;
export const CLASSIC_WRAP_CHARS = 28;

export type CardFormat = 'wide' | 'square';

/** Named wide-card layouts. Square cards keep their own independent wrap. */
export const CARD_LAYOUT_MODES = ['classic', 'safe-compact', 'safe-large'] as const;
export type CardLayoutMode = (typeof CARD_LAYOUT_MODES)[number];
/** Default keeps the existing full-width 16:9 cards. Switch with `--mode` or `SOCIAL_CARD_MODE`. */
export const DEFAULT_CARD_LAYOUT_MODE: CardLayoutMode = 'classic';

export type SafeLayoutMode = Exclude<CardLayoutMode, 'classic'>;

export type SafeModeSpec = {
	mode: SafeLayoutMode;
	/** Largest headline size tried (px). */
	maxFontPx: number;
	/** Preferred floor: stay at or above this when the title fits. */
	preferredMinFontPx: number;
	/** Absolute floor used only to avoid truncation. */
	minFontPx: number;
	/** Preferred line count for a typical weekly headline. */
	targetLines: number;
	maxLines: number;
	/** Compact prefers fewer lines (photo stays open). Large prefers the biggest type. */
	preferFewerLines: boolean;
	description: string;
};

export const SAFE_COMPACT_SPEC: SafeModeSpec = {
	mode: 'safe-compact',
	maxFontPx: 42,
	preferredMinFontPx: 36,
	minFontPx: 26,
	targetLines: 3,
	maxLines: 5,
	preferFewerLines: true, // pragma: allowlist secret
	description: 'Safe square, compact type (~36–42px, typically 3 lines). Top of the photo stays open.',
};

export const SAFE_LARGE_SPEC: SafeModeSpec = {
	mode: 'safe-large',
	maxFontPx: 56,
	preferredMinFontPx: 48,
	minFontPx: 32,
	targetLines: 5,
	maxLines: 5,
	preferFewerLines: false, // pragma: allowlist secret
	description: 'Safe square, larger type (~48–56px, up to 5 lines) for small thumbnails.',
};

export const SAFE_MODE_SPECS: Record<SafeLayoutMode, SafeModeSpec> = {
	'safe-compact': SAFE_COMPACT_SPEC,
	'safe-large': SAFE_LARGE_SPEC,
};

export function isCardLayoutMode(value: string): value is CardLayoutMode {
	return (CARD_LAYOUT_MODES as readonly string[]).includes(value);
}

export function isSafeLayoutMode(mode: CardLayoutMode): mode is SafeLayoutMode {
	return mode === 'safe-compact' || mode === 'safe-large';
}

/** Parse `--mode` / `SOCIAL_CARD_MODE`. Empty values keep the classic default. */
export function parseCardLayoutMode(raw: string | undefined | null): CardLayoutMode {
	if (raw === null || raw === undefined || raw.trim() === '') return DEFAULT_CARD_LAYOUT_MODE;
	const value = raw.trim().toLowerCase();
	if (isCardLayoutMode(value)) return value;
	throw new OgCardLayoutError(
		`Unknown card layout mode "${raw}". Known modes: ${CARD_LAYOUT_MODES.join(', ')}. Use --list-modes.`,
	);
}

export function cardLayoutModesHelp(): string {
	return [
		`Layout modes (--mode <name>; default ${DEFAULT_CARD_LAYOUT_MODE}):`,
		'  classic       Full-width 16:9. 72px headline, 60px side insets. Long titles may end with "...".',
		`  safe-compact  ${SAFE_COMPACT_SPEC.description}`,
		`  safe-large    ${SAFE_LARGE_SPEC.description}`,
		'Safe modes keep the headline and the one-line footer inside the centred 675x675 square and never ellipsize.',
	].join('\n');
}

/** Side of the centred square that every text box must stay inside (px) on the wide card. */
export const DEFAULT_SAFE_SIZE = 675;
/** Inner margin inside the safe square, as a share of its side (6% of 675 is about 40px). */
export const DEFAULT_SAFE_MARGIN_RATIO = 0.06;
/** Extra clearance above the bottom edge for X/Twitter's bottom title strip (px). */
export const DEFAULT_BOTTOM_RESERVE_PX = 45;
/** Strength (0..1) of the darkening gradient behind the text; 0 disables it. */
export const DEFAULT_SCRIM_OPACITY = 0.3;
/** Default focal point of the background: centre. */
export const DEFAULT_FOCAL = { x: 0.5, y: 0.5 } as const;

export const HEADLINE_MAX_FONT_PX = 72;
export const HEADLINE_MIN_FONT_PX = 36;
export const HEADLINE_FONT_STEP_PX = 2;
export const HEADLINE_MAX_LINES = 5;
/** Max headline rows in the classic wrap (matches main). */
export const TITLE_MAX_LINES = 4;
export const HEADLINE_LINE_HEIGHT = 1.08;
/** A smaller headline is accepted when it saves a line, but only this far below the largest fitting size. */
export const HEADLINE_FEWER_LINES_TOLERANCE_PX = 12;
/** Panel padding behind each headline line (px). */
export const HEADLINE_PAD_X_PX = 24;
export const HEADLINE_PAD_Y_PX = 16;
/** Gap between stacked headline panels (px). */
export const HEADLINE_LINE_GAP_PX = 8;

export const FOOTER_MAX_FONT_PX = 28;
export const FOOTER_MIN_FONT_PX = 18;
export const FOOTER_PAD_X_PX = 24;
export const FOOTER_PAD_Y_PX = 12;
/** Gap between the headline block and the footer block (px). */
export const FOOTER_TOP_GAP_PX = 16;
export const FOOTER_LINE_GAP_PX = 8;
export const FOOTER_LINE_HEIGHT = 1.2;

export class OgCardLayoutError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'OgCardLayoutError';
	}
}

export type Rect = { left: number; top: number; width: number; height: number };
export type Point = { x: number; y: number };

export type SafeAreaOptions = {
	width?: number;
	height?: number;
	/** Side of the centred safe square (px). */
	safeSize?: number;
	/** Inner margin as a share of the safe side, 0..0.3. */
	marginRatio?: number;
	/** Clearance reserved at the bottom of the text region (px). */
	bottomReservePx?: number;
};

export type SafeArea = {
	/** The centred square every crop is expected to keep. */
	safe: Rect;
	/** Safe square minus the inner margin: text boxes must stay inside this. */
	textRegion: Rect;
	/** Bottom edge (y) the text stack is anchored to: text region bottom minus the reserve. */
	anchorBottom: number;
	marginPx: number;
};

function assertFiniteNumber(name: string, value: number): void {
	if (!Number.isFinite(value)) {
		throw new OgCardLayoutError(`${name} must be a finite number (got ${String(value)})`);
	}
}

/** Centred square safe area, its inset text region, and the bottom anchor of the text stack. */
export function computeSafeArea(options: SafeAreaOptions = {}): SafeArea {
	const width = options.width ?? OG_WIDTH;
	const height = options.height ?? OG_HEIGHT;
	const safeSize = options.safeSize ?? DEFAULT_SAFE_SIZE;
	const marginRatio = options.marginRatio ?? DEFAULT_SAFE_MARGIN_RATIO;
	const bottomReservePx = options.bottomReservePx ?? DEFAULT_BOTTOM_RESERVE_PX;
	assertFiniteNumber('safeSize', safeSize);
	assertFiniteNumber('marginRatio', marginRatio);
	assertFiniteNumber('bottomReservePx', bottomReservePx);
	if (safeSize < 200 || safeSize > Math.min(width, height)) {
		throw new OgCardLayoutError(
			`safeSize must be between 200 and ${Math.min(width, height)} px (got ${safeSize}); a centred square cannot be larger than the card's short side`,
		);
	}
	if (marginRatio < 0 || marginRatio > 0.3) {
		throw new OgCardLayoutError(`marginRatio must be between 0 and 0.3 (got ${marginRatio})`);
	}
	if (bottomReservePx < 0 || bottomReservePx > safeSize / 3) {
		throw new OgCardLayoutError(`bottomReservePx must be between 0 and ${Math.floor(safeSize / 3)} (got ${bottomReservePx})`);
	}
	const safe: Rect = {
		left: Math.round((width - safeSize) / 2),
		top: Math.round((height - safeSize) / 2),
		width: safeSize,
		height: safeSize,
	};
	const marginPx = Math.round(safeSize * marginRatio);
	const textRegion: Rect = {
		left: safe.left + marginPx,
		top: safe.top + marginPx,
		width: safeSize - 2 * marginPx,
		height: safeSize - 2 * marginPx,
	};
	return { safe, textRegion, anchorBottom: textRegion.top + textRegion.height - bottomReservePx, marginPx };
}

/** Largest headline size on the square card, which has a much wider text region than the wide card. */
export const HEADLINE_MAX_FONT_SQUARE_PX = 96;
/** Bottom clearance on the square card (no X/Twitter title strip). */
export const SQUARE_BOTTOM_RESERVE_PX = 24;

/** Canvas size and default safe-area options for a wide or square card. */
export function optionsForFormat(format: CardFormat, overrides: SafeAreaOptions = {}): {
	width: number;
	height: number;
	area: SafeAreaOptions;
	maxFontPx: number;
} {
	if (format === 'square') {
		return {
			width: SQUARE_SIZE,
			height: SQUARE_SIZE,
			area: {
				...overrides,
				width: SQUARE_SIZE,
				height: SQUARE_SIZE,
				safeSize: overrides.safeSize ?? SQUARE_SIZE,
				bottomReservePx: overrides.bottomReservePx ?? SQUARE_BOTTOM_RESERVE_PX,
			},
			maxFontPx: HEADLINE_MAX_FONT_SQUARE_PX,
		};
	}
	return {
		width: OG_WIDTH,
		height: OG_HEIGHT,
		area: { width: OG_WIDTH, height: OG_HEIGHT, ...overrides },
		maxFontPx: HEADLINE_MAX_FONT_PX,
	};
}


/** `true` when `inner` sits wholly inside `outer` (with an optional tolerance in px). */
export function rectInside(inner: Rect, outer: Rect, tolerancePx = 0): boolean {
	return (
		inner.left >= outer.left - tolerancePx
		&& inner.top >= outer.top - tolerancePx
		&& inner.left + inner.width <= outer.left + outer.width + tolerancePx
		&& inner.top + inner.height <= outer.top + outer.height + tolerancePx
	);
}

/**
 * Asserts every box is inside the region; throws one `OgCardLayoutError` listing each offender.
 * Used on the measured (rendered) boxes, not the planned ones.
 */
export function assertBoxesInside(
	boxes: ReadonlyArray<{ label: string; rect: Rect }>,
	region: Rect,
	tolerancePx = 1,
): void {
	const offenders = boxes.filter((b) => !rectInside(b.rect, region, tolerancePx));
	if (offenders.length === 0) return;
	const fmt = (r: Rect) => `x ${r.left}..${r.left + r.width}, y ${r.top}..${r.top + r.height}`;
	throw new OgCardLayoutError(
		`Text falls outside the safe area (${fmt(region)}): ${offenders.map((o) => `${o.label} at ${fmt(o.rect)}`).join('; ')}`,
	);
}

/**
 * Parses a focal point: "0.5,0.3", "50%,30%", "0.5 0.3" or a `{x,y}` object. Values are fractions of the
 * image width/height in 0..1 (percentages are divided by 100).
 */
export function parseFocalPoint(raw: unknown): Point {
	if (raw === null || raw === undefined || raw === '') return { ...DEFAULT_FOCAL };
	let xRaw: unknown;
	let yRaw: unknown;
	if (typeof raw === 'string') {
		const parts = raw.trim().split(/[\s,;]+/).filter(Boolean);
		if (parts.length !== 2) {
			throw new OgCardLayoutError(`Focal point must be "x,y" (got "${raw}")`);
		}
		[xRaw, yRaw] = parts;
	} else if (typeof raw === 'object') {
		const o = raw as Record<string, unknown>;
		xRaw = o.x;
		yRaw = o.y;
	} else {
		throw new OgCardLayoutError('Focal point must be "x,y" or {x,y}');
	}
	const toFraction = (v: unknown, axis: string): number => {
		const text = String(v).trim();
		const pct = text.endsWith('%');
		const n = Number(pct ? text.slice(0, -1) : text);
		const f = pct ? n / 100 : n;
		if (!Number.isFinite(f) || f < 0 || f > 1) {
			throw new OgCardLayoutError(`Focal ${axis} must be a fraction 0..1 or a percentage (got "${text}")`);
		}
		return f;
	};
	return { x: toFraction(xRaw, 'x'), y: toFraction(yRaw, 'y') };
}

/**
 * Cover-crop window in source pixels (same aspect ratio as the output), centred on the focal point and
 * clamped to the image bounds.
 */
export function computeCoverCrop(
	srcWidth: number,
	srcHeight: number,
	outWidth: number,
	outHeight: number,
	focal: Point = DEFAULT_FOCAL,
): Rect {
	if (!(srcWidth > 0 && srcHeight > 0 && outWidth > 0 && outHeight > 0)) {
		throw new OgCardLayoutError('Image and output dimensions must be positive');
	}
	const scale = Math.max(outWidth / srcWidth, outHeight / srcHeight);
	const cropW = Math.min(srcWidth, Math.round(outWidth / scale));
	const cropH = Math.min(srcHeight, Math.round(outHeight / scale));
	// Centre the crop window on the focal point, then clamp it to the image: fx = 0 pins the crop to the
	// left edge, 1 to the right, 0.5 centres it (and likewise for y).
	const left = Math.round(focal.x * srcWidth - cropW / 2);
	const top = Math.round(focal.y * srcHeight - cropH / 2);
	return {
		left: Math.max(0, Math.min(srcWidth - cropW, left)),
		top: Math.max(0, Math.min(srcHeight - cropH, top)),
		width: cropW,
		height: cropH,
	};
}

/** Width in px of `text` at `fontSizePx`, as the renderer will lay it out (one line, no padding). */
export type TextMeasure = (text: string, fontSizePx: number) => number;

/** Abbreviations whose trailing period does not end a sentence (compared lower-case, without the period). */
const NON_BREAKING_ABBREVIATIONS = new Set([
	'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'rev', 'fr', 'sr', 'jr', 'st', 'mt', 'hon', 'sgt', 'capt',
	'lt', 'col', 'gen', 'gov', 'sen', 'rep', 'pres', 'vs', 'etc', 'no', 'al',
]);

/**
 * True when a line may preferentially end after `token`: the token ends a clause (`,` `;` `:`) or a
 * sentence (`.` `!` `?`, optionally followed by a closing quote or bracket). A period after a single
 * capital letter (`A.`), a dotted abbreviation (`U.S.`) or a known abbreviation (`Dr.`) is not a break.
 */
export function isPreferredBreakToken(token: string): boolean {
	const core = token.replace(/["'\u2019\u201d)\]]+$/u, '');
	if (/[,;:!?]$/.test(core)) return true;
	if (!core.endsWith('.')) return false;
	if (/^\p{Lu}\.$/u.test(core)) return false;
	if (/^(?:\p{L}\.){2,}$/u.test(core)) return false;
	return !NON_BREAKING_ABBREVIATIONS.has(core.slice(0, -1).toLowerCase());
}

/**
 * Keep a number with the following word ("16 years") when that pair still fits the line.
 * If the pair is too wide, leave the words separate so wrapping can proceed.
 */
export function glueNumberUnits(
	words: readonly string[],
	maxWidthPx: number,
	fontSizePx: number,
	measure: TextMeasure,
): string[] {
	const tokens: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const word = words[i]!;
		const next = words[i + 1];
		if (next && /^\d+$/.test(word)) {
			const pair = `${word} ${next}`;
			if (measure(pair, fontSizePx) <= maxWidthPx) {
				tokens.push(pair);
				i++;
				continue;
			}
		}
		tokens.push(word);
	}
	return tokens;
}

/** Above this many candidate partitions the exhaustive search falls back to plain balancing. */
const PHRASE_SEARCH_LIMIT = 20000;
/** A one-word line narrower than this share of the line width is treated as a tiny orphan. */
const PHRASE_ORPHAN_WIDTH_RATIO = 0.5;

function binomial(n: number, k: number): number {
	if (k < 0 || k > n) return 0;
	let r = 1;
	for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
	return r;
}

/**
 * Phrase-aware wrap for safe modes. Wraps the whole headline by words (never forcing a break after
 * punctuation), using the same line count as a balanced greedy wrap, then picks the partition whose
 * lines are most even. Breaks after `,` `;` `:` or a sentence end are preferred when they cost little
 * evenness, and layouts with a tiny one-word line (under half the line width) are avoided when another layout exists. Initials ("A. B. Smith") and
 * abbreviations ("Dr.") never attract a break. Returns `null` when a single token cannot fit.
 */
export function wrapHeadlinePhrases(
	text: string,
	maxWidthPx: number,
	fontSizePx: number,
	measure: TextMeasure,
): string[] | null {
	const words = text.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return null;
	const tokens = glueNumberUnits(words, maxWidthPx, fontSizePx, measure);
	const greedy = wrapWords(tokens, maxWidthPx, fontSizePx, measure);
	if (!greedy) return null;
	if (greedy.length < 2) return greedy;
	const balanced = balanceLines(tokens, greedy, maxWidthPx, fontSizePx, measure);
	const lineCount = balanced.length;
	if (binomial(tokens.length - 1, lineCount - 1) > PHRASE_SEARCH_LIMIT) return balanced;

	const lastTokenOf = (line: string) => line.split(' ').at(-1) ?? '';
	const candidates = splitWordsIntoLines(tokens, lineCount)
		.filter((lines) => lines.every((line) => measure(line, fontSizePx) <= maxWidthPx))
		.map((lines) => {
			const raggedness = lines.reduce((sum, line) => sum + ((maxWidthPx - measure(line, fontSizePx)) / maxWidthPx) ** 2, 0);
			const internalBreaks = lines.slice(0, -1).map(lastTokenOf);
			// Reward each preferred break; breaking straight after an initial is mildly discouraged.
			const phraseBonus = internalBreaks.reduce(
				(sum, t) => sum + (isPreferredBreakToken(t) ? 0.35 : /^\p{Lu}\.$/u.test(t) ? -0.5 : 0),
				0,
			);
			// A one-word line counts as an orphan only when it is tiny (under half the line width), such as
			// "victims:", "No!" or "A.". A long single word that fills most of the line is fine.
			const orphans = lines.filter(
				(line) => lineWordCount(line) === 1 && measure(line, fontSizePx) < PHRASE_ORPHAN_WIDTH_RATIO * maxWidthPx,
			).length;
			return { lines, raggedness, phraseBonus, orphans };
		});
	if (candidates.length === 0) return balanced;
	const noOrphans = candidates.filter((c) => c.orphans === 0);
	const pool = noOrphans.length > 0 ? noOrphans : candidates;
	pool.sort(
		(a, b) => a.orphans - b.orphans
			|| (a.raggedness - a.phraseBonus) - (b.raggedness - b.phraseBonus)
			|| a.raggedness - b.raggedness,
	);
	return pool[0]!.lines;
}

/**
 * Greedy word wrap into lines no wider than `maxWidthPx`. Returns `null` when a single word is wider than
 * the line (never splits or truncates a word).
 */
export function wrapWords(
	words: readonly string[],
	maxWidthPx: number,
	fontSizePx: number,
	measure: TextMeasure,
): string[] | null {
	const lines: string[] = [];
	let line = '';
	for (const word of words) {
		if (measure(word, fontSizePx) > maxWidthPx) return null;
		const next = line ? `${line} ${word}` : word;
		if (line && measure(next, fontSizePx) > maxWidthPx) {
			lines.push(line);
			line = word;
		} else {
			line = next;
		}
	}
	if (line) lines.push(line);
	return lines;
}

/** Re-wraps at the narrowest width that keeps the same line count, for even line lengths. */
function balanceLines(
	words: readonly string[],
	lines: string[],
	maxWidthPx: number,
	fontSizePx: number,
	measure: TextMeasure,
): string[] {
	if (lines.length < 2) return lines;
	let best = lines;
	let lo = 0;
	let hi = maxWidthPx;
	for (let i = 0; i < 14; i++) {
		const mid = (lo + hi) / 2;
		const candidate = wrapWords(words, mid, fontSizePx, measure);
		if (candidate && candidate.length === lines.length) {
			best = candidate;
			hi = mid;
		} else {
			lo = mid;
		}
	}
	return best;
}

export type HeadlineFit = {
	fontSizePx: number;
	lines: string[];
	/** Height of the stacked headline panels (px), including gaps. */
	blockHeightPx: number;
	/** Per-line panel height (px). */
	lineBoxHeightPx: number;
};

export type FitHeadlineOptions = {
	maxFontPx?: number;
	minFontPx?: number;
	maxLines?: number;
	/** Vertical room available to the headline block (px). */
	maxHeightPx: number;
	/** Width of the text region (px); panel padding is subtracted here. */
	maxWidthPx: number;
	/**
	 * When true (default), a slightly smaller size is accepted if it saves a line. // pragma: allowlist secret
	 * Safe-large sets this false so the largest fitting type wins even with more lines. // pragma: allowlist secret
	 */
	preferFewerLines?: boolean;
	/**
	 * Break on commas/colons and keep number+unit pairs such as "16 years" together.
	 * Used by the safe-area modes.
	 */
	phraseAware?: boolean;
};

/** Height of one headline panel row at `fontSizePx`. */
export function headlineLineBoxHeight(fontSizePx: number): number {
	return Math.ceil(fontSizePx * HEADLINE_LINE_HEIGHT) + 2 * HEADLINE_PAD_Y_PX;
}

/**
 * Picks the font size (within bounds) at which the whole headline wraps into at most `maxLines` panels
 * that fit the width and height: the largest size that fits, or up to `HEADLINE_FEWER_LINES_TOLERANCE_PX`
 * smaller when that saves a line. Never truncates: throws `OgCardLayoutError` if nothing fits.
 */
export function fitHeadline(text: string, measure: TextMeasure, options: FitHeadlineOptions): HeadlineFit {
	const words = text.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) throw new OgCardLayoutError('Card headline is empty');
	const maxFont = options.maxFontPx ?? HEADLINE_MAX_FONT_PX;
	const minFont = options.minFontPx ?? HEADLINE_MIN_FONT_PX;
	const maxLines = options.maxLines ?? HEADLINE_MAX_LINES;
	const preferFewerLines = options.preferFewerLines ?? true; // pragma: allowlist secret
	const phraseAware = options.phraseAware ?? false; // pragma: allowlist secret
	const lineWidthPx = options.maxWidthPx - 2 * HEADLINE_PAD_X_PX;
	if (lineWidthPx <= 0) throw new OgCardLayoutError('Safe area is too narrow for any headline');
	let best: { size: number; wrapped: string[]; blockHeightPx: number; lineBoxHeightPx: number } | null = null;
	let largestFitting: number | null = null;
	for (let size = maxFont; size >= minFont; size -= HEADLINE_FONT_STEP_PX) {
		// Past the tolerance below the largest fitting size, fewer lines are no longer worth a smaller headline.
		if (preferFewerLines && largestFitting !== null && size < largestFitting - HEADLINE_FEWER_LINES_TOLERANCE_PX) break;
		const wrapped = phraseAware
			? wrapHeadlinePhrases(text, lineWidthPx, size, measure)
			: wrapWords(words, lineWidthPx, size, measure);
		if (!wrapped || wrapped.length > maxLines) continue;
		const lineBoxHeightPx = headlineLineBoxHeight(size);
		const blockHeightPx = wrapped.length * lineBoxHeightPx + (wrapped.length - 1) * HEADLINE_LINE_GAP_PX;
		if (blockHeightPx > options.maxHeightPx) continue;
		if (largestFitting === null) largestFitting = size;
		if (!preferFewerLines) {
			best = { size, wrapped, blockHeightPx, lineBoxHeightPx };
			break;
		}
		// Fewest lines wins (less of the photo is covered); sizes descend, so ties keep the larger size.
		if (best === null || wrapped.length < best.wrapped.length) {
			best = { size, wrapped, blockHeightPx, lineBoxHeightPx };
		}
	}
	if (best) {
		const lines = phraseAware
			? best.wrapped
			: balanceLines(words, best.wrapped, lineWidthPx, best.size, measure);
		return { fontSizePx: best.size, lines, blockHeightPx: best.blockHeightPx, lineBoxHeightPx: best.lineBoxHeightPx };
	}
	throw new OgCardLayoutError(
		`Card headline does not fit the safe area at ${minFont}px or larger within ${maxLines} lines `
		+ `(${words.length} words, "${text.trim().slice(0, 80)}"). Set a shorter card headline `
		+ `(--card-title or the social_card_title field); the card never truncates with an ellipsis.`,
	);
}

export type FooterFit = {
	fontSizePx: number;
	lines: string[];
	lineBoxHeightPx: number;
	blockHeightPx: number;
};

export function footerLineBoxHeight(fontSizePx: number): number {
	return Math.ceil(fontSizePx * FOOTER_LINE_HEIGHT) + 2 * FOOTER_PAD_Y_PX;
}

/** Smallest size at which the brand/date footer may stay on one line before it is split in two. */
export const FOOTER_ONE_LINE_MIN_FONT_PX = 22;
export const FOOTER_MAX_LINES = 2;

/**
 * Lays out the brand/date line: one line at the largest size that fits (down to
 * `FOOTER_ONE_LINE_MIN_FONT_PX`); otherwise the segments are grouped greedily into at most two lines
 * (for example "brand • site" and the date) at the largest size where that works. Throws if a segment
 * cannot fit at the minimum size.
 */
export type FitFooterOptions = {
	/** Safe modes keep the brand/date line on one row and shrink until it fits. */
	oneLineOnly?: boolean;
	maxFontPx?: number;
	minFontPx?: number;
};

export function fitFooter(
	segments: readonly string[],
	separator: string,
	measure: TextMeasure,
	maxWidthPx: number,
	options: FitFooterOptions = {},
): FooterFit {
	const parts = segments.map((s) => s.trim()).filter(Boolean);
	if (parts.length === 0) throw new OgCardLayoutError('Footer has no text');
	const lineWidthPx = maxWidthPx - 2 * FOOTER_PAD_X_PX;
	const joined = parts.join(separator);
	const maxFont = options.maxFontPx ?? FOOTER_MAX_FONT_PX;
	const oneLineMin = options.oneLineOnly ? (options.minFontPx ?? 14) : FOOTER_ONE_LINE_MIN_FONT_PX;
	for (let size = maxFont; size >= oneLineMin; size -= 1) {
		if (measure(joined, size) <= lineWidthPx) {
			const box = footerLineBoxHeight(size);
			return { fontSizePx: size, lines: [joined], lineBoxHeightPx: box, blockHeightPx: box };
		}
	}
	if (options.oneLineOnly) {
		throw new OgCardLayoutError(
			`Footer text does not fit on one line inside the safe area at ${oneLineMin}px or larger: ${joined}`,
		);
	}
	for (let size = FOOTER_MAX_FONT_PX; size >= FOOTER_MIN_FONT_PX; size -= 1) {
		if (parts.some((p) => measure(p, size) > lineWidthPx)) continue;
		const lines: string[] = [];
		let line = '';
		for (const part of parts) {
			const next = line ? `${line}${separator}${part}` : part;
			if (line && measure(next, size) > lineWidthPx) {
				lines.push(line);
				line = part;
			} else {
				line = next;
			}
		}
		if (line) lines.push(line);
		if (lines.length > FOOTER_MAX_LINES) continue;
		const box = footerLineBoxHeight(size);
		return {
			fontSizePx: size,
			lines,
			lineBoxHeightPx: box,
			blockHeightPx: lines.length * box + (lines.length - 1) * FOOTER_LINE_GAP_PX,
		};
	}
	throw new OgCardLayoutError(
		`Footer text does not fit the safe area in ${FOOTER_MAX_LINES} lines at ${FOOTER_MIN_FONT_PX}px or larger: ${joined}`,
	);
}

export type CardLayout = {
	area: SafeArea;
	headline: HeadlineFit;
	footer: FooterFit;
	/** Whole stack height (px). */
	stackHeightPx: number;
	/** Top of the stack (y); the stack is anchored to the bottom of the text region. */
	stackTopPx: number;
};

export type LayoutCardInput = {
	headline: string;
	footerSegments: readonly string[];
	footerSeparator: string;
	measureHeadline: TextMeasure;
	measureFooter: TextMeasure;
	area?: SafeAreaOptions;
	/** Override the default max headline size (the square card uses a larger default). */
	maxFontPx?: number;
};

/** Full text layout: footer first (it is small), then the headline gets the remaining height. */
export function layoutCard(input: LayoutCardInput): CardLayout {
	const area = computeSafeArea(input.area);
	const footer = fitFooter(input.footerSegments, input.footerSeparator, input.measureFooter, area.textRegion.width);
	const availableHeight = area.anchorBottom - area.textRegion.top;
	const headline = fitHeadline(input.headline, input.measureHeadline, {
		maxWidthPx: area.textRegion.width,
		maxHeightPx: availableHeight - footer.blockHeightPx - FOOTER_TOP_GAP_PX,
		...(input.maxFontPx !== undefined ? { maxFontPx: input.maxFontPx } : {}),
	});
	const stackHeightPx = headline.blockHeightPx + FOOTER_TOP_GAP_PX + footer.blockHeightPx;
	return { area, headline, footer, stackHeightPx, stackTopPx: area.anchorBottom - stackHeightPx };
}

/** Safe-mode footer: single spaces around the bullet, always one line. */
export const SAFE_FOOTER_SEPARATOR = ' • ';

export function safeFooterText(segments: readonly string[]): string {
	return segments.map((s) => s.trim()).filter(Boolean).join(SAFE_FOOTER_SEPARATOR);
}

/**
 * Fit a safe-mode headline: try the preferred size/line budget first, then extra lines, then a
 * smaller size. Never ellipsizes.
 */
export function fitHeadlineForSafeMode(
	text: string,
	measure: TextMeasure,
	spec: SafeModeSpec,
	box: { maxWidthPx: number; maxHeightPx: number },
): HeadlineFit {
	const attempts: FitHeadlineOptions[] = [];
	const seen = new Set<string>();
	for (const [minFontPx, maxLines] of [
		[spec.preferredMinFontPx, spec.targetLines],
		[spec.preferredMinFontPx, spec.maxLines],
		[spec.minFontPx, spec.maxLines],
	] as const) {
		const key = `${minFontPx}/${maxLines}`;
		if (seen.has(key)) continue; // safe-large: targetLines === maxLines, so the first two attempts coincide
		seen.add(key);
		attempts.push({
			...box,
			maxFontPx: spec.maxFontPx,
			minFontPx,
			maxLines,
			preferFewerLines: spec.preferFewerLines,
			phraseAware: true, // pragma: allowlist secret
		});
	}
	let lastError: unknown;
	for (const attempt of attempts) {
		try {
			return fitHeadline(text, measure, attempt);
		} catch (e) {
			lastError = e;
		}
	}
	throw lastError instanceof Error ? lastError : new OgCardLayoutError(String(lastError));
}

/** Layout for `safe-compact` or `safe-large` on the wide card. */
export function layoutSafeCard(
	input: Omit<LayoutCardInput, 'footerSeparator' | 'maxFontPx'> & {
		mode: SafeLayoutMode;
	},
): CardLayout {
	const spec = SAFE_MODE_SPECS[input.mode];
	const area = computeSafeArea(input.area);
	const footer = fitFooter(
		input.footerSegments,
		SAFE_FOOTER_SEPARATOR,
		input.measureFooter,
		area.textRegion.width,
		{ oneLineOnly: true }, // pragma: allowlist secret
	);
	const availableHeight = area.anchorBottom - area.textRegion.top;
	const headline = fitHeadlineForSafeMode(input.headline, input.measureHeadline, spec, {
		maxWidthPx: area.textRegion.width,
		maxHeightPx: availableHeight - footer.blockHeightPx - FOOTER_TOP_GAP_PX,
	});
	// Safe modes never add an ellipsis (an unfittable headline throws above), so only check that no word
	// was dropped or changed. A title that itself contains "..." or "…" is legitimate.
	const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).join(' ');
	if (words(headline.lines.join(' ')) !== words(input.headline)) {
		throw new OgCardLayoutError('Safe-mode headline layout dropped or changed words');
	}
	const stackHeightPx = headline.blockHeightPx + FOOTER_TOP_GAP_PX + footer.blockHeightPx;
	return { area, headline, footer, stackHeightPx, stackTopPx: area.anchorBottom - stackHeightPx };
}

export type PlannedBox = { label: string; rect: Rect };

/**
 * Planned panel boxes for a safe-area stack. Panels are centred in the text region, matching the
 * rendered card. Used by tests to assert every box stays inside the centred safe square.
 */
export function plannedSafeTextBoxes(
	layout: CardLayout,
	measureHeadline: TextMeasure,
	measureFooter: TextMeasure,
): PlannedBox[] {
	const region = layout.area.textRegion;
	const boxes: PlannedBox[] = [];
	let y = layout.stackTopPx;
	layout.headline.lines.forEach((line, i) => {
		const textW = measureHeadline(line, layout.headline.fontSizePx);
		const panelW = Math.min(region.width, Math.ceil(textW + 2 * HEADLINE_PAD_X_PX));
		const left = region.left + (region.width - panelW) / 2;
		boxes.push({
			label: `headline-${i}`,
			rect: { left, top: y, width: panelW, height: layout.headline.lineBoxHeightPx },
		});
		y += layout.headline.lineBoxHeightPx + (i < layout.headline.lines.length - 1 ? HEADLINE_LINE_GAP_PX : 0);
	});
	const footerTop = layout.stackTopPx + layout.headline.blockHeightPx + FOOTER_TOP_GAP_PX;
	const footerLine = layout.footer.lines.join(SAFE_FOOTER_SEPARATOR);
	const footerTextW = measureFooter(footerLine, layout.footer.fontSizePx);
	const footerW = Math.min(region.width, Math.ceil(footerTextW + 2 * FOOTER_PAD_X_PX));
	const footerLeft = region.left + (region.width - footerW) / 2;
	boxes.push({
		label: 'footer',
		rect: { left: footerLeft, top: footerTop, width: footerW, height: layout.footer.blockHeightPx },
	});
	return boxes;
}

/** Linear-gradient scrim behind the text: transparent at the top, darkest at the bottom. */
export function scrimGradient(opacity: number): string | null {
	assertFiniteNumber('scrim opacity', opacity);
	if (opacity < 0 || opacity > 0.9) {
		throw new OgCardLayoutError(`Scrim opacity must be between 0 and 0.9 (got ${opacity})`);
	}
	if (opacity === 0) return null;
	return `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 30%, rgba(0,0,0,${opacity}) 100%)`;
}

/** Bounding box of pixels whose alpha exceeds `alphaThreshold` in a straight RGBA buffer. `null` if empty. */
export function opaqueBounds(
	rgba: Uint8Array,
	width: number,
	height: number,
	alphaThreshold = 8,
): Rect | null {
	let minX = width;
	let minY = height;
	let maxX = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		const row = y * width * 4;
		for (let x = 0; x < width; x++) {
			if (rgba[row + x * 4 + 3]! > alphaThreshold) {
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	if (maxX < 0) return null;
	return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}


/** Last line when more words remain: word-boundary ellipsis, avoid a clipped trailing word. */
export function appendEllipsisToLine(segment: string, maxCharsPerLine: number): string {
	const trimmed = segment.replace(/[.,;:!?-]+$/u, '');
	const suf = '...';
	const parts = trimmed.split(/\s+/).filter(Boolean);
	if (parts.length >= 2) {
		parts.pop();
	}
	while (parts.length > 0) {
		const core = parts.join(' ');
		const totalLen = core.length + (core.length > 0 ? 1 : 0) + suf.length;
		if (totalLen <= maxCharsPerLine) break;
		parts.pop();
	}
	const lineText = parts.join(' ');
	return lineText.length > 0 ? `${lineText} ${suf}` : suf;
}

/**
 * Classic full-width title wrap from main: up to {@link TITLE_MAX_LINES} rows, ~28 characters each.
 * Used by both the wide and square cards so they share the same lines.
 */
export function wrapTitle(
	title: string,
	maxCharsPerLine = CLASSIC_WRAP_CHARS,
	maxLines = TITLE_MAX_LINES,
): string[] {
	const words = title.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return ['Untitled'];

	const lines: string[] = [];
	let wordIndex = 0;

	function fillLine(hardBreakOversizedWord: boolean): string {
		let line = '';
		while (wordIndex < words.length) {
			const w = words[wordIndex]!;
			const next = line.length > 0 ? `${line} ${w}` : w;
			if (next.length <= maxCharsPerLine) {
				line = next;
				wordIndex++;
			} else if (line.length === 0) {
				if (w.length > maxCharsPerLine && hardBreakOversizedWord) {
					line = `${w.slice(0, Math.max(1, maxCharsPerLine - 1))}…`;
				} else {
					line = w;
				}
				wordIndex++;
				break;
			} else {
				break;
			}
		}
		return line;
	}

	for (let lineIndex = 0; lineIndex < maxLines; lineIndex++) {
		if (wordIndex >= words.length) break;
		const isLastLine = lineIndex === maxLines - 1;
		const segment = fillLine(lineIndex === 0);
		if (segment.length === 0) break;
		if (isLastLine && wordIndex < words.length) {
			lines.push(appendEllipsisToLine(segment, maxCharsPerLine));
		} else {
			lines.push(segment);
		}
	}
	return lines.length > 0 ? lines : ['Untitled'];
}

/** Footer string in the classic layout: "brand  •  site  •  date". */
export function classicFooterText(segments: readonly string[]): string {
	return segments.map((s) => s.trim()).filter(Boolean).join('  •  ');
}

/** Bottom offset of the classic text stack (inset + X title-strip reserve). */
export function classicTextBottomOffsetPx(): number {
	return CLASSIC_INSET_PX + CLASSIC_BOTTOM_RESERVE_PX;
}

/** Canvas size for a wide or square card. */
export function canvasForFormat(format: CardFormat): { width: number; height: number } {
	if (format === 'square') return { width: SQUARE_SIZE, height: SQUARE_SIZE };
	return { width: OG_WIDTH, height: OG_HEIGHT };
}

/** Largest headline size tried on the square card (px). */
export const SQUARE_HEADLINE_MAX_FONT_PX = 130;
/** Square headlines must stay at least this large; the render fails rather than shrinking further. */
export const SQUARE_HEADLINE_MIN_FONT_PX = 100;
export const SQUARE_HEADLINE_MAX_LINES = 4;
/** The text stack (headline + footer) sits in the lower portion of the square and must not exceed this share of the canvas. */
export const SQUARE_TEXT_HEIGHT_RATIO = 0.55;
export const SQUARE_FOOTER_MIN_FONT_PX = 40;
export const SQUARE_FOOTER_MAX_FONT_PX = 44;

/** Footer size scaled from the classic 32px-at-72px ratio, clamped to 40–44px. */
export function squareFooterFontPx(headlineFontPx: number): number {
	const scaled = Math.round((CLASSIC_FOOTER_FONT_PX * headlineFontPx) / CLASSIC_HEADLINE_FONT_PX);
	return Math.max(SQUARE_FOOTER_MIN_FONT_PX, Math.min(SQUARE_FOOTER_MAX_FONT_PX, scaled));
}

/** Max height of the square text stack: the lower ~55% of the 1200px canvas. */
export function squareMaxStackHeightPx(): number {
	return Math.floor(SQUARE_SIZE * SQUARE_TEXT_HEIGHT_RATIO);
}

export function lineWordCount(line: string): number {
	return line.trim().split(/\s+/).filter(Boolean).length;
}

/** A multi-line wrap has an orphan when any line is a single word. A one-line title is not an orphan. */
export function hasOrphanLine(lines: readonly string[]): boolean {
	if (lines.length < 2) return false;
	return lines.some((line) => lineWordCount(line) === 1);
}

/** True when every line could have at least two words. */
export function orphanIsAvoidable(wordCount: number, lineCount: number): boolean {
	return lineCount >= 2 && wordCount >= lineCount * 2;
}

function headlineBlockHeightPx(lineCount: number, fontSizePx: number): number {
	const box = headlineLineBoxHeight(fontSizePx);
	return lineCount * box + Math.max(0, lineCount - 1) * HEADLINE_LINE_GAP_PX;
}

/** Every way to split `words` into `lineCount` non-empty contiguous lines, in order. */
export function splitWordsIntoLines(words: readonly string[], lineCount: number): string[][] {
	if (lineCount < 1 || lineCount > words.length) return [];
	const results: string[][] = [];
	const rec = (start: number, remaining: number, acc: string[]) => {
		if (remaining === 1) {
			results.push([...acc, words.slice(start).join(' ')]);
			return;
		}
		const maxTake = words.length - start - (remaining - 1);
		for (let take = 1; take <= maxTake; take++) {
			rec(start + take, remaining - 1, [...acc, words.slice(start, start + take).join(' ')]);
		}
	};
	rec(0, lineCount, []);
	return results;
}

export type SquareTitleFit = {
	fontSizePx: number;
	lines: string[];
	footerFontPx: number;
	blockHeightPx: number;
};

/**
 * Square-card headline: the largest font in 100–130px at which the title fits in at most 4 lines
 * inside the 60px insets and the lower ~55% of the canvas. Wraps are balanced; a one-word line is
 * rejected when a wrap with at least two words per line exists. Never uses the wide card's wrapTitle.
 */
export function fitSquareTitle(text: string, measure: TextMeasure): SquareTitleFit {
	const words = text.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) throw new OgCardLayoutError('Card headline is empty');
	const lineWidthPx = CLASSIC_TITLE_BLOCK_MAX_PX - 2 * HEADLINE_PAD_X_PX;
	const maxStack = squareMaxStackHeightPx();
	const maxLines = Math.min(SQUARE_HEADLINE_MAX_LINES, words.length);

	let fallback: SquareTitleFit | null = null;
	for (let size = SQUARE_HEADLINE_MAX_FONT_PX; size >= SQUARE_HEADLINE_MIN_FONT_PX; size -= HEADLINE_FONT_STEP_PX) {
		const footerFontPx = squareFooterFontPx(size);
		const footerH = footerLineBoxHeight(footerFontPx);
		type Cand = { lines: string[]; hasOrphan: boolean; avoidable: boolean; variance: number; blockHeightPx: number };
		const candidates: Cand[] = [];
		for (let k = 1; k <= maxLines; k++) {
			const blockH = headlineBlockHeightPx(k, size) + FOOTER_TOP_GAP_PX + footerH;
			if (blockH > maxStack) continue;
			for (const lines of splitWordsIntoLines(words, k)) {
				if (lines.some((line) => measure(line, size) > lineWidthPx)) continue;
				const widths = lines.map((line) => measure(line, size));
				const mean = widths.reduce((a, b) => a + b, 0) / widths.length;
				const variance = widths.reduce((a, w) => a + (w - mean) ** 2, 0) / widths.length;
				const orphan = hasOrphanLine(lines);
				candidates.push({
					lines,
					hasOrphan: orphan,
					avoidable: orphan && orphanIsAvoidable(words.length, k),
					variance,
					blockHeightPx: blockH,
				});
			}
		}
		if (candidates.length === 0) continue;
		const clean = candidates.filter((c) => !c.avoidable);
		const pool = clean.length > 0 ? clean : candidates;
		pool.sort((a, b) => Number(a.hasOrphan) - Number(b.hasOrphan) || a.variance - b.variance || a.lines.length - b.lines.length);
		const pick = pool[0]!;
		const fit: SquareTitleFit = {
			fontSizePx: size,
			lines: pick.lines,
			footerFontPx,
			blockHeightPx: pick.blockHeightPx,
		};
		if (!pick.avoidable) return fit;
		if (!fallback) fallback = fit;
	}
	if (fallback) return fallback;
	throw new OgCardLayoutError(
		`Square card headline does not fit at ${SQUARE_HEADLINE_MIN_FONT_PX}px or larger within ${SQUARE_HEADLINE_MAX_LINES} lines `
		+ `(${words.length} words, "${text.trim().slice(0, 80)}"). Set a shorter card headline `
		+ `(--card-title or the social_card_title field).`,
	);
}
