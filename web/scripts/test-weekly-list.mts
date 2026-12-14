import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findWeeklyNeighbours } from '../src/lib/seo/article-seo.ts';
import { collectAllPages, toWeeklyRecords, weeklySlugRange } from '../src/lib/seo/weekly-list-core.ts';

describe('weekly list', () => {
	it('edition-id slug range covers exactly the weekly-summary- prefix', () => {
		const { gte, lt } = weeklySlugRange();
		const inRange = (s: string) => s >= gte && s < lt;
		assert.ok(inRange('weekly-summary-8-june-2026'));
		assert.ok(!inRange('weekly-summary'));
		assert.ok(!inRange('weekly-summaryx'));
		assert.ok(!inRange('vivarium-novum-novara-bestie-cult-news-6-december-2026'));
	});

	it('excludes non-weeklies that have coverage dates, and midweeks in weekly slug style without them', () => {
		const recs = toWeeklyRecords([
			{ id: 'o', data: { slug: 'opus-dei-spain-investigation', title: 'Opus', coverage_start: '2026-12-01', coverage_end: '2026-12-07' } },
			{ id: 'm', data: { slug: 'opus-dei-cult-news-10-december-2026', title: 'Midweek' } },
			{ id: 'w', data: { slug: 'vivarium-novum-novara-bestie-cult-news-6-december-2026', title: '6 Dec', coverage_start: '2026-11-29', coverage_end: '2026-12-05' } },
		]);
		assert.deepEqual(recs.map((r) => r.title), ['6 Dec']);
	});

	it('drops the overlap between the edition-id and coverage queries', () => {
		const e = { id: '1n', data: { slug: 'weekly-summary-1-november-2026', title: '1 Nov', coverage_start: '2026-10-25', coverage_end: '2026-10-31' } };
		assert.equal(toWeeklyRecords([e, e]).length, 1);
	});

	it('filters non-weekly slugs and sorts oldest → newest by London coverage date', () => {
		const recs = toWeeklyRecords([
			{ id: 'b', data: { slug: 'weekly-summary-b', title: 'B', coverage_start: '2026-10-03T23:00:00Z' } },
			{ id: 'x', data: { slug: 'about-us', title: 'X' } },
			{ id: 'a', data: { slug: 'weekly-summary-a', title: 'A', coverage_start: '2026-09-27' } },
		]);
		assert.deepEqual(recs.map((r) => [r.slug, r.sortDate]), [['weekly-summary-a', '2026-09-27'], ['weekly-summary-b', '2026-10-04']]);
	});

	it('keeps public-slug weeklies and links them to edition-id weeklies (13 Dec 2026 slugs)', () => {
		const recs = toWeeklyRecords([
			{ id: '13d', data: { slug: 'vivarium-novum-reiki-sspx-resistance-belief-coding-cult-news-13-december-2026', title: '13 Dec', coverage_start: '2026-12-07', coverage_end: '2026-12-13' } },
			{ id: 'n', data: { slug: 'opus-dei-spain-investigation', title: 'Not weekly', coverage_start: '2026-12-01' } },
			{ id: '1n', data: { slug: 'weekly-summary-1-november-2026', title: '1 Nov', coverage_start: '2026-10-26' } },
			{ id: '6d', data: { slug: 'vivarium-novum-novara-bestie-cult-news-6-december-2026', title: '6 Dec', coverage_start: '2026-11-30', coverage_end: '2026-12-06' } },
			{ id: '8n', data: { slug: 'shakahola-fitzek-kla-tv-cult-news-8-november-2026', title: '8 Nov', coverage_start: '2026-11-02', coverage_end: '2026-11-08' } },
		]);
		assert.deepEqual(recs.map((r) => r.title), ['1 Nov', '8 Nov', '6 Dec', '13 Dec']);
		const nov1 = findWeeklyNeighbours(recs, 'weekly-summary-1-november-2026');
		assert.equal(nov1.next?.title, '8 Nov');
		const dec6 = findWeeklyNeighbours(recs, 'vivarium-novum-novara-bestie-cult-news-6-december-2026');
		assert.equal(dec6.previous?.title, '8 Nov');
		assert.equal(dec6.next?.title, '13 Dec');
		const dec13 = findWeeklyNeighbours(recs, 'vivarium-novum-reiki-sspx-resistance-belief-coding-cult-news-13-december-2026');
		assert.equal(dec13.previous?.title, '6 Dec');
		assert.equal(dec13.next, null);
	});

	it('a public-slug weekly needs both coverage dates (end alone is not enough)', () => {
		const recs = toWeeklyRecords([
			{ id: 'p', data: { slug: 'age-of-consent-orban-al-fayed-cult-news-15-november-2026', title: '15 Nov', coverage_end: '2026-11-14' }, publishedAt: '2026-11-15T09:00:00Z' } as never,
		]);
		assert.equal(recs.length, 0);
	});

	it('collectAllPages follows cursors to the end and flags a page cap', async () => {
		const pages: Record<string, { entries: number[]; nextCursor?: string }> = {
			start: { entries: [1, 2], nextCursor: 'b' },
			b: { entries: [3], nextCursor: 'c' },
			c: { entries: [4] },
		};
		const all = await collectAllPages(async (cursor) => pages[cursor ?? 'start']);
		assert.deepEqual(all, { entries: [1, 2, 3, 4], truncated: false });
		const capped = await collectAllPages(async (cursor) => pages[cursor ?? 'start'], 2);
		assert.deepEqual(capped, { entries: [1, 2, 3], truncated: true });
	});
});
