/**
 * Social card text safe area: layout maths, the fit/failure paths and an offline end-to-end render
 * (Liberation Sans from pdfjs-dist stands in for the Google fonts, so no network is needed).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';

import {
	DEFAULT_SAFE_SIZE,
	FOOTER_ONE_LINE_MIN_FONT_PX,
	HEADLINE_MIN_FONT_PX,
	OG_HEIGHT,
	OG_WIDTH,
	SQUARE_SIZE,
	OgCardLayoutError,
	optionsForFormat,
	assertBoxesInside,
	computeCoverCrop,
	computeSafeArea,
	fitFooter,
	fitHeadline,
	layoutCard,
	opaqueBounds,
	parseFocalPoint,
	rectInside,
	scrimGradient,
	wrapWords,
	type TextMeasure,
} from './lib/og-card.ts';
import { cardOptionsFromArgs, formatCardDate, normalizeCardText } from './lib/og-card-cli.ts';
import { renderSocialCard } from './lib/og-card-render.ts';

/** Monospace stand-in: every character is 0.6em wide. */
const mono: TextMeasure = (text, size) => text.length * size * 0.6;

describe('computeSafeArea', () => {
	it('defaults to the central 675x675 with a 6% inner margin', () => {
		const a = computeSafeArea();
		assert.deepEqual(a.safe, { left: 263, top: 0, width: 675, height: 675 });
		assert.equal(a.marginPx, 41);
		assert.deepEqual(a.textRegion, { left: 304, top: 41, width: 593, height: 593 });
		assert.equal(a.anchorBottom, 41 + 593 - 45);
	});

	it('is centred horizontally on the card for any configured size', () => {
		const a = computeSafeArea({ safeSize: 600 });
		assert.equal(a.safe.left, 300);
		assert.equal(a.safe.top, 38);
		assert.ok(Math.abs(a.safe.left + a.safe.width / 2 - OG_WIDTH / 2) <= 0.5);
		assert.ok(Math.abs(a.safe.top + a.safe.height / 2 - OG_HEIGHT / 2) <= 0.5);
	});

	it('rejects a safe size larger than the short side, too small, or a bad margin', () => {
		assert.throws(() => computeSafeArea({ safeSize: 800 }), OgCardLayoutError);
		assert.throws(() => computeSafeArea({ safeSize: 100 }), OgCardLayoutError);
		assert.throws(() => computeSafeArea({ marginRatio: 0.5 }), OgCardLayoutError);
		assert.throws(() => computeSafeArea({ safeSize: Number.NaN }), OgCardLayoutError);
	});
});

describe('assertBoxesInside', () => {
	const region = { left: 100, top: 0, width: 400, height: 400 };
	it('passes boxes inside the region', () => {
		assert.ok(rectInside({ left: 100, top: 0, width: 400, height: 400 }, region));
		assertBoxesInside([{ label: 'a', rect: { left: 120, top: 10, width: 300, height: 100 } }], region);
	});
	it('fails with a message naming each box that sticks out (the failure path)', () => {
		assert.throws(
			() =>
				assertBoxesInside(
					[
						{ label: 'ok', rect: { left: 120, top: 10, width: 300, height: 100 } },
						{ label: 'headline', rect: { left: 90, top: 10, width: 300, height: 100 } },
					],
					region,
					0,
				),
			(e: unknown) => e instanceof OgCardLayoutError && /headline/.test(e.message) && !/ok at/.test(e.message),
		);
	});
	it('honours a pixel tolerance', () => {
		assertBoxesInside([{ label: 'a', rect: { left: 99, top: 0, width: 300, height: 10 } }], region, 1);
		assert.throws(() => assertBoxesInside([{ label: 'a', rect: { left: 98, top: 0, width: 300, height: 10 } }], region, 1));
	});
});

describe('parseFocalPoint', () => {
	it('defaults to the centre', () => {
		assert.deepEqual(parseFocalPoint(undefined), { x: 0.5, y: 0.5 });
		assert.deepEqual(parseFocalPoint(null), { x: 0.5, y: 0.5 });
		assert.deepEqual(parseFocalPoint(''), { x: 0.5, y: 0.5 });
	});
	it('reads fractions, percentages, spaces and objects', () => {
		assert.deepEqual(parseFocalPoint('0.42,0.2'), { x: 0.42, y: 0.2 });
		assert.deepEqual(parseFocalPoint('42%, 20%'), { x: 0.42, y: 0.2 });
		assert.deepEqual(parseFocalPoint('0.1 0.9'), { x: 0.1, y: 0.9 });
		assert.deepEqual(parseFocalPoint({ x: 0.3, y: 0.7 }), { x: 0.3, y: 0.7 });
	});
	it('rejects out-of-range or malformed values', () => {
		assert.throws(() => parseFocalPoint('1.5,0.2'), OgCardLayoutError);
		assert.throws(() => parseFocalPoint('0.5'), OgCardLayoutError);
		assert.throws(() => parseFocalPoint('a,b'), OgCardLayoutError);
	});
});

