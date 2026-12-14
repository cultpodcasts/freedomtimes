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
 * The public slug shape alone is not enough on the site: a midweek post in house style
 * (e.g. opus-dei-cult-news-10-december-2026) would match it. So the site uses
 * isWeeklyEntry(), which also requires coverage_start AND coverage_end for a public-slug
 * match (every weekly carries both; midweeks don't). isWeeklySlug() is the slug-only rule
 * (promote guard, backup inventory sample).
 *
 * MIRROR: freedomtimes-agents/src/weeklyTitleSlug.ts keeps its own copy of the public-slug
 * regex for the pipeline. This file is canonical; change both together.
 *
 * Plain ESM with JSDoc so Astro/TS (allowJs) and node scripts (.mjs) import the same file.
 * Tests: shared/weekly-slug.test.mjs (node --test, CI Guards) and web/scripts/test-weekly-list.mts.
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

/**
 * Public weekly slug: <groups>-cult-news-{d}-{month}-{yyyy}. Groups are hyphen-separated
 * [a-z0-9] words (no leading, trailing or doubled hyphen). Captures: 1 day, 2 month, 3 year.
 */
export const WEEKLY_PUBLIC_SLUG_PATTERN = new RegExp(
	"^[a-z0-9]+(?:-[a-z0-9]+)*-cult-news-(\\d{1,2})-(" + WEEKLY_SLUG_MONTHS.join("|") + ")-(\\d{4})$",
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

/**
 * Site rule: edition-id slug, or public slug WITH coverage_start and coverage_end set.
 * @param {unknown} slug
 * @param {{ coverageStart?: unknown, coverageEnd?: unknown }} [coverage]
 * @returns {boolean}
 */
export function isWeeklyEntry(slug, coverage = {}) {
	if (isWeeklyEditionIdSlug(slug)) return true;
	if (!isWeeklyPublicSlug(slug)) return false;
	const filled = (/** @type {unknown} */ v) => typeof v === "string" && v.trim().length > 0;
	return filled(coverage.coverageStart) && filled(coverage.coverageEnd);
}

/**
 * The edition id for the same week as a public weekly slug (same date tail), else null.
 * vivarium-novum-cult-news-6-december-2026 -> weekly-summary-6-december-2026
 * @param {unknown} slug
 * @returns {string | null}
 */
export function weeklyEditionIdForPublicSlug(slug) {
	if (typeof slug !== "string") return null;
	const m = WEEKLY_PUBLIC_SLUG_PATTERN.exec(slug);
	return m ? WEEKLY_EDITION_SLUG_PREFIX + m[1] + "-" + m[2] + "-" + m[3] : null;
}
