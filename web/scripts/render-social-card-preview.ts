/**
 * Offline social-card preview: renders the wide 1200x675 card and a 1200x1200 square card
 * from a local background image, with no EmDash access, upload or publish. The wide card defaults
 * to the classic full-width layout; `--mode safe-compact` / `--mode safe-large` keep type inside
 * the centred 675x675 square. The square card wraps and sizes the title independently.
 *
 *   cd web
 *   npx tsx scripts/render-social-card-preview.ts --title "Vivarium Novum founder Luigi Miraglia arrested" \
 *     --date 2026-12-06 --bg-file ./hero.jpg --focal 0.5,0.3 --mode safe-compact --preview-crop \
 *     --out-dir .release --name my-card
 *
 * Writes `<out-dir>/<name>-social.png` (wide) and `<out-dir>/<name>-social-square.png` (square).
 * `--preview-crop` also writes `<out-dir>/<name>-social-crop.png` (centred 1:1 of the wide card).
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { SITE_DISPLAY_NAME } from '../src/lib/site-brand';
import { OgCardLayoutError, cardLayoutModesHelp } from './lib/og-card.ts';
import { cropWideCardCentreSquare, loadCardFonts, renderSocialCard, type RenderedCard } from './lib/og-card-render.ts';
import { cardOptionsFromArgs, formatCardDate, normalizeCardText, readFlagValue, wantsHelp } from './lib/og-card-cli.ts';

function summarise(label: string, rendered: RenderedCard, file: string) {
	return {
		label,
		file,
		size: `${rendered.width}x${rendered.height}`,
		mode: rendered.mode,
		titleLines: rendered.titleLines,
		headlineFontPx: rendered.headlineFontPx,
		footerFontPx: rendered.footerFontPx,
		footerText: rendered.footerText,
	};
}

function previewUsage(): string {
	return [
		'Usage: tsx scripts/render-social-card-preview.ts --title "<headline>" [--date YYYY-MM-DD] [--bg-file <path>] [--focal x,y] [--mode classic|safe-compact|safe-large] [--preview-crop] [--out-dir <dir>] [--name <name>]',
		'       tsx scripts/render-social-card-preview.ts --list-modes',
		cardLayoutModesHelp(),
	].join('\n');
}

async function main() {
	const argv = process.argv.slice(2);
	if (argv.includes('--list-modes')) {
		console.log(cardLayoutModesHelp());
		return;
	}
	if (wantsHelp(argv)) {
		console.log(previewUsage());
		return;
	}
	const title = readFlagValue(argv, '--title');
	if (!title) {
		console.error(previewUsage());
		process.exit(1);
	}
	const opts = cardOptionsFromArgs(argv);
	const bgFile = readFlagValue(argv, '--bg-file');
	const outDir = path.resolve(readFlagValue(argv, '--out-dir') ?? '.release');
	const name = readFlagValue(argv, '--name') ?? 'card-preview';
	const dateRaw = readFlagValue(argv, '--date');
	const dateText = dateRaw ? formatCardDate(dateRaw) : '';

	const fonts = await loadCardFonts();
	const background = bgFile ? await fs.readFile(bgFile) : null;
	const base = {
		headline: normalizeCardText(title),
		footerSegments: [SITE_DISPLAY_NAME, 'freedomtimes.news', ...(dateText ? [dateText] : [])],
		fonts,
		background,
		focal: opts.focal,
		area: opts.area,
		scrimOpacity: opts.scrimOpacity,
		mode: opts.mode,
	};
	const wide = await renderSocialCard({ ...base, format: 'wide' });
	let square: RenderedCard | null = null;
	let squareError: string | undefined;
	try {
		square = await renderSocialCard({ ...base, format: 'square' });
	} catch (e) {
		if (!(e instanceof OgCardLayoutError)) throw e;
		squareError = e.message;
		console.error(`Square card skipped: ${e.message}`);
	}
	await fs.mkdir(outDir, { recursive: true });
	const widePath = path.join(outDir, `${name}-social.png`);
	await fs.writeFile(widePath, wide.png);
	const summary: Record<string, unknown> = {
		mode: opts.mode,
		wide: summarise('wide', wide, widePath),
	};
	if (square) {
		const squarePath = path.join(outDir, `${name}-social-square.png`);
		await fs.writeFile(squarePath, square.png);
		summary.square = summarise('square', square, squarePath);
	} else {
		summary.square = { skipped: true, reason: squareError }; // pragma: allowlist secret
	}
	if (opts.previewCrop) {
		const cropPng = await cropWideCardCentreSquare(wide.png, opts.area);
		const cropPath = path.join(outDir, `${name}-social-crop.png`);
		await fs.writeFile(cropPath, cropPng);
		summary.crop = { label: 'centre-crop', file: cropPath, size: '675x675' };
	}
	console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
