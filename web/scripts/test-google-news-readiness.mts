import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
	AUTHOR_NAME,
	AUTHOR_PATH,
	authorPathForByline,
	buildAuthorProfileJsonLd,
	isSiteAuthorByline,
} from '../src/lib/authors.ts';
import {
	articleDateTimeAttr,
	formatArticleDate,
	formatArticleDateTime,
	formatArticleTime,
} from '../src/lib/article-dates.ts';
import { buildNewsArticleJsonLd, readArticleStructuredFields } from '../src/lib/seo/article-seo.ts';
import { SITE_DISPLAY_NAME, SITE_PUBLISHER_NAME } from '../src/lib/site-brand.ts';
import { SITEMAP_PAGE_SLUGS } from '../src/lib/site-sitemap.ts';

const ORIGIN = 'https://freedomtimes.news';
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('author page (#221)', () => {
	it('matches the single site byline, including curly apostrophes and spacing', () => {
		assert.equal(AUTHOR_PATH, '/authors/he-who-shant-be-named');
		assert.equal(AUTHOR_NAME, "He Who Shan't Be Named");
		for (const name of ["He Who Shan't Be Named", 'He Who Shan\u2019t Be Named', "  he who shan't be named "]) {
			assert.equal(isSiteAuthorByline(name), true, name);
			assert.equal(authorPathForByline(name), AUTHOR_PATH);
		}
		for (const name of [null, undefined, '', 'freedom times', 'Someone Else']) {
			assert.equal(authorPathForByline(name), null, String(name));
		}
	});

	it('builds ProfilePage + Person JSON-LD with absolute URLs and the listed articles', () => {
		const ld = buildAuthorProfileJsonLd({
			origin: ORIGIN,
			description: 'A pseudonym used for survivor safety.',
			posts: [{ slug: 'weekly-summary-20-december-2026', title: 'Weekly', publishedAt: '2026-12-20T21:36:19.105Z' }],
			publisherName: SITE_PUBLISHER_NAME,
		});
		assert.equal(ld['@type'], 'ProfilePage');
		assert.equal(ld.url, `${ORIGIN}${AUTHOR_PATH}`);
		const person = ld.mainEntity as Record<string, unknown>;
		assert.equal(person['@type'], 'Person');
		assert.equal(person.name, AUTHOR_NAME);
		assert.deepEqual(person.worksFor, { '@type': 'NewsMediaOrganization', name: 'Freedom Times', url: `${ORIGIN}/` });
		assert.deepEqual(ld.hasPart, [{
			'@type': 'NewsArticle',
			headline: 'Weekly',
			url: `${ORIGIN}/posts/weekly-summary-20-december-2026`,
			datePublished: '2026-12-20T21:36:19.105Z',
			author: { '@id': `${ORIGIN}${AUTHOR_PATH}#person` },
		}]);
	});

	it('the author page states the pseudonym is used for survivor safety', () => {
		const page = read('../src/pages/authors/[slug].astro');
		const view = read('../src/components/AuthorPageView.astro');
		assert.match(view, /pseudonym, used for survivor safety/);
		assert.match(page, /requireEditorialSession/, 'locked staging requires a session');
		assert.match(page, /<NotFoundView \/>/, 'unknown author slugs use the standard 404');
	});

	it('Terms & Conditions is not linked from the footer (owner decision, #221)', () => {
		const footer = read('../src/components/Footer.astro');
		assert.doesNotMatch(footer, /terms-conditions/);
		assert.match(footer, /href="\/editorial-standards"/);
	});

	it('Terms & Conditions stays listed in the site-pages sitemap (#221; only the footer link was dropped)', () => {
		assert.ok((SITEMAP_PAGE_SLUGS as readonly string[]).includes('terms-conditions'));
	});
});

describe('NewsArticle author.url and publisher name (#221)', () => {
	const base = {
		origin: ORIGIN,
		canonicalUrl: `${ORIGIN}/posts/x`,
		headline: 'Headline',
		description: 'Desc',
		fields: readArticleStructuredFields({}),
		publishedAt: '2026-12-20T21:36:19.105Z',
		updatedAt: null,
		bylineName: AUTHOR_NAME,
		imageUrls: [],
		subjects: [],
		siteName: SITE_DISPLAY_NAME,
	};

	it('author.url points at the author page when the byline has one', () => {
		const ld = buildNewsArticleJsonLd({ ...base, authorPageUrl: authorPathForByline(AUTHOR_NAME) });
		assert.deepEqual(ld.author, { '@type': 'Person', name: AUTHOR_NAME, url: `${ORIGIN}${AUTHOR_PATH}` });
	});

	it('author.url falls back to the byline record URL for other bylines', () => {
		const ld = buildNewsArticleJsonLd({ ...base, bylineName: 'Jane Doe', bylineUrl: 'https://example.org/jane', authorPageUrl: null });
		assert.deepEqual(ld.author, { '@type': 'Person', name: 'Jane Doe', url: 'https://example.org/jane' });
	});

	it('publisher.name is the capitalised "Freedom Times"; the logotype stays lowercase', () => {
		assert.equal(SITE_PUBLISHER_NAME, 'Freedom Times');
		assert.equal(SITE_DISPLAY_NAME, 'freedom times');
		const ld = buildNewsArticleJsonLd({ ...base, publisherName: SITE_PUBLISHER_NAME });
		assert.equal((ld.publisher as Record<string, unknown>).name, 'Freedom Times');
		const legacy = buildNewsArticleJsonLd(base);
		assert.equal((legacy.publisher as Record<string, unknown>).name, 'freedom times');
	});

	it('article pages wire the author page and publisher name; og:site_name is capitalised', () => {
		const view = read('../src/components/EmDashContentView.astro');
		assert.match(view, /authorPageUrl: authorPathForByline\(primaryByline\)/);
		assert.match(view, /publisherName: SITE_PUBLISHER_NAME/);
		assert.match(view, /primaryBylineHref=\{authorPathForByline\(primaryByline\)\}/);
		assert.match(read('../src/layouts/Layout.astro'), /<meta property="og:site_name" content=\{SITE_PUBLISHER_NAME\} \/>/);
		const header = read('../src/components/content/EntryHeader.astro');
		assert.match(header, /<a href=\{primaryBylineHref\} rel="author">/);
		assert.match(header, /<time datetime=\{articleDateTimeAttr\(publishedAt\)\}>/);
	});
});

