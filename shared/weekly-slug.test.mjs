import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	WEEKLY_EDITION_SLUG_PREFIX,
	isWeeklyEditionIdSlug,
	isWeeklyEntry,
	isWeeklyPublicSlug,
	isWeeklySlug,
	weeklyEditionIdForPublicSlug,
} from "./weekly-slug.mjs";

const PUBLIC = [
	"shakahola-fitzek-kla-tv-cult-news-8-november-2026",
	"age-of-consent-orban-al-fayed-cult-news-15-november-2026",
	"sam-carling-satvir-kaur-family-survival-trust-uk-cults-aropl-ivdivo-zizians-cult-news-22-november-2026",
	"shakahola-opus-dei-aropl-the-com-spain-sects-jw-cult-news-29-november-2026",
	"vivarium-novum-novara-bestie-cult-news-6-december-2026",
	"vivarium-novum-reiki-sspx-resistance-belief-coding-cult-news-13-december-2026",
];

describe("weekly slug detection", () => {
	it("treats every edition-id slug as a weekly (prefix rule unchanged)", () => {
		assert.equal(WEEKLY_EDITION_SLUG_PREFIX, "weekly-summary-");
		for (const s of ["weekly-summary-1-november-2026", "weekly-summary-13-december-2026", "weekly-summary-x"]) {
			assert.ok(isWeeklyEditionIdSlug(s), s);
			assert.ok(isWeeklySlug(s), s);
			assert.ok(!isWeeklyPublicSlug(s), s);
		}
	});

	it("treats the six live public weekly slugs as weeklies", () => {
		for (const s of PUBLIC) {
			assert.ok(isWeeklyPublicSlug(s), s);
			assert.ok(isWeeklySlug(s), s);
			assert.ok(!isWeeklyEditionIdSlug(s), s);
		}
	});

	it("rejects ordinary posts and near misses", () => {
		for (const s of [
			"",
			"weekly-summary",
			"weekly-summaryx",
			"cult-news-6-december-2026",
			"pbcc-ahmadi-cult-news",
			"vivarium-novum-cult-news-6-decembre-2026",
			"vivarium-novum-cult-news-6-december-26",
			"vivarium-novum-cult-news-123-december-2026",
			"Vivarium-Novum-cult-news-6-december-2026",
			"vivarium-novum-cult-news-6-december-2026-extra",
			"vivarium novum-cult-news-6-december-2026",
			"opus-dei-spain-investigation",
			"-vivarium-cult-news-6-december-2026",
			"vivarium--novum-cult-news-6-december-2026",
			"vivarium-novum--cult-news-6-december-2026",
		]) {
			assert.ok(!isWeeklySlug(s), JSON.stringify(s));
		}
		for (const v of [null, undefined, 42, {}]) assert.ok(!isWeeklySlug(v));
	});
});

describe("isWeeklyEntry (site rule)", () => {
	const cov = { coverageStart: "2026-11-30", coverageEnd: "2026-12-06" };
	it("public slug needs both coverage dates; edition ids never do", () => {
		assert.ok(isWeeklyEntry("vivarium-novum-novara-bestie-cult-news-6-december-2026", cov));
		assert.ok(!isWeeklyEntry("opus-dei-cult-news-10-december-2026", {}));
		assert.ok(!isWeeklyEntry("opus-dei-cult-news-10-december-2026", { coverageStart: "2026-12-01" }));
		assert.ok(!isWeeklyEntry("opus-dei-cult-news-10-december-2026", { coverageStart: " ", coverageEnd: "2026-12-07" }));
		assert.ok(isWeeklyEntry("weekly-summary-1-november-2026"));
		assert.ok(!isWeeklyEntry("opus-dei-spain-investigation", cov));
	});
});

describe("weeklyEditionIdForPublicSlug", () => {
	it("derives the edition id from the date tail", () => {
		assert.equal(weeklyEditionIdForPublicSlug("vivarium-novum-novara-bestie-cult-news-6-december-2026"), "weekly-summary-6-december-2026");
		assert.equal(
			weeklyEditionIdForPublicSlug("vivarium-novum-reiki-sspx-resistance-belief-coding-cult-news-13-december-2026"),
			"weekly-summary-13-december-2026",
		);
		assert.equal(weeklyEditionIdForPublicSlug("weekly-summary-6-december-2026"), null);
		assert.equal(weeklyEditionIdForPublicSlug("opus-dei-spain-investigation"), null);
		assert.equal(weeklyEditionIdForPublicSlug(null), null);
	});
});
