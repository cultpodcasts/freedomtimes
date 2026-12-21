/**
 * Official social cards: classic full-width wrap, canvas sizes, leftover layout maths,
 * and an offline end-to-end render (Liberation Sans from pdfjs-dist stands in for the
 * Google fonts, so no network is needed).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import { OG_SQUARE_HEIGHT, OG_SQUARE_WIDTH, OG_WIDE_HEIGHT, OG_WIDE_WIDTH } from '../src/lib/seo/og-images.ts';

import {
	DEFAULT_CARD_LAYOUT_MODE,
	DEFAULT_SAFE_SIZE,
	FOOTER_ONE_LINE_MIN_FONT_PX,
	HEADLINE_MIN_FONT_PX,
	OG_HEIGHT,
	OG_WIDTH,
	SAFE_COMPACT_SPEC,
	SAFE_LARGE_SPEC,
	SQUARE_SIZE,
	OgCardLayoutError,
	optionsForFormat,
	wrapTitle,
	classicFooterText,
	fitSquareTitle,
	hasOrphanLine,
	SQUARE_HEADLINE_MIN_FONT_PX,
	SQUARE_FOOTER_MIN_FONT_PX,
	SQUARE_FOOTER_MAX_FONT_PX,
	assertBoxesInside,
	computeCoverCrop,
	computeSafeArea,
	fitFooter,
	fitHeadline,
	layoutCard,
	layoutSafeCard,
	opaqueBounds,
	parseCardLayoutMode,
	parseFocalPoint,
	plannedSafeTextBoxes,
	rectInside,
	safeFooterText,
	scrimGradient,
	isPreferredBreakToken,
	wrapHeadlinePhrases,
	wrapWords,
	type TextMeasure,
} from './lib/og-card.ts';
import { cardOptionsFromArgs, formatCardDate, normalizeCardText } from './lib/og-card-cli.ts';
import { cropWideCardCentreSquare, renderSocialCard } from './lib/og-card-render.ts';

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
		assert.equal(cardOptionsFromArgs([], {}).mode, DEFAULT_CARD_LAYOUT_MODE);
		assert.equal(DEFAULT_SAFE_SIZE, 675);
		assert.throws(() => cardOptionsFromArgs(['--safe-size', 'big'], {}), OgCardLayoutError);
	});
	it('cardOptionsFromArgs: --mode and SOCIAL_CARD_MODE; flags beat env; unknown mode throws', () => {
		assert.equal(cardOptionsFromArgs(['--mode', 'safe-compact'], {}).mode, 'safe-compact');
		assert.equal(cardOptionsFromArgs(['--mode', 'safe-large'], { SOCIAL_CARD_MODE: 'classic' }).mode, 'safe-large');
		assert.equal(cardOptionsFromArgs([], { SOCIAL_CARD_MODE: 'safe-compact' }).mode, 'safe-compact');
		assert.equal(cardOptionsFromArgs(['--list-modes'], {}).listModes, true); // pragma: allowlist secret
		assert.equal(cardOptionsFromArgs(['--preview-crop'], {}).previewCrop, true); // pragma: allowlist secret
		assert.throws(() => cardOptionsFromArgs(['--mode', 'wide'], {}), OgCardLayoutError);
		assert.throws(() => cardOptionsFromArgs(['--mode'], {}), OgCardLayoutError);
		assert.equal(parseCardLayoutMode(undefined), 'classic');
		assert.throws(() => parseCardLayoutMode('poster'), OgCardLayoutError);
	});
	it('keeps the existing text normalisation and date format', () => {
		assert.equal(normalizeCardText('A &amp; B \u2013 \u201Cquoted\u201D'), 'A & B - "quoted"');
		assert.equal(formatCardDate('2026-12-07T09:00:00Z'), '07 Dec 2026');
		assert.equal(formatCardDate(null), '');
	});
});

describe('wrapTitle (classic layout)', () => {
	it('wraps at about 28 characters without cutting a mid-length headline', () => {
		assert.deepEqual(
			wrapTitle('Vivarium Novum founder Luigi Miraglia arrested'),
			['Vivarium Novum founder Luigi', 'Miraglia arrested'],
		);
	});
	it('adds a word-boundary ellipsis on the last line when the title is too long', () => {
		const lines = wrapTitle(
			'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone',
		);
		assert.equal(lines.length, 4);
		assert.ok(lines[3]!.endsWith('...'));
	});
});

describe('renderSocialCard (offline end to end)', () => {
	const require = createRequire(import.meta.url);
	const fontPath = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts', 'LiberationSans-Bold.ttf');
	const fontBytes = readFileSync(fontPath);
	const font = fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) as ArrayBuffer;
	const fonts = { playfair: font, noto900: font };
	const headline = 'Vivarium Novum founder Luigi Miraglia arrested';
	const footerSegments = ['freedom times', 'freedomtimes.news', '07 Dec 2026'];

	it('renders a 1200x675 wide card with the classic full-width text (not a centred-square constraint)', async () => {
		const bg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#556677' } }).jpeg().toBuffer();
		const out = await renderSocialCard({
			headline,
			footerSegments,
			fonts,
			background: bg,
			focal: { x: 0.4, y: 0.2 },
		});
		const card = await sharp(out.png).metadata();
		assert.equal(card.width, OG_WIDTH);
		assert.equal(card.height, OG_HEIGHT);
		assert.equal(out.format, 'wide');
		assert.deepEqual(out.titleLines, wrapTitle(headline));
		assert.equal(out.footerText, classicFooterText(footerSegments));
	});

	it('ignores a configured safe size: the wide card stays full-width and still renders', async () => {
		const out = await renderSocialCard({
			headline: 'Short headline',
			footerSegments: ['freedom times', 'freedomtimes.news'],
			fonts,
			area: { safeSize: 500 },
		});
		assert.equal(out.width, OG_WIDTH);
		assert.equal(out.height, OG_HEIGHT);
		assert.deepEqual(out.titleLines, ['Short headline']);
	});

	it('ellipsizes a too-long headline instead of failing the render', async () => {
		const long = Array.from({ length: 60 }, (_, i) => `headline${i}`).join(' ');
		const out = await renderSocialCard({ headline: long, footerSegments: ['freedom times'], fonts });
		assert.equal(out.titleLines.length, 4);
		assert.ok(out.titleLines[3]!.endsWith('...'));
		assert.equal(out.width, OG_WIDTH);
	});

	it('renders PNGs at exactly the sizes the head tags advertise (shared og-images constants)', async () => {
		assert.equal(OG_WIDTH, OG_WIDE_WIDTH);
		assert.equal(OG_HEIGHT, OG_WIDE_HEIGHT);
		assert.equal(SQUARE_SIZE, OG_SQUARE_WIDTH);
		assert.equal(SQUARE_SIZE, OG_SQUARE_HEIGHT);
		const base = { headline: 'Short headline', footerSegments: ['freedom times', 'freedomtimes.news'], fonts };
		const wide = await sharp((await renderSocialCard({ ...base, format: 'wide' })).png).metadata();
		const square = await sharp((await renderSocialCard({ ...base, format: 'square' })).png).metadata();
		assert.deepEqual([wide.width, wide.height], [OG_WIDE_WIDTH, OG_WIDE_HEIGHT]);
		assert.deepEqual([square.width, square.height], [OG_SQUARE_WIDTH, OG_SQUARE_HEIGHT]);
	});

	it('renders a 1200x1200 square card with a larger independent wrap, no avoidable orphans', async () => {
		const bg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#334455' } }).jpeg().toBuffer();
		const shared = { headline, footerSegments, fonts, background: bg, focal: { x: 0.4, y: 0.2 } };
		const wide = await renderSocialCard({ ...shared, format: 'wide' });
		const square = await renderSocialCard({ ...shared, format: 'square' });
		const meta = await sharp(square.png).metadata();
		assert.equal(meta.width, SQUARE_SIZE);
		assert.equal(meta.height, SQUARE_SIZE);
		assert.equal(square.format, 'square');
		assert.equal(wide.headlineFontPx, 72);
		assert.equal(wide.footerFontPx, 32);
		assert.deepEqual(wide.titleLines, wrapTitle(headline));
		assert.ok(square.headlineFontPx >= SQUARE_HEADLINE_MIN_FONT_PX);
		assert.ok(square.footerFontPx >= SQUARE_FOOTER_MIN_FONT_PX);
		assert.ok(square.footerFontPx <= SQUARE_FOOTER_MAX_FONT_PX);
		assert.ok(square.titleLines.length >= 2 && square.titleLines.length <= 4);
		assert.equal(hasOrphanLine(square.titleLines), false);
		assert.notDeepEqual(square.titleLines, wide.titleLines);
		assert.equal(square.footerText, wide.footerText);
	});
});

describe('fitSquareTitle', () => {
	it('picks a font of at least 100px and a balanced wrap with no one-word lines', () => {
		const fit = fitSquareTitle('Vivarium Novum founder Luigi Miraglia arrested', mono);
		assert.ok(fit.fontSizePx >= SQUARE_HEADLINE_MIN_FONT_PX);
		assert.ok(fit.fontSizePx <= 130);
		assert.ok(fit.footerFontPx >= SQUARE_FOOTER_MIN_FONT_PX && fit.footerFontPx <= SQUARE_FOOTER_MAX_FONT_PX);
		assert.deepEqual(fit.lines, ['Vivarium Novum', 'founder Luigi', 'Miraglia arrested']);
		assert.equal(hasOrphanLine(fit.lines), false);
	});
	it('does not leave a one-word last line when the words could be balanced', () => {
		const fit = fitSquareTitle('Alpha beta gamma delta epsilon zeta', mono);
		assert.ok(fit.fontSizePx >= SQUARE_HEADLINE_MIN_FONT_PX);
		assert.equal(hasOrphanLine(fit.lines), false);
		assert.ok(!fit.lines.at(-1) || fit.lines.at(-1)!.split(/\s+/).length >= 2);
	});
	it('allows a one-word title as a single line', () => {
		const fit = fitSquareTitle('Miraglia', mono);
		assert.deepEqual(fit.lines, ['Miraglia']);
		assert.equal(hasOrphanLine(fit.lines), false);
		assert.ok(fit.fontSizePx >= SQUARE_HEADLINE_MIN_FONT_PX);
	});
});

describe('optionsForFormat / canvasForFormat', () => {
	it('square is 1200x1200 and wide is 1200x675', () => {
		const s = optionsForFormat('square');
		assert.equal(s.width, 1200);
		assert.equal(s.height, 1200);
		const w = optionsForFormat('wide');
		assert.equal(w.width, OG_WIDTH);
		assert.equal(w.height, OG_HEIGHT);
	});
});


const WEEKLY_TITLE = 'Chris Brain jailed 16 years, Vivarium Novum leaders held: Europe cult news';
const WEEKLY_FOOTER = ['freedom times', 'freedomtimes.news', '20 Dec 2026']; // pragma: allowlist secret

describe('phrase-aware wrap', () => {
	it('recognises clause and sentence ends, but not initials or abbreviations', () => {
		for (const t of ['years,', 'held:', 'jailed;', 'No!', 'Why?', 'convicted.', 'said."']) {
			assert.equal(isPreferredBreakToken(t), true, t);
		}
		for (const t of ['A.', 'B.', 'Dr.', 'Mr.', 'U.S.', 'Brain', '16']) {
			assert.equal(isPreferredBreakToken(t), false, t);
		}
	});
	it('keeps "16 years" together when the pair fits', () => {
		const lines = wrapHeadlinePhrases(WEEKLY_TITLE, 400, 40, mono);
		assert.ok(lines);
		assert.ok(lines!.some((l) => l.includes('16 years')));
		assert.ok(!lines!.some((l) => /\b16$/.test(l)));
		assert.equal(lines!.join(' ').replace(/\s+/g, ' '), WEEKLY_TITLE);
	});
	it('does not force a break after every punctuation mark or leave one-word orphan lines', () => {
		// mono: 0.6em per character. 600px at 40px fits 25 characters.
		const punct = '"Cult" leader (53) jailed; victims: 12 - appeal? No!';
		const lines = wrapHeadlinePhrases(punct, 600, 40, mono)!;
		assert.ok(lines);
		assert.equal(lines.join(' '), punct);
		assert.ok(!lines.includes('victims:'), JSON.stringify(lines));
		assert.ok(!lines.includes('No!'), JSON.stringify(lines));
		assert.ok(lines.length <= 3, JSON.stringify(lines));
	});
	it('keeps initials and a leading "Why?" on the same line as the words that follow', () => {
		const initials = wrapHeadlinePhrases('A. B. Smith convicted of fraud', 600, 40, mono)!;
		assert.ok(!initials.includes('A.') && !initials.includes('B.'), JSON.stringify(initials));
		assert.equal(initials.join(' '), 'A. B. Smith convicted of fraud');
		const why = wrapHeadlinePhrases('Why? Cult leader asks court to drop case', 600, 40, mono)!;
		assert.notEqual(why[0], 'Why?', JSON.stringify(why));
	});
	it('prefers a break after a comma or colon when the lines stay balanced', () => {
		const lines = wrapHeadlinePhrases('Sect founder convicted: victims welcome verdict, prosecutors say', 700, 40, mono)!;
		assert.equal(lines[0], 'Sect founder convicted:', JSON.stringify(lines));
		assert.ok(lines.some((l) => l.endsWith(',')), JSON.stringify(lines));
	});
	it('returns null for a single word wider than the line', () => {
		assert.equal(wrapHeadlinePhrases('Donaudampfschifffahrtsgesellschaftskapitaen', 300, 40, mono), null);
	});
});

describe('safe layout modes', () => {
	const footerMeasure: TextMeasure = (t, s) => t.length * s * 0.45;

	function layout(mode: 'safe-compact' | 'safe-large', headline = WEEKLY_TITLE) {
		return layoutSafeCard({
			mode,
			headline,
			footerSegments: WEEKLY_FOOTER,
			measureHeadline: mono,
			measureFooter: footerMeasure,
		});
	}

	function assertInsideSafe(mode: 'safe-compact' | 'safe-large', headline = WEEKLY_TITLE) {
		const l = layout(mode, headline);
		assert.equal(l.headline.lines.join(' ').replace(/\s+/g, ' '), headline);
		assert.ok(!l.headline.lines.some((line) => /\.\.\.|…/.test(line)));
		assert.equal(l.footer.lines.length, 1);
		assert.equal(l.footer.lines[0], safeFooterText(WEEKLY_FOOTER));
		assert.ok(l.stackTopPx >= l.area.textRegion.top);
		assert.equal(l.stackTopPx + l.stackHeightPx, l.area.anchorBottom);
		assert.ok(l.area.anchorBottom <= l.area.safe.top + l.area.safe.height);
		assert.ok(l.area.anchorBottom <= l.area.textRegion.top + l.area.textRegion.height - 45 + 0.001);
		const boxes = plannedSafeTextBoxes(l, mono, footerMeasure);
		assertBoxesInside(boxes, l.area.safe, 0);
		assertBoxesInside(boxes, l.area.textRegion, 1);
		const footerBox = boxes.find((b) => b.label === 'footer')!;
		assert.ok(footerBox.rect.width <= l.area.textRegion.width + 0.001);
		return l;
	}

	it('safe-compact keeps the weekly title and one-line footer inside the 675 square', () => {
		const l = assertInsideSafe('safe-compact');
		assert.ok(l.headline.fontSizePx <= SAFE_COMPACT_SPEC.maxFontPx);
		assert.ok(l.headline.fontSizePx >= SAFE_COMPACT_SPEC.minFontPx);
		assert.ok(l.headline.lines.length <= SAFE_COMPACT_SPEC.maxLines);
		assert.ok(l.headline.lines.length >= 2);
	});

	it('safe-large uses larger type than compact and still stays inside the safe square', () => {
		const compact = assertInsideSafe('safe-compact');
		const large = assertInsideSafe('safe-large');
		assert.ok(large.headline.fontSizePx >= compact.headline.fontSizePx);
		assert.ok(large.headline.fontSizePx <= SAFE_LARGE_SPEC.maxFontPx);
		assert.ok(large.headline.fontSizePx >= SAFE_LARGE_SPEC.minFontPx);
		assert.ok(large.headline.lines.length <= SAFE_LARGE_SPEC.maxLines);
	});

	it('safe modes never ellipsize a long weekly title that classic wrapTitle would cut', () => {
		const classic = wrapTitle(WEEKLY_TITLE);
		assert.ok(classic.join(' ').includes(WEEKLY_TITLE) || classic.some((l) => l.endsWith('...')));
		for (const mode of ['safe-compact', 'safe-large'] as const) {
			const l = layout(mode);
			assert.equal(l.headline.lines.join(' '), WEEKLY_TITLE);
			assert.ok(!l.headline.lines.some((line) => line.includes('...') || line.includes('…')));
		}
	});

	it('one-line footer fit shrinks rather than wrapping in safe mode', () => {
		const f = fitFooter(WEEKLY_FOOTER, ' • ', (t, s) => t.length * s * 0.62, 593, { oneLineOnly: true }); // pragma: allowlist secret
		assert.equal(f.lines.length, 1);
		assert.ok(f.fontSizePx < 28);
	});
});

describe('renderSocialCard safe modes (offline)', () => {
	const require = createRequire(import.meta.url);
	const fontPath = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts', 'LiberationSans-Bold.ttf');
	const fontBytes = readFileSync(fontPath);
	const font = fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) as ArrayBuffer;
	const fonts = { playfair: font, noto900: font };

	const DARK_BG = { r: 20, g: 30, b: 40 };

	async function darkBackground() {
		return sharp({ create: { width: 1600, height: 900, channels: 3, background: DARK_BG } }).png().toBuffer();
	}

	/**
	 * Counts pixels that differ from the dark background and lie outside the region. On a dark photo the
	 * translucent white panels are clearly lighter than the background, so this checks panel edges as
	 * well as glyphs (on the default white canvas the panels are invisible).
	 */
	async function changedPixelsOutside(png: Buffer, region: { left: number; top: number; width: number; height: number }) {
		const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); // pragma: allowlist secret
		let outside = 0;
		for (let y = 0; y < info.height; y++) {
			for (let x = 0; x < info.width; x++) {
				const i = (y * info.width + x) * 4;
				const changed = Math.abs(data[i]! - DARK_BG.r) > 6 || Math.abs(data[i + 1]! - DARK_BG.g) > 6 || Math.abs(data[i + 2]! - DARK_BG.b) > 6;
				if (!changed) continue;
				const inside = x >= region.left && x < region.left + region.width
					&& y >= region.top && y < region.top + region.height;
				if (!inside) outside++;
			}
		}
		return outside;
	}

	for (const mode of ['safe-compact', 'safe-large'] as const) {
		it(`${mode} renders the weekly title with no ellipsis and no dark text outside the centre square`, async () => {
			const out = await renderSocialCard({
				headline: WEEKLY_TITLE,
				footerSegments: WEEKLY_FOOTER,
				fonts,
				mode,
			});
			assert.equal(out.mode, mode);
			assert.equal(out.width, OG_WIDTH);
			assert.equal(out.height, OG_HEIGHT);
			assert.equal(out.titleLines.join(' '), WEEKLY_TITLE);
			assert.ok(!out.titleLines.some((l) => l.includes('...') || l.includes('…')));
			assert.equal(out.footerText, safeFooterText(WEEKLY_FOOTER));
			assert.ok(out.safeLayout);
			assert.equal(out.safeLayout!.footer.lines.length, 1);
			assert.ok(out.headlineFontPx <= (mode === 'safe-compact' ? SAFE_COMPACT_SPEC.maxFontPx : SAFE_LARGE_SPEC.maxFontPx));
			const dark = await renderSocialCard({
				headline: WEEKLY_TITLE,
				footerSegments: WEEKLY_FOOTER,
				fonts,
				mode,
				background: await darkBackground(),
			});
			const area = computeSafeArea();
			const outsideSafe = await changedPixelsOutside(dark.png, area.safe);
			assert.equal(outsideSafe, 0, `${mode} painted ${outsideSafe} panel/text pixels outside the centre square`);
			const outsideRegion = await changedPixelsOutside(dark.png, area.textRegion);
			assert.equal(outsideRegion, 0, `${mode} painted ${outsideRegion} panel/text pixels outside the inset text region`);
			const crop = await cropWideCardCentreSquare(out.png);
			const meta = await sharp(crop).metadata();
			assert.equal(meta.width, 675);
			assert.equal(meta.height, 675);
		});
	}

	it('classic remains the default and still uses wrapTitle', async () => {
		const out = await renderSocialCard({
			headline: 'Vivarium Novum founder Luigi Miraglia arrested',
			footerSegments: WEEKLY_FOOTER,
			fonts,
		});
		assert.equal(out.mode, 'classic');
		assert.deepEqual(out.titleLines, wrapTitle('Vivarium Novum founder Luigi Miraglia arrested'));
		assert.equal(out.headlineFontPx, 72);
	});

	it('square cards ignore --mode and keep the independent square wrap', async () => {
		const square = await renderSocialCard({
			headline: 'Vivarium Novum founder Luigi Miraglia arrested',
			footerSegments: WEEKLY_FOOTER,
			fonts,
			format: 'square',
			mode: 'safe-compact',
		});
		assert.equal(square.format, 'square');
		assert.ok(square.headlineFontPx >= SQUARE_HEADLINE_MIN_FONT_PX);
	});
});


