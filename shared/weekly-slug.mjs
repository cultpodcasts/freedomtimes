/**
 * One shared rule for "is this post a Freedom Times weekly?" (site, scripts, promote gate).
 *
 * Weeklies carry two slug shapes:
 * - Edition id (legacy public slug, and the first staging push):
 *     weekly-summary-{d}-{month}-{yyyy}   e.g. weekly-summary-1-november-2026
 *   Any slug starting with "weekly-summary-" counts (the prefix rule the site has always used).
 * - Public slug (from 8 Nov 2026): <groups>-cult-news-{d}-{month}-{yyyy}
 *     e.g. vivarium-novum-novara-bestie-cult-news-6-december-2026
 *
 * Plain ESM with JSDoc so Astro/TS (allowJs) and node scripts (.mjs) import the same file.
 * Tests: shared/weekly-slug.test.mjs (node --test) and web/scripts/test-weekly-slug.mts.
 */

/** Edition-id prefix ("weekly-summary-"). */
export const WEEKLY_EDITION_SLUG_PREFIX = "weekly-summary-";

/** Month names allowed in a public weekly slug (English, lower case). */
export const WEEKLY_SLUG_MONTHS = Object.freeze([
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
]);

/** Public weekly slug: <groups>-cult-news-{d}-{month}-{yyyy}. */
export const WEEKLY_PUBLIC_SLUG_PATTERN = new RegExp(
	"^[a-z0-9-]+-cult-news-\\d{1,2}-(" + WEEKLY_SLUG_MONTHS.join("|") + ")-\\d{4}$",
);

/**
 * True for an edition-id slug (weekly-summary-…).
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isWeeklyEditionIdSlug(slug) {
	return typeof slug === "string" && slug.startsWith(WEEKLY_EDITION_SLUG_PREFIX);
}

/**
 * True for a public weekly slug (<groups>-cult-news-{d}-{month}-{yyyy}).
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isWeeklyPublicSlug(slug) {
	return typeof slug === "string" && WEEKLY_PUBLIC_SLUG_PATTERN.test(slug);
}

/**
 * True for any weekly slug (edition id or public slug).
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isWeeklySlug(slug) {
	return isWeeklyEditionIdSlug(slug) || isWeeklyPublicSlug(slug);
}