describe('computeCoverCrop', () => {
	it('keeps the output aspect ratio and centres by default', () => {
		const c = computeCoverCrop(2190, 1669, 1200, 675);
		assert.equal(c.width, 2190);
		assert.equal(c.height, 1232);
		assert.equal(c.left, 0);
		assert.equal(c.top, Math.round(0.5 * 1669 - 1232 / 2));
	});
	it('moves the window to the focal point and clamps at the image edges', () => {
		const top = computeCoverCrop(2190, 1669, 1200, 675, { x: 0.42, y: 0.1 });
		assert.equal(top.top, 0, 'a focal point near the top pins the window to the top edge');
		const bottom = computeCoverCrop(2190, 1669, 1200, 675, { x: 0.5, y: 1 });
		assert.equal(bottom.top + bottom.height, 1669);
		const mid = computeCoverCrop(2190, 1669, 1200, 675, { x: 0.5, y: 0.5 });
		const low = computeCoverCrop(2190, 1669, 1200, 675, { x: 0.5, y: 0.7 });
		assert.ok(low.top > mid.top);
	});
	it('handles a tall image by sliding horizontally', () => {
		const c = computeCoverCrop(1000, 3000, 1200, 675, { x: 0.5, y: 0.2 });
		assert.equal(c.width, 1000);
		assert.equal(c.height, Math.round(675 / 1.2));
		assert.ok(c.top >= 0 && c.top + c.height <= 3000);
	});
	it('rejects non-positive dimensions', () => {
		assert.throws(() => computeCoverCrop(0, 10, 10, 10), OgCardLayoutError);
	});
});

describe('wrapWords / fitHeadline', () => {
	it('wraps greedily and never splits a word', () => {
		const lines = wrapWords(['aaa', 'bbb', 'cc'], 7 * 10 * 0.6, 10, mono);
		assert.deepEqual(lines, ['aaa bbb', 'cc']);
		assert.equal(wrapWords(['averyveryverylongword'], 50, 10, mono), null);
	});

	it('picks a size whose lines all fit, with no ellipsis and no lost words', () => {
		const text = 'Vivarium Novum founder Luigi Miraglia arrested';
		const fit = fitHeadline(text, mono, { maxWidthPx: 593, maxHeightPx: 400 });
		assert.ok(fit.fontSizePx <= 72 && fit.fontSizePx >= HEADLINE_MIN_FONT_PX);
		assert.equal(fit.lines.join(' '), text);
		assert.ok(!fit.lines.some((l) => /…|\.\.\./.test(l)));
		for (const l of fit.lines) assert.ok(mono(l, fit.fontSizePx) <= 593 - 48 + 0.001);
		assert.ok(fit.blockHeightPx <= 400);
	});

	it('prefers fewer lines when only a slightly smaller font is needed', () => {
		const text = 'aaaa bbbb cccc';
		// At 72px mono, 'aaaa bbbb' is 9*43.2=388.8 wide; 'aaaa bbbb cccc' needs 604.8. Width 545 -> 2 lines at 72,
		// 1 line needs <= 545/ (14*0.6)=64.9px: within the 12px tolerance of 72.
		const fit = fitHeadline(text, mono, { maxWidthPx: 593, maxHeightPx: 400 });
		assert.equal(fit.lines.length, 1);
		assert.ok(fit.fontSizePx <= 64);
	});

	it('balances line lengths for the same line count', () => {
		const fit = fitHeadline('aa bb cc dd', mono, { maxWidthPx: 593, maxHeightPx: 400, maxFontPx: 40, minFontPx: 40 });
		assert.deepEqual(fit.lines.length, 1);
		const two = fitHeadline('aaaaaa bbbbbb cccccc dddddd', mono, { maxWidthPx: 593, maxHeightPx: 400, maxFontPx: 56, minFontPx: 56 });
		assert.deepEqual(two.lines, ['aaaaaa bbbbbb', 'cccccc dddddd']);
	});

	it('FAILS with a clear error instead of truncating when nothing fits', () => {
		const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
		assert.throws(
			() => fitHeadline(long, mono, { maxWidthPx: 593, maxHeightPx: 400 }),
			(e: unknown) =>
				e instanceof OgCardLayoutError
				&& /does not fit the safe area/.test(e.message)
				&& /never truncates/.test(e.message),
		);
		assert.throws(() => fitHeadline('x'.repeat(80), mono, { maxWidthPx: 593, maxHeightPx: 400 }), OgCardLayoutError);
		assert.throws(() => fitHeadline('   ', mono, { maxWidthPx: 593, maxHeightPx: 400 }), /empty/);
	});

	it('fails when the height budget is too small even at the minimum size', () => {
		assert.throws(() => fitHeadline('Short title', mono, { maxWidthPx: 593, maxHeightPx: 30 }), OgCardLayoutError);
	});
});

