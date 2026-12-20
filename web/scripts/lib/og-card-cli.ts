/**
 * CLI / env / post-field option parsing and text normalisation shared by `generate-social-images.ts`
 * and `render-social-card-preview.ts`.
 */
import {
	DEFAULT_CARD_LAYOUT_MODE,
	OgCardLayoutError,
	parseCardLayoutMode,
	parseFocalPoint,
	type CardLayoutMode,
	type Point,
	type SafeAreaOptions,
} from './og-card.ts';

/** Common named HTML entities (decode after numeric entities; &amp; handled in map). */
const HTML_NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00A0',
	ndash: '\u2013',
	mdash: '\u2014',
	hellip: '\u2026',
	lsquo: '\u2018',
	rsquo: '\u2019',
	ldquo: '\u201C',
	rdquo: '\u201D',
	bull: '\u2022',
	deg: '\u00B0',
	euro: '\u20AC',
	pound: '\u00A3',
	copy: '\u00A9',
	reg: '\u00AE',
};

function decodeHtmlEntitiesOnce(value: string): string {
	let s = value
		.replace(/&#x([0-9a-f]{1,6});/gi, (full, hex) => {
			const cp = Number.parseInt(hex, 16);
			if (!Number.isFinite(cp) || cp < 0 || cp > 0x10_ffff) return full;
			try {
				return String.fromCodePoint(cp);
			} catch {
				return full;
			}
		})
		.replace(/&#(\d{1,7});/g, (full, dec) => {
			const cp = Number.parseInt(dec, 10);
			if (!Number.isFinite(cp) || cp < 0 || cp > 0x10_ffff) return full;
			try {
				return String.fromCodePoint(cp);
			} catch {
				return full;
			}
		});
	s = s.replace(/&([a-z][a-z0-9]*);/gi, (m, name: string) => HTML_NAMED_ENTITIES[name.toLowerCase()] ?? m);
	return s;
}

/** Unescape HTML entities; repeat passes so `&amp;#39;` etc. collapse correctly. */
function decodeHtmlEntities(value: string): string {
	let s = value;
	for (let i = 0; i < 6; i++) {
		const next = decodeHtmlEntitiesOnce(s);
		if (next === s) break;
		s = next;
	}
	return s;
}

export function normalizeCardText(value: string): string {
	return decodeHtmlEntities(value)
		// Ornamental / uncommon quotes (often missing from display fonts → tofu); use ASCII.
		.replace(/[\u275D\u275E\u301D\u301E\u201C\u201D\u201E\u201F\u00AB\u00BB\uFF02]/g, '"')
		.replace(/[\u275B\u275C\u301F\u2018\u2019\u201A\u201B\uFF07]/g, "'")
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201C\u201D]/g, '"')
		.replace(/\u2013/g, '-')
		.replace(/\u2014/g, '--');
}

export function formatCardDate(value: string | null): string {
	if (!value) return '';
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return '';
	return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Value following `flag` in argv, or `undefined` when the flag is absent or has no value. */
export function readFlagValue(argv: readonly string[], flag: string): string | undefined {
	const i = argv.indexOf(flag);
	if (i < 0) return undefined;
	const v = argv[i + 1];
	return v !== undefined && !v.startsWith('--') ? v.trim() : undefined;
}

export type CardCliOptions = {
	/** `--card-title`: short card-specific headline (overrides `social_card_title` and the post title). */
	cardTitle?: string;
	/** `--focal` / `SOCIAL_CARD_FOCAL`: background focal point. */
	focal?: Point;
	/** `--scrim` / `SOCIAL_CARD_SCRIM`: darkening gradient strength 0..0.9. */
	scrimOpacity?: number;
	/** `--safe-size` / `--safe-margin`: safe-square geometry. */
	area: SafeAreaOptions;
	/** `--mode` / `SOCIAL_CARD_MODE`: wide-card layout. Default `classic`. */
	mode: CardLayoutMode;
	/** `--list-modes`: print the mode catalogue and exit. */
	listModes: boolean;
	/** `--preview-crop`: also write the centred 1:1 crop of the wide card. */
	previewCrop: boolean;
};

/** True when argv asks for `--help` / `-h`. */ // pragma: allowlist secret
export function wantsHelp(argv: readonly string[]): boolean {
	return argv.includes('--help') || argv.includes('-h');
}

function numberOption(name: string, raw: string): number {
	const n = Number(raw);
	if (!Number.isFinite(n)) throw new OgCardLayoutError(`${name} must be a number (got "${raw}")`);
	return n;
}

/**
 * Card options from argv with env fallbacks (`SOCIAL_CARD_SAFE_SIZE`, `SOCIAL_CARD_SAFE_MARGIN`,
 * `SOCIAL_CARD_SCRIM`, `SOCIAL_CARD_FOCAL`, `SOCIAL_CARD_MODE`). Flags win over env; unset values use
 * the defaults in `og-card.ts` (`classic` layout).
 */
export function cardOptionsFromArgs(
	argv: readonly string[],
	env: Record<string, string | undefined> = process.env,
): CardCliOptions {
	const safeSizeRaw = readFlagValue(argv, '--safe-size') ?? env.SOCIAL_CARD_SAFE_SIZE;
	const marginRaw = readFlagValue(argv, '--safe-margin') ?? env.SOCIAL_CARD_SAFE_MARGIN;
	const scrimRaw = readFlagValue(argv, '--scrim') ?? env.SOCIAL_CARD_SCRIM;
	const focalRaw = readFlagValue(argv, '--focal') ?? env.SOCIAL_CARD_FOCAL;
	if (argv.includes('--mode') && readFlagValue(argv, '--mode') === undefined) {
		throw new OgCardLayoutError('--mode requires a value (classic, safe-compact, or safe-large)');
	}
	const modeRaw = readFlagValue(argv, '--mode') ?? env.SOCIAL_CARD_MODE;
	const area: SafeAreaOptions = {};
	if (safeSizeRaw) area.safeSize = numberOption('--safe-size', safeSizeRaw);
	if (marginRaw) area.marginRatio = numberOption('--safe-margin', marginRaw);
	return {
		cardTitle: readFlagValue(argv, '--card-title'),
		focal: focalRaw ? parseFocalPoint(focalRaw) : undefined,
		scrimOpacity: scrimRaw ? numberOption('--scrim', scrimRaw) : undefined,
		area,
		mode: parseCardLayoutMode(modeRaw ?? DEFAULT_CARD_LAYOUT_MODE),
		listModes: argv.includes('--list-modes'),
		previewCrop: argv.includes('--preview-crop'),
	};
}