describe('visible publish date and time (#221)', () => {
	it('shows the UK date and 24-hour UK time', () => {
		// 21:36 UTC on 20 Dec is 21:36 GMT.
		assert.equal(formatArticleDateTime('2026-12-20T21:36:19.105Z'), '20 Dec 2026, 21:36');
		// 23:30 UTC on 30 June is 00:30 BST on 1 July.
		assert.equal(formatArticleDateTime('2026-06-30T23:30:00.000Z'), '01 Jul 2026, 00:30');
		assert.equal(formatArticleTime('2026-12-20T21:36:19.105Z'), '21:36');
	});

	it('date-only values show the date without a time', () => {
		assert.equal(formatArticleDateTime('2026-05-10'), '10 May 2026');
		assert.equal(formatArticleTime('2026-05-10'), null);
		assert.equal(articleDateTimeAttr('2026-05-10'), '2026-05-10');
	});

	it('exact midnight UTC is date-only: no made-up 01:00 in BST (#221 review)', () => {
		for (const v of [
			'2026-04-30T00:00:00.000Z',
			'2026-04-30T00:00:00Z',
			'2026-04-30T00:00:00+00:00',
			'2026-04-30T01:00:00+01:00',
			'2026-04-30 00:00:00',
			'2026-12-20T00:00:00.000Z',
		]) {
			assert.equal(formatArticleTime(v), null, v);
			assert.equal(articleDateTimeAttr(v), v.slice(0, 10), v);
		}
		assert.equal(formatArticleDateTime('2026-04-30T00:00:00.000Z'), '30 Apr 2026');
		assert.equal(formatArticleDateTime('2026-12-20T00:00:00.000Z'), '20 Dec 2026');
		assert.equal(formatArticleDate('2026-04-30 00:00:00'), '30 Apr 2026');
		// One second past midnight UTC is a real time.
		assert.equal(formatArticleDateTime('2026-04-30T00:00:01.000Z'), '30 Apr 2026, 01:00');
		// A midnight in another zone that is not midnight UTC keeps its time.
		assert.equal(formatArticleTime('2026-04-30T00:00:00+01:00'), '00:00');
	});

	it('datetime attribute is ISO 8601 UTC; unparseable values pass through', () => {
		assert.equal(articleDateTimeAttr('2026-12-20T21:36:19.105Z'), '2026-12-20T21:36:19.105Z');
		assert.equal(articleDateTimeAttr('2026-12-20 21:36:19Z'), '2026-12-20T21:36:19.000Z');
		assert.equal(formatArticleDate('soon'), 'soon');
		assert.equal(articleDateTimeAttr('soon'), 'soon');
	});
});

describe('inline link spacing (#221)', () => {
	// Astro drops the whitespace when a line break sits between text and an inline tag, which
	// rendered "emailingnewsroom@..." on /editorial-standards. Such breaks need an explicit {' '}.
	// Lines ending in } (e.g. the author list's {post.publishedAt && (...)} block before the
	// title link) are skipped: those are flex items separated by a CSS gap, not running text.
	const INLINE = '(?:a|strong|em|b|i|span|time|code|abbr|small|sup|sub)';

	it('editorial standards and author pages never put a line break right before or after an inline tag', () => {
		for (const rel of ['../src/pages/editorial-standards.astro', '../src/components/AuthorPageView.astro']) {
			const lines = read(rel).split(/\r?\n/);
			for (let i = 0; i < lines.length - 1; i++) {
				const a = lines[i].trimEnd();
				const b = lines[i + 1].trimStart();
				if (/[\w,.;:!?)']$/.test(a) && !a.endsWith("{' '}")) {
					assert.doesNotMatch(b, new RegExp('^<' + INLINE + '[\\s>]'), rel + ':' + (i + 1) + ' line break before inline tag loses the space');
				}
				if (new RegExp('</' + INLINE + '>$').test(a)) {
					assert.doesNotMatch(b, /^[\w(&'"{]/, rel + ':' + (i + 1) + ' line break after inline tag loses the space');
				}
			}
		}
	});

	it('the corrected sentences keep an explicit space before each link', () => {
		const standards = read('../src/pages/editorial-standards.astro');
		assert.match(standards, /by emailing\{' '\}\s*<a href="mailto:newsroom@freedomtimes\.news">/);
		assert.match(standards, /or through our\{' '\}\s*<a href="\/contact-us">/);
		const author = read('../src/components/AuthorPageView.astro');
		assert.match(author, /and our\{' '\}\s*<a href="\/editorial-standards">/);
		assert.match(author, /policy<\/a>, or\{' '\}\s*<a href="\/contact-us">/);
	});
});