const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Empty home dir so no ~/.config/emdash/auth.json can be found, matching a clean CI runner.
const CLEAN_HOME = mkdtempSync(path.join(tmpdir(), 'og-card-cli-home-'));

/** process.env without any EMDASH_* variable, with HOME/USERPROFILE/XDG_CONFIG_HOME on an empty temp dir. */
function cleanCiEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (!k.startsWith('EMDASH_')) env[k] = v;
	}
	env.HOME = CLEAN_HOME;
	env.USERPROFILE = CLEAN_HOME;
	env.XDG_CONFIG_HOME = path.join(CLEAN_HOME, '.config');
	env.SOCIAL_CARD_MODE = '';
	return env;
}

function runScript(script: string, args: string[], env: Record<string, string> = {}) {
	const res = spawnSync(process.execPath, [path.join(WEB_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join('scripts', script), ...args], {
		cwd: WEB_ROOT,
		encoding: 'utf8',
		env: { ...cleanCiEnv(), ...env },
		timeout: 120000,
	});
	return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

describe('generate-social-images CLI behaviour', () => {
	it('--list-modes prints the mode catalogue and exits 0', () => {
		const r = runScript('generate-social-images.ts', ['--list-modes']);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /classic/);
		assert.match(r.stdout, /safe-compact/);
		assert.match(r.stdout, /safe-large/);
	});

	it('--help prints the full usage list and the mode catalogue', () => {
		const r = runScript('generate-social-images.ts', ['--help']);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /Usage: tsx scripts\/generate-social-images\.ts <slug>/);
		assert.match(r.stdout, /--all --published-only/);
		assert.match(r.stdout, /--render-only/);
		assert.match(r.stdout, /--repair-seo-image-shape --all/);
		assert.match(r.stdout, /Layout modes/);
		assert.match(r.stdout, /safe-large/);
	});

	it('--mode with no value fails with a clear error before contacting the API', () => {
		const r = runScript('generate-social-images.ts', ['some-slug', '--render-only', '--mode']);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /--mode requires a value/);
	});

	it('an unknown --mode fails with a clear error', () => {
		const r = runScript('generate-social-images.ts', ['some-slug', '--render-only', '--mode', 'poster']);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /Unknown card layout mode "poster"/);
	});

	it('--mode <name> is not mistaken for the slug (the run stops at the usage error, not a fetch)', () => {
		const r = runScript('generate-social-images.ts', ['--mode', 'safe-large', '--render-only']);
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /Usage: tsx scripts\/generate-social-images\.ts <slug>/);
	});

	it('--preview-crop without --render-only is rejected instead of silently ignored', () => {
		const r = runScript('generate-social-images.ts', ['some-slug', '--preview-crop']);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /--preview-crop only works with --render-only/);
	});

	it('other argument errors are reported before the missing-token error', () => {
		const cases: [string[], RegExp][] = [
			[[], /Usage: tsx scripts\/generate-social-images\.ts <slug>/],
			[['--all', 'some-slug'], /Use either --all or one slug, not both/],
			[['some-slug', '--published-only'], /--published-only only applies with --all/],
			[['--repair-seo-image-shape'], /Usage: tsx scripts\/generate-social-images\.ts --repair-seo-image-shape <slug>/],
			[['--repair-seo-image-shape', '--all', 'some-slug'], /Use either --repair-seo-image-shape --all or one slug, not both/],
			[['--repair-seo-image-shape', '--drop-social-image-field', 'some-slug'], /Cannot combine --repair-seo-image-shape with --drop-social-image-field/],
			[['--repair-seo-image-shape', '--published-only', 'some-slug'], /--published-only only applies with --all/],
		];
		for (const [args, expected] of cases) {
			const r = runScript('generate-social-images.ts', args);
			assert.equal(r.status, 1, args.join(' '));
			assert.match(r.stderr, expected, args.join(' '));
			assert.doesNotMatch(r.stderr, /No bearer token/, args.join(' '));
		}
	});

	it('a valid invocation with no token still stops at the missing-token error', () => {
		const r = runScript('generate-social-images.ts', ['some-slug', '--render-only']);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /No bearer token/);
	});
});

