/**
 * Pure helpers for the staging -> production promote script and the staging merge script.
 * No I/O here (every side effect is injected) so the behaviour is unit-tested in
 * `scripts/test-promote-content-helpers.mts`.
 */
import { isWeeklyEditionIdSlug, weeklyEditionIdForPublicSlug } from "../../../shared/weekly-slug.mjs";

/** Posts data field holding the companion square SEO card (mirror of `SEO_IMAGE_SQUARE_FIELD` in `src/lib/seo/og-images.ts`). */
export const SEO_IMAGE_SQUARE_FIELD = "seo_image_square";

const MEDIA_FILE_PATH_RE = /\/_emdash\/api\/media\/file\/([^/?#]+)/;

/** Storage key from an admin file path (`/_emdash/api/media/file/<key>`), else null. */
export function storageKeyFromMediaPath(value) {
	if (typeof value !== "string") return null;
	const m = value.trim().match(MEDIA_FILE_PATH_RE);
	return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Field slugs of an MCP `schema_get_collection` result, or null when the shape is not recognised.
 * Accepts `{ fields }`, `{ item: { fields } }` or `{ collection: { fields } }`, where `fields` is an
 * array of `{ slug | name }` or an object keyed by slug.
 *
 * @param {unknown} result
 * @returns {Set<string> | null}
 */
export function schemaFieldSlugs(result) {
	if (!result || typeof result !== "object") return null;
	const holder = /** @type {Record<string, any>} */ (result);
	const fields = holder.fields ?? holder.item?.fields ?? holder.collection?.fields;
	if (Array.isArray(fields)) {
		const slugs = fields
			.map((f) => (typeof f === "string" ? f : (f?.slug ?? f?.name)))
			.filter((s) => typeof s === "string" && s.length > 0);
		return new Set(slugs);
	}
	if (fields && typeof fields === "object") return new Set(Object.keys(fields));
	return null;
}

/**
 * Preflight for the square card: production only accepts `data.seo_image_square` once the collection
 * field exists there (the migration is applied separately; see `web/CONTENT_PROMOTION_RUNBOOK.md`).
 *
 * Reads the production collection schema through `getCollectionSchema` (read-only MCP
 * `schema_get_collection`) and decides:
 * - `keep`   the field exists on production, or the post carries no square card (nothing to decide);
 * - `drop`   the post has a square card but production lacks the field. The caller must remove it from
 *            the payload (before any media upload) and print `warning`.
 * Throws when the schema cannot be read or understood: promote must fail before writing rather than
 * guess and lose the card half way through.
 *
 * @param {Record<string, unknown>} data staging `data` about to be written to production
 * @param {() => Promise<unknown>} getCollectionSchema production `schema_get_collection` for the collection
 * @returns {Promise<{ action: "keep" | "drop", warning?: string }>}
 */
export async function planSquareCardPromotion(data, getCollectionSchema) {
	const value = data?.[SEO_IMAGE_SQUARE_FIELD];
	if (value === undefined || value === null || value === "") return { action: "keep" };
	let schema;
	try {
		schema = await getCollectionSchema();
	} catch (e) {
		throw new Error(
			`Cannot verify that production has the ${SEO_IMAGE_SQUARE_FIELD} field (schema_get_collection failed: ${e?.message ?? e}). ` +
				"Nothing was written. Fix MCP access, or promote after removing the field from the staging post.",
		);
	}
	const slugs = schemaFieldSlugs(schema);
	if (!slugs) {
		throw new Error(
			`Cannot verify that production has the ${SEO_IMAGE_SQUARE_FIELD} field (unrecognised schema_get_collection result). Nothing was written.`,
		);
	}
	if (slugs.has(SEO_IMAGE_SQUARE_FIELD)) return { action: "keep" };
	return {
		action: "drop",
		warning:
			`production posts collection has no ${SEO_IMAGE_SQUARE_FIELD} field: the square share card is NOT promoted ` +
			"(only the wide seo.image is). Apply the posts seo_image_square schema migration to production, then re-promote this post.",
	};
}

/**
 * Rewrite `data.seo_image_square` from a staging file path to the production path.
 * `ensureFile(storageKey, filename)` uploads (or reuses) the file on production and resolves `{ prodPath }`.
 * Mutates and returns `data`. Non-string values and strings that are not admin file paths are left alone.
 *
 * @param {Record<string, unknown>} data
 * @param {(storageKey: string, filename: string) => Promise<{ prodPath: string }>} ensureFile
 */
export async function remapSeoImageSquare(data, ensureFile) {
	const sk = storageKeyFromMediaPath(data?.[SEO_IMAGE_SQUARE_FIELD]);
	if (!sk) return data;
	const { prodPath } = await ensureFile(sk, "promoted-og-square.png");
	data[SEO_IMAGE_SQUARE_FIELD] = prodPath;
	return data;
}

/**
 * `_rev` to hand `content_publish`: the one `content_update` returned, else a fresh `content_get`.
 * EmDash rejects a publish with a stale or missing `_rev`.
 *
 * @param {unknown} updated result of `content_update`
 * @param {() => Promise<{ _rev?: string } | null | undefined>} fetchFresh fresh `content_get`
 * @returns {Promise<string>}
 */
export async function resolvePublishRev(updated, fetchFresh) {
	const u = /** @type {any} */ (updated);
	let rev = u?._rev ?? u?.item?._rev;
	if (!rev) rev = (await fetchFresh())?._rev;
	if (!rev) throw new Error("Could not resolve _rev for content_publish");
	return String(rev);
}

/**
 * Promote slug guard (14 Dec 2026). A weekly has two slugs: the edition id
 * `weekly-summary-{d}-{month}-{yyyy}` (files, first staging push) and the public slug
 * `<groups>-cult-news-{d}-{month}-{yyyy}`. Staging is renamed to the public slug after the
 * proof and production is CREATED at the public slug. Refuses, for a CREATE only:
 * - a new production post at an edition-id slug (updates/re-promotes of production posts that
 *   already live at an edition-id slug, 8 Jun – 1 Nov 2026, stay allowed);
 * - a new public-slug weekly when production already has the same week at its edition id
 *   (that would be a second production weekly for the same week).
 *
 * @param {{ collection: string, slug: string, existsOnProduction: boolean, editionIdExistsOnProduction?: boolean }} input
 * @returns {string | null} refusal message, or null when the promote may go ahead
 */
export function weeklySlugCreateRefusal({ collection, slug, existsOnProduction, editionIdExistsOnProduction = false }) {
	if (collection !== "posts" || existsOnProduction) return null;
	if (isWeeklyEditionIdSlug(slug)) {
		return (
			`REFUSED: "${slug}" is a weekly edition id, not its public slug, and production has no post at it.\n` +
			`New production weeklies are created at the public slug <groups>-cult-news-{d}-{month}-{yyyy}.\n` +
			`Rename the staging post to its public slug first (freedomtimes-agents weekly staging rules), then promote that slug.\n` +
			`(Updating a production weekly that already lives at an edition-id slug is still allowed.)`
		);
	}
	const editionId = weeklyEditionIdForPublicSlug(slug);
	if (editionId && editionIdExistsOnProduction) {
		return (
			`REFUSED: production already has this edition at "${editionId}". Creating "${slug}" would publish a second weekly for the same week.\n` +
			`Rename the production post to the public slug instead (freedom-times-emdash-redirects skill), then promote updates to it.`
		);
	}
	return null;
}
