/**
 * How a social card that can be uploaded becomes a file: palette PNG (no JPEG) under the size target.
 * Shared by `generate-social-images.ts` and `render-social-card-preview.ts` (#258). Their
 * `--preview-crop` PNG is a local look only and is written as rendered.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

import { assertSocialImageBytes } from '../../src/lib/social-image-size.mjs';

/** Generator target, well under the 1,000,000 byte gate. */
export const SOCIAL_CARD_TARGET_BYTES = 600 * 1024;

export async function optimizePngUnderLimit(
	input: Buffer,
	maxBytes = SOCIAL_CARD_TARGET_BYTES,
): Promise<Buffer> {
	if (input.byteLength <= maxBytes) return input;

	const attempts = [
		{ quality: 92, colors: 256, dither: 1.0 },
		{ quality: 88, colors: 192, dither: 0.95 },
		{ quality: 82, colors: 128, dither: 0.9 },
		{ quality: 76, colors: 96, dither: 0.85 },
		{ quality: 70, colors: 64, dither: 0.8 },
		{ quality: 62, colors: 48, dither: 0.75 },
	] as const;

	let best = input;
	for (const attempt of attempts) {
		const candidate = await sharp(input)
			.png({
				compressionLevel: 9,
				palette: true,
				quality: attempt.quality,
				colors: attempt.colors,
				dither: attempt.dither,
				effort: 10,
				progressive: false,
			})
			.toBuffer();
		if (candidate.byteLength < best.byteLength) {
			best = candidate;
		}
		if (candidate.byteLength <= maxBytes) {
			return candidate;
		}
	}

	return best;
}

/** Optimises and writes the card. Writes nothing when it is still too big, so it cannot be uploaded by hand. */
export async function writeSocialCardPng(
	raw: Buffer,
	outPath: string,
	maxBytes = SOCIAL_CARD_TARGET_BYTES,
): Promise<number> {
	const png = await optimizePngUnderLimit(raw, maxBytes);
	const label = `Social image ${path.basename(outPath)}`;
	await fs.rm(outPath, { force: true });
	if (png.byteLength > maxBytes) {
		throw new Error(`${label} is ${png.byteLength} bytes after optimization; must be <= ${maxBytes}.`);
	}
	assertSocialImageBytes(png.byteLength, label);
	await fs.mkdir(path.dirname(outPath), { recursive: true });
	await fs.writeFile(outPath, png);
	return png.byteLength;
}