describe('render-social-card-preview CLI behaviour', () => {
	const outDir = path.join(WEB_ROOT, '.release', 'test-preview-crop');

	it('--preview-crop reports the real crop size for a custom --safe-size', async () => {
		const r = runScript('render-social-card-preview.ts', [
			'--title', 'Cult leader guilty: victims speak', '--date', '2026-12-20', '--mode', 'safe-large',
			'--preview-crop', '--safe-size', '500', '--out-dir', outDir, '--name', 'safe500',
		]);
		assert.equal(r.status, 0, r.stderr);
		const summary = JSON.parse(r.stdout);
		assert.equal(summary.crop.size, '500x500');
		const meta = await sharp(path.join(outDir, 'safe500-social-crop.png')).metadata();
		assert.equal(meta.width, 500);
		assert.equal(meta.height, 500);
	});

	it('safe modes render a title that itself ends in an ellipsis', () => {
		for (const mode of ['safe-compact', 'safe-large']) {
			const r = runScript('render-social-card-preview.ts', [
				'--title', 'Former members say the group promised healing...', '--mode', mode, '--out-dir', outDir, '--name', `ellipsis-${mode}`,
			]);
			assert.equal(r.status, 0, r.stderr);
			const summary = JSON.parse(r.stdout);
			assert.equal(summary.wide.titleLines.join(' '), 'Former members say the group promised healing...');
		}
	});

	it('a square card that cannot fit still exits 1 (as on main) unless --allow-square-skip is passed', () => {
		const longTitle = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
		const base = ['--title', longTitle, '--mode', 'classic', '--preview-crop', '--out-dir', outDir, '--name', 'square-skip'];
		const strict = runScript('render-social-card-preview.ts', base);
		assert.equal(strict.status, 1, strict.stderr);
		assert.match(strict.stderr, /Square card skipped/);
		const summary = JSON.parse(strict.stdout);
		assert.equal(summary.square.skipped, true); // pragma: allowlist secret
		assert.ok(summary.crop, 'wide card and crop are still written');
		const allowed = runScript('render-social-card-preview.ts', [...base, '--allow-square-skip']);
		assert.equal(allowed.status, 0, allowed.stderr);
	});
});

