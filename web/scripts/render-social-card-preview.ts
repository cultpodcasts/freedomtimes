/**
 * Offline social-card preview: renders the card (and its centred-square crop) from a local background
 * image, with no EmDash access, upload or publish. Uses the same layout and safe-area checks as
 * `generate-social-images.ts`; exits non-zero if the text does not fit the safe area.
 *
 *   cd web
 *   npx tsx scripts/render-social-card-preview.ts --title "Vivarium Novum founder Luigi Miraglia arrested" \
 *     --date 2026-12-06 --bg-file ./hero.jpg --focal 0.5,0.3 --out-dir .release --name my-card
 *
 * Writes `<out-dir>/<name>-social.png` and `<out-dir>/<name>-social-square-preview.png`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { SITE_DISPLAY_NAME } from '../src/lib/site-brand';
import { parseFocalPoint, OgCardLayoutError } from './lib/og-card.ts';
import { loadCardFonts, renderSocialCard } from './lib/og-card-render.ts';
import { cardOptionsFromArgs, formatCardDate, normalizeCardText, readFlagValue } from './lib/og-card-cli.ts';

async function main() {
	const argv = process.argv.slice(2);
	const title = readFlagValue(argv, '--title');
	if (!title) {
		console.error('Usage: tsx scripts/render-social-card-preview.ts --title "<headline>" [--date YYYY-MM-DD] [--bg-file <path>] [--focal x,y] [--safe-size N] [--safe-margin 0.06] [--scrim 0.3] [--out-dir <dir>] [--name <name>]');
		process.exit(1);
	}
	const opts = cardOptionsFromArgs(argv);
	const bgFile = readFlagValue(argv, '--bg-file');
	const outDir = path.resolve(readFlagValue(argv, '--out-dir') ?? '.release');
	const name = readFlagValue(argv, '--name') ?? 'card-preview';
	const dateRaw = readFlagValue(argv, '--date');
	const dateText = dateRaw ? formatCardDate(dateRaw) : '';

	const fonts = await loadCardFonts();
	const rendered = await renderSocialCard({
		headline: normalizeCardText(title),
		footerSegments: [SITE_DISPLAY_NAME, 'freedomtimes.news', ...(dateText ? [dateText] : [])],
		fonts,
		background: bgFile ? await fs.readFile(bgFile) : null,
		focal: opts.focal,
		scrimOpacity: opts.scrimOpacity,
		area: opts.area,
	});
	await fs.mkdir(outDir, { recursive: true });
	const cardPath = path.join(outDir, `${name}-social.png`);
	const squarePath = path.join(outDir, `${name}-social-square-preview.png`);
	await fs.writeFile(cardPath, rendered.png);
	await fs.writeFile(squarePath, rendered.squarePreviewPng);
	const { headline, footer, area } = rendered.layout;
	console.log(JSON.stringify({
		card: cardPath,
		squarePreview: squarePath,
		headlineFontPx: headline.fontSizePx,
		headlineLines: headline.lines,
		footerFontPx: footer.fontSizePx,
		footerLines: footer.lines,
		safeArea: area.safe,
		textRegion: area.textRegion,
		measuredTextBounds: rendered.measuredTextBounds,
	}, null, 2));
}

main().catch((e) => {
	console.error(e instanceof OgCardLayoutError ? `Safe-area check failed: ${e.message}` : e);
	process.exit(1);
});
