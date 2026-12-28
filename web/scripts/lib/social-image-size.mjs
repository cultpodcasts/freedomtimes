/**
 * The size gate for social images (#258). Bluesky drops the link-card image at 1 MB, so both share
 * images of a post must be under 1,000,000 bytes before anything sets or publishes them.
 *
 * - wide: `seo.image`, else what og:image falls back to (`social_image`, `featured_image`, `cover_image`);
 * - square: `data.seo_image_square`, when the post has one.
 *
 * Fails closed: an image that is referenced but cannot be read stops the caller too.
 */

/** Same value as BLUESKY_CARD_IMAGE_MAX_BYTES; a social image must be strictly under it. */
export const SOCIAL_IMAGE_MAX_BYTES = 1_000_000;

const MEDIA_FILE_PATH = "/_emdash/api/media/file/";
const MEDIA_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function assertSocialImageBytes(bytes, label) {
	if (!Number.isFinite(bytes) || bytes <= 0) {
		throw new Error(`${label}: could not read the image size`);
	}
	if (bytes >= SOCIAL_IMAGE_MAX_BYTES) {
		throw new Error(`${label}: ${bytes} bytes; social images must be under ${SOCIAL_IMAGE_MAX_BYTES} bytes`);
	}
}

const present = (value) => value !== null && value !== undefined && value !== "";

/** The share images a post would expose, as `{ label, value }`. */
export function socialImageRefs({ data, seo } = {}) {
	const refs = [];
	const wide = [
		["seo.image", seo?.image],
		["data.social_image", data?.social_image],
		["data.featured_image", data?.featured_image],
		["data.cover_image", data?.cover_image],
	].find(([, value]) => present(value));
	if (wide) refs.push({ label: wide[0], value: wide[1] });
	if (present(data?.seo_image_square)) {
		refs.push({ label: "data.seo_image_square", value: data.seo_image_square });
	}
	return refs;
}

/**
 * Throws, naming every failing image, unless each share image is readable and under the limit.
 *
 * @param {{ data?: Record<string, any>, seo?: Record<string, any> | null }} post
 * @param {(value: unknown) => Promise<number>} readBytes size in bytes of the image a field value names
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
	const headersFor = (url) =>
		token && url.startsWith(`${base}/`) ? { Authorization: `Bearer ${token}` } : {};

	async function urlFor(value) {
		if (value && typeof value === "object") {
			const key = value.meta?.storageKey ?? value.meta?.storage_key ?? value.storageKey ?? value.storage_key;
			if (key) return `${base}${MEDIA_FILE_PATH}${encodeURIComponent(key)}`;
			return urlFor(value.src ?? value.url ?? value.id);
		}
		if (typeof value !== "string" || !value.trim()) throw new Error("unrecognised image value");
		const text = value.trim();
		if (text.startsWith("{")) return urlFor(JSON.parse(text));
		if (/^https?:\/\//i.test(text)) return text;
		if (text.startsWith("/")) return `${base}${text}`;
		if (MEDIA_ID.test(text)) {
			const url = `${base}/_emdash/api/media/${text}`;
			const response = await fetchImpl(url, { headers: headersFor(url) });
			if (!response.ok) throw new Error(`${response.status} GET media ${text}`);
			const body = await response.json();
			const item = body?.data?.item ?? body?.item;
			const key = item?.storageKey ?? item?.storage_key;
			if (!key) throw new Error(`media ${text} has no storageKey`);
			return `${base}${MEDIA_FILE_PATH}${encodeURIComponent(key)}`;
		}
		return `${base}${MEDIA_FILE_PATH}${encodeURIComponent(text)}`;
	}

	return async (value) => {
		const url = await urlFor(value);
		const response = await fetchImpl(url, { headers: headersFor(url) });
		if (!response.ok) throw new Error(`${response.status} GET ${url}`);
		return (await response.arrayBuffer()).byteLength;
	};
}