describe('safe modes: edge cases', () => {
	const footerMeasure: TextMeasure = (t, s) => t.length * s * 0.45;
	function layout(mode: 'safe-compact' | 'safe-large', headline: string, area?: { safeSize?: number; marginRatio?: number }) {
		return layoutSafeCard({ mode, headline, footerSegments: WEEKLY_FOOTER, measureHeadline: mono, measureFooter: footerMeasure, area });
	}

	it('keeps an ellipsis that belongs to the title text', () => {
		for (const mode of ['safe-compact', 'safe-large'] as const) {
			for (const title of ['Former members say the group promised healing...', 'Former members say the group promised healing\u2026']) {
				const l = layout(mode, title);
				assert.equal(l.headline.lines.join(' '), title);
			}
		}
	});

	it('throws instead of clipping a single word wider than the safe line', () => {
		for (const mode of ['safe-compact', 'safe-large'] as const) {
			assert.throws(() => layout(mode, 'Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft'), OgCardLayoutError);
		}
	});

	it('honours a custom safe size and margin and keeps panels inside that square', () => {
		for (const mode of ['safe-compact', 'safe-large'] as const) {
			const l = layout(mode, WEEKLY_TITLE, { safeSize: 600, marginRatio: 0.12 });
			assert.equal(l.area.safe.width, 600);
			assert.equal(l.headline.lines.join(' '), WEEKLY_TITLE);
			const boxes = plannedSafeTextBoxes(l, mono, footerMeasure);
			assertBoxesInside(boxes, l.area.safe, 0);
			assertBoxesInside(boxes, l.area.textRegion, 1);
		}
	});

	it('does not split initials or strand short punctuation fragments', () => {
		for (const mode of ['safe-compact', 'safe-large'] as const) {
			const initials = layout(mode, 'A. B. Smith convicted of fraud').headline.lines;
			assert.ok(!initials.some((l) => /^[AB]\.$/.test(l)), JSON.stringify(initials));
			const punct = layout(mode, '"Cult" leader (53) jailed; victims: 12 - appeal? No!').headline.lines;
			assert.ok(!punct.some((l) => ['victims:', 'No!'].includes(l)), JSON.stringify(punct));
		}
	});
});