describe('fitFooter', () => {
	it('keeps one line when it fits at a readable size', () => {
		const f = fitFooter(['freedom times', 'freedomtimes.news', '07 Dec 2026'], ' • ', (t, s) => t.length * s * 0.45, 593);
		assert.equal(f.lines.length, 1);
		assert.ok(f.fontSizePx >= FOOTER_ONE_LINE_MIN_FONT_PX);
	});
	it('splits into at most two lines when one line would be too small', () => {
		const f = fitFooter(['freedom times', 'freedomtimes.news', '07 Dec 2026'], ' • ', (t, s) => t.length * s * 0.62, 593);
		assert.equal(f.lines.length, 2);
		assert.equal(f.lines.join(' • '), 'freedom times • freedomtimes.news • 07 Dec 2026');
		assert.ok(f.lines.every((l) => l.length * f.fontSizePx * 0.62 <= 593 - 48));
	});
	it('throws when a segment cannot fit', () => {
		assert.throws(() => fitFooter(['x'.repeat(200)], ' • ', mono, 593), OgCardLayoutError);
		assert.throws(() => fitFooter([], ' • ', mono, 593), OgCardLayoutError);
	});
});

describe('layoutCard', () => {
	it('stacks footer under the headline, anchored inside the text region', () => {
		const l = layoutCard({
			headline: 'Vivarium Novum founder arrested',
			footerSegments: ['freedom times', 'freedomtimes.news', '07 Dec 2026'],
			footerSeparator: ' • ',
			measureHeadline: mono,
			measureFooter: (t, s) => t.length * s * 0.45,
		});
		assert.ok(l.stackTopPx >= l.area.textRegion.top);
		assert.equal(l.stackTopPx + l.stackHeightPx, l.area.anchorBottom);
		assert.ok(l.area.anchorBottom <= l.area.textRegion.top + l.area.textRegion.height);
	});
});

