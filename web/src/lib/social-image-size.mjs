/**
 * The size gate for social images (#258). Bluesky drops the link-card image at 1 MB, so both share
 * images of a post must be under 1,000,000 bytes before anything sets or publishes them.
 *
 * Used by the publish scripts (plain Node) and by the `ft-social-image-gate` plugin (the Worker), so
 * it has no imports. It picks the same file the site serves: the rules below mirror
 * `resolveSocialImageWith` / `readSquareSocialImageSrc` in `./content/socialImage.ts` (and
 * `./content/mediaValue.ts`, `./content/mediaFileUrl.ts`). `scripts/test-social-image-size.mts`
 * fails if the two disagree.
 *
 * Fails closed: an image the site would serve but that cannot be read stops the caller too.
 */

/** Same value as BLUESKY_CARD_IMAGE_MAX_BYTES; a social image must be strictly under it. */
export const SOCIAL_IMAGE_MAX_BYTES = 1_000_000;

export const MEDIA_FILE_PATH = "/_emdash/api/media/file/";
const MEDIA_ID = /^[0-9A-HJKMNP-TV-Z]{20,36}$/i;

export function assertSocialImageBytes(bytes, label) {
	if (!Number.isFinite(bytes) || bytes <= 0) {
		throw new Error(`${label}: could not read the image size`);
	}
	if (bytes >= SOCIAL_IMAGE_MAX_BYTES) {
		throw new Error(`${label}: ${bytes} bytes; social images must be under ${SOCIAL_IMAGE_MAX_BYTES} bytes`);
	}
}

const nonBlank = (value) => (typeof value === "string" && value.trim() ? value : null);

function parseJsonString(value) {
	const text = value.trim();
	if (!(text.startsWith("{") || text.startsWith("["))) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/** `normalizeToPublicMediaFilePath`: the site serves only its own media-file paths. */
function mediaFilePath(value) {
	const text = value.trim();
	if (!text) return null;
	if (text.startsWith(MEDIA_FILE_PATH)) return text;
	if (text.startsWith("/")) return null;
	if (text.includes("://")) {
		try {
			const { pathname } = new URL(text);
			return pathname.startsWith(MEDIA_FILE_PATH) ? pathname : null;
		} catch {
			return null;
		}
	}
	return /\.[a-z0-9]{2,5}$/i.test(text) && !text.includes("/") ? `${MEDIA_FILE_PATH}${text}` : null;
}

const storageKeyOf = (record) =>
	nonBlank(record.meta?.storageKey) ??
	nonBlank(record.meta?.storage_key) ??
	nonBlank(record.storageKey) ??
	nonBlank(record.storage_key);

/** `readMediaValueSrc`: the media-file path a field value serves, or null when the site ignores it. */
function mediaSrc(value) {
	if (typeof value === "string") {
		const parsed = parseJsonString(value);
		return parsed && typeof parsed === "object" ? mediaSrc(parsed) : mediaFilePath(value);
	}
	if (!value || typeof value !== "object") return null;
	const key = storageKeyOf(value);
	if (key) return `${MEDIA_FILE_PATH}${key}`;
	const src = nonBlank(value.src) ?? nonBlank(value.url);
	return src ? mediaFilePath(src) : null;
}

/** `extractImageFieldMediaIdForLookup`: a value that is only a media library id. */
function mediaId(value) {
	if (typeof value === "string") {
		const text = value.trim();
		const parsed = parseJsonString(text);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return mediaId(parsed);
		if (mediaFilePath(text)) return null;
		return MEDIA_ID.test(text) ? text : null;
	}
	if (!value || typeof value !== "object" || storageKeyOf(value)) return null;
	const id = nonBlank(value.id);
	if (id && MEDIA_ID.test(id)) return id;
	const src = nonBlank(value.src) ?? nonBlank(value.url);
	return src && !mediaFilePath(src) && MEDIA_ID.test(src) ? src : null;
}

/**
 * The share images a post would expose, as `{ label, value }`, where `value` is a media-file path or
 * a media id still to be looked up.
 */
export function socialImageRefs({ data, seo } = {}) {
	const d = data ?? {};
	const pick = (entries, read) => {
		for (const [label, raw] of entries) {
			const value = read(raw);
			if (value) return { label, value };
		}
		return null;
	};
	const social = [
		["data.social_image", d.social_image],
		["data.socialImage", d.socialImage],
	];
	const wide =
		pick([["seo.image", seo?.image]], (raw) => mediaSrc(raw) ?? mediaId(raw)) ??
		pick(social, mediaSrc) ??
		pick(social, mediaId) ??
		pick(
			[
				["data.featured_image", d.featured_image],
				["data.cover_image", d.cover_image],
			],
			mediaSrc,
		);
	const square = pick(
		[
			["data.seo_image_square", d.seo_image_square],
			["data.seo_image_square", d.seoImageSquare],
		],
		mediaSrc,
	);
	return [wide, square].filter(Boolean);
}

/**
 * Throws, naming every failing image, unless each share image is readable and under the limit.
 *
 * @param {{ data?: Record<string, any>, seo?: Record<string, any> | null }} post
 * @param {(value: string) => Promise<number>} readBytes size in bytes of a media-file path or media id
 * @returns {Promise<Array<{ label: string, bytes: number }>>}
 */
export async function checkSocialImages(post, readBytes) {
	const checked = [];
	const problems = [];
	for (const { label, value } of socialImageRefs(post)) {
		try {
			const bytes = await readBytes(value);
			assertSocialImageBytes(bytes, label);
			checked.push({ label, bytes });
		} catch (e) {
			const message = e?.message ?? String(e);
			problems.push(message.startsWith(`${label}:`) ? message : `${label}: cannot be read (${message})`);
		}
	}
	if (problems.length) {
		throw new Error(`STOPPED: social image size check failed.\n  ${problems.join("\n  ")}`);
	}
	return checked;
}

/** A `readBytes` for one EmDash site: downloads the file and counts it (never trusts stored metadata). */
export function emdashImageReader(baseUrl, token, fetchImpl = fetch) {
	const base = baseUrl.replace(/\/$/, "");
	const init = token ? { headers: { Authorization: `Bearer ${token}` } } : {};

	async function pathFor(value) {
		if (value.startsWith(MEDIA_FILE_PATH)) return value;
		if (!MEDIA_ID.test(value)) throw new Error("unrecognised image value");
		const response = await fetchImpl(`${base}/_emdash/api/media/${value}`, init);
		if (!response.ok) throw new Error(`${response.status} GET media ${value}`);
		const body = await response.json();
		const key = (body?.data?.item ?? body?.item)?.storageKey;
		if (!key) throw new Error(`media ${value} has no storageKey`);
		return `${MEDIA_FILE_PATH}${key}`;
	}

	return async (value) => {
		const url = `${base}${await pathFor(value)}`;
		const response = await fetchImpl(url, init);
		if (!response.ok) throw new Error(`${response.status} GET ${url}`);
		const type = response.headers.get("content-type") ?? "";
		// A login page or error page answered with 200 is small, and is not an image.
		if (!type.startsWith("image/")) throw new Error(`${url} answered ${type || "no content type"}, not an image`);
		return (await response.arrayBuffer()).byteLength;
	};
}