describe('scrimGradient / opaqueBounds / options', () => {
	it('scrim 0 disables the gradient; out-of-range throws', () => {
		assert.equal(scrimGradient(0), null);
		assert.match(scrimGradient(0.3)!, /linear-gradient\(to bottom.*rgba\(0,0,0,0\.3\)/);
		assert.throws(() => scrimGradient(1), OgCardLayoutError);
	});
	it('opaqueBounds finds the box of non-transparent pixels', () => {
		const w = 6;
		const h = 4;
		const px = new Uint8Array(w * h * 4);
		px[(1 * w + 2) * 4 + 3] = 255;
		px[(2 * w + 4) * 4 + 3] = 255;
		assert.deepEqual(opaqueBounds(px, w, h), { left: 2, top: 1, width: 3, height: 2 });
		assert.equal(opaqueBounds(new Uint8Array(w * h * 4), w, h), null);
	});
	it('cardOptionsFromArgs: flags beat env; env beats defaults; bad numbers throw', () => {
		const o = cardOptionsFromArgs(
			['slug', '--card-title', 'Short', '--focal', '0.4,0.2', '--safe-size', '600'],
			{ SOCIAL_CARD_SAFE_SIZE: '500', SOCIAL_CARD_SCRIM: '0.5', SOCIAL_CARD_SAFE_MARGIN: '0.08' },
		);
		assert.equal(o.cardTitle, 'Short');
		assert.deepEqual(o.focal, { x: 0.4, y: 0.2 });
		assert.equal(o.area.safeSize, 600);
		assert.equal(o.area.marginRatio, 0.08);
		assert.equal(o.scrimOpacity, 0.5);
		assert.deepEqual(cardOptionsFromArgs([], {}).area, {});
		assert.equal(DEFAULT_SAFE_SIZE, 675);
		assert.throws(() => cardOptionsFromArgs(['--safe-size', 'big'], {}), OgCardLayoutError);
	});
	it('keeps the existing text normalisation and date format', () => {
		assert.equal(normalizeCardText('A &amp; B \u2013 \u201Cquoted\u201D'), 'A & B - "quoted"');
		assert.equal(formatCardDate('2026-12-07T09:00:00Z'), '07 Dec 2026');
		assert.equal(formatCardDate(null), '');
	});
});

describe('renderSocialCard (offline end to end)', () => {
	const require = createRequire(import.meta.url);
	const fontPath = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts', 'LiberationSans-Bold.ttf');
	const fontBytes = readFileSync(fontPath);
	const font = fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) as ArrayBuffer;
	const fonts = { playfair: font, noto900: font };

	it('renders the card, a square preview of the safe area, and all text sits inside it', async () => {
		const bg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#556677' } }).jpeg().toBuffer();
		const out = await renderSocialCard({
			headline: 'Vivarium Novum founder Luigi Miraglia arrested',
			footerSegments: ['freedom times', 'freedomtimes.news', '07 Dec 2026'],
			fonts,
			background: bg,
			focal: { x: 0.4, y: 0.2 },
		});
		const card = await sharp(out.png).metadata();
		assert.equal(card.width, OG_WIDTH);
		assert.equal(card.height, OG_HEIGHT);
		assert.ok(out.squarePreviewPng);
		const square = await sharp(out.squarePreviewPng).metadata();
		assert.equal(square.width, 675);
		assert.equal(square.height, 675);
		assert.ok(rectInside(out.measuredTextBounds, out.layout.area.textRegion, 1));
		assert.ok(out.measuredTextBounds.left >= out.layout.area.safe.left);
		assert.ok(out.measuredTextBounds.left + out.measuredTextBounds.width <= out.layout.area.safe.left + 675);
		assert.equal(out.layout.headline.lines.join(' '), 'Vivarium Novum founder Luigi Miraglia arrested');
	});

	it('honours a smaller configured safe size', async () => {
		const out = await renderSocialCard({
			headline: 'Short headline',
			footerSegments: ['freedom times', 'freedomtimes.news'],
			fonts,
			area: { safeSize: 500 },
		});
		assert.equal(out.layout.area.safe.width, 500);
		assert.ok(rectInside(out.measuredTextBounds, out.layout.area.textRegion, 1));
		assert.ok(out.squarePreviewPng);
		assert.equal((await sharp(out.squarePreviewPng).metadata()).width, 500);
	});

	it('fails (no card, no ellipsis) when the headline cannot fit', async () => {
		const long = Array.from({ length: 60 }, (_, i) => `headline${i}`).join(' ');
		await assert.rejects(
			renderSocialCard({ headline: long, footerSegments: ['freedom times'], fonts }),
			(e: unknown) => e instanceof OgCardLayoutError && /does not fit the safe area/.test(e.message),
		);
	});

	it('renders a true 1200x1200 square card, laid out for the square, not a crop of the wide card', async () => {
		const bg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#334455' } }).jpeg().toBuffer();
		const out = await renderSocialCard({
			headline: 'Vivarium Novum founder arrested',
			footerSegments: ['freedom times', 'freedomtimes.news', '07 Dec 2026'],
			fonts,
			background: bg,
			format: 'square',
		});
		const meta = await sharp(out.png).metadata();
		assert.equal(meta.width, SQUARE_SIZE);
		assert.equal(meta.height, SQUARE_SIZE);
		assert.equal(out.format, 'square');
		assert.equal(out.squarePreviewPng, undefined);
		assert.equal(out.layout.area.safe.width, SQUARE_SIZE);
		assert.equal(out.layout.area.safe.left, 0);
		assert.ok(rectInside(out.measuredTextBounds, out.layout.area.textRegion, 1));
		assert.equal(out.layout.headline.lines.join(' '), 'Vivarium Novum founder arrested');
		// Wider text region than the wide card's 593px inset, so type can be larger.
		assert.ok(out.layout.area.textRegion.width > 593);
	});
});

describe('optionsForFormat', () => {
	it('square uses a 1200x1200 canvas whose safe area is the full card', () => {
		const f = optionsForFormat('square');
		assert.equal(f.width, 1200);
		assert.equal(f.height, 1200);
		assert.equal(f.area.safeSize, 1200);
		assert.ok((f.maxFontPx ?? 0) > 72);
	});
	it('wide keeps 1200x675', () => {
		const f = optionsForFormat('wide');
		assert.equal(f.width, OG_WIDTH);
		assert.equal(f.height, OG_HEIGHT);
	});
});
