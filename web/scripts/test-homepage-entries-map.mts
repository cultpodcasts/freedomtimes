import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	HOMEPAGE_POST_COLUMNS,
	isHomepageDraftEntry,
	mapHomepageRow,
	mergeHomepageDraftsAhead,
	normalizeLocalMediaValue,
	type HomepageEntry,
} from '../src/lib/content/homepage-entries-map.ts';

const homepageView = readFileSync(
	fileURLToPath(new URL('../src/components/HomepageView.astro', import.meta.url)),
	'utf8',
);

const homepageEntries = readFileSync(
	fileURLToPath(new URL('../src/lib/content/homepage-entries.ts', import.meta.url)),
	'utf8',
);

describe('homepage light query', () => {
	it('never selects the Portable Text body or SEO blobs', () => {
		const cols: readonly string[] = HOMEPAGE_POST_COLUMNS;
		for (const heavy of ['content', 'lede', 'people', 'organisations', 'places']) {
			assert.equal(cols.includes(heavy), false, heavy);
		}
		for (const needed of ['slug', 'title', 'excerpt', 'subjects', 'featured_image', 'published_at']) {
			assert.equal(cols.includes(needed), true, needed);
		}
	});

	it('the homepage uses loadHomepageEntries (100 posts), not a full collection load', () => {
		assert.match(homepageEntries, /export const HOMEPAGE_POST_LIMIT = 100;/);
		assert.match(homepageEntries, /loadHomepageEntries\([^)]*limit = HOMEPAGE_POST_LIMIT,?\s*\)/);
		assert.doesNotMatch(homepageView, /getEmDashCollection\(/);
	});
});

describe('homepage: posts load in the page frontmatter, before rendering starts (#123)', () => {
	// A component's frontmatter runs after Astro has sent the 200 headers; a database failure there
	// cuts the body off. A throw in the page frontmatter renders src/pages/500.astro instead.
	it('HomepageView takes entries as a prop and never queries the database itself', () => {
		assert.doesNotMatch(homepageView, /loadHomepageEntries\(|getEmDashCollection\(|getDb\(/);
		assert.match(homepageView, /entries: HomepageEntry\[\]/);
	});

	for (const page of ['index.astro', 'homepage.astro', '[slug].astro']) {
		it(`src/pages/${page} awaits loadHomepageEntries() and passes it to HomepageView`, () => {
			const src = readFileSync(fileURLToPath(new URL(`../src/pages/${page}`, import.meta.url)), 'utf8');
			const [, frontmatter = '', template = ''] = src.split(/^---$/m);
			assert.match(frontmatter, /await loadHomepageEntries\(/);
			assert.match(template, /<HomepageView entries=\{/);
		});
	}
});

describe('homepage story card images are decorative (#134)', () => {
	it('thumbnails use an empty alt because the headline and the link name already say the title', () => {
		const images = homepageView.match(/<img class="story-image"[^>]*>/g) ?? [];
		assert.equal(images.length, 3);
		for (const image of images) assert.match(image, /alt=""/);
		assert.doesNotMatch(homepageView, /alt=\{(lead|secondLead|story)\.title\}/);
		assert.match(homepageView, /aria-label=\{storyAriaLabel\(lead\)\}/);
		assert.match(homepageView, /aria-label=\{storyAriaLabel\(secondLead\)\}/);
		assert.match(homepageView, /aria-label=\{storyAriaLabel\(story\)\}/);
		assert.match(homepageView, /story\.isDraft \? `Read draft: \$\{story\.title\}` : `Read: \$\{story\.title\}`/);
	});
});

describe('component frontmatter database calls degrade, never throw mid-stream (#123)', () => {
	// Component frontmatter runs after the 200 headers are sent, so an uncaught database failure
	// there cuts the page off (the page cache body check then refuses to store it, but the reader
	// still gets a broken page). Every `await` in component / layout frontmatter is listed here on
	// purpose; a new one must catch its errors and fall back, then be added to this list.
	const ALLOWED_COMPONENT_AWAITS: Record<string, { call: string; why: string }[]> = {
		'src/components/EmDashContentView.astro': [
			{ call: 'enrichHeroImageAlt', why: 'never rejects: empty hero alt falls back to media.alt, else keeps the generic (#133, test-hero-image-alt.mts)' },
			{ call: 'resolveSocialImage', why: 'never rejects: client creation and every lookup are caught, then fall back to the hero image (#125, #132, test-social-image.mts)' },
			{ call: 'hiddenPostsFor', why: 'inside the same try/catch as the weekly prev/next lookup (#371)' },
			{ call: 'getWeeklySummaries', why: 'weekly prev/next is wrapped in try/catch' },
			{ call: 'notificationsEnabled', why: 'never rejects: config + KV override only (no Turso on render); any failure hides the callout (PR #198, test-feature-switches.mts)' },
		],
	};
	const webRoot = fileURLToPath(new URL('../', import.meta.url));
	const astroFiles = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
			d.isDirectory() ? astroFiles(join(dir, d.name)) : d.name.endsWith('.astro') ? [join(dir, d.name)] : [],
		);

	it('every await in src/components and src/layouts frontmatter is on the allow-list', () => {
		const found: Record<string, string[]> = {};
		for (const file of [...astroFiles(join(webRoot, 'src/components')), ...astroFiles(join(webRoot, 'src/layouts'))]) {
			const [, frontmatter] = readFileSync(file, 'utf8').split(/^---$/m);
			if (!frontmatter) continue;
			const calls = [...frontmatter.matchAll(/\bawait\s+\(?\s*([A-Za-z_$][\w$.]*)\s*\(/g)].map((m) => m[1]);
			const bare = [...frontmatter.matchAll(/\bawait\b/g)].length;
			assert.equal(calls.length, bare, `${relative(webRoot, file)}: every await must be a direct call so it can be listed`);
			if (calls.length) found[relative(webRoot, file).split('\\').join('/')] = calls;
		}
		const allowed = Object.fromEntries(Object.entries(ALLOWED_COMPONENT_AWAITS).map(([f, list]) => [f, list.map((a) => a.call)]));
		assert.deepEqual(found, allowed);
	});

	it('EmDashContentView: the weekly prev/next lookup is inside try/catch', () => {
		const view = readFileSync(join(webRoot, 'src/components/EmDashContentView.astro'), 'utf8');
		assert.match(view, /try \{[^}]*await getWeeklySummaries\(\)[\s\S]*?\} catch \(/);
	});
});

describe('mapHomepageRow mirrors the EmDash loader', () => {
	const row = {
		id: '01ABC',
		slug: 'weekly-summary-11-october-2026',
		status: 'published',
		title: 'Weekly summary',
		excerpt: 'Short',
		subjects: '["cult","court"]',
		featured_image: '{"provider":"local","src":"01M1XH4BAJ480X5RB7VS3JGN6A.png","alt":"x"}',
		created_at: '2026-10-10T08:00:00.000Z',
		updated_at: '2026-10-11T08:00:00.000Z',
		published_at: '2026-10-11T09:00:00.000Z',
	};

	it('uses the slug as entry id, maps dates to Date, parses JSON', () => {
		const entry = mapHomepageRow(row);
		assert.equal(entry.id, row.slug);
		assert.equal(entry.slug, row.slug);
		assert.ok(entry.data.publishedAt instanceof Date);
		assert.equal((entry.data.publishedAt as Date).toISOString(), row.published_at);
		assert.ok(entry.data.updatedAt instanceof Date);
		assert.ok(entry.data.createdAt instanceof Date);
		assert.deepEqual(entry.data.subjects, ['cult', 'court']);
		assert.equal(entry.data.title, 'Weekly summary');
	});

	it('normalises bare local media src like the loader', () => {
		const entry = mapHomepageRow(row);
		assert.deepEqual(entry.data.featured_image, {
			provider: 'local',
			src: '/_emdash/api/media/file/01M1XH4BAJ480X5RB7VS3JGN6A.png',
			id: '01M1XH4BAJ480X5RB7VS3JGN6A.png',
			alt: 'x',
		});
	});

	it('leaves absolute and external media untouched', () => {
		assert.deepEqual(normalizeLocalMediaValue({ provider: 'local', src: '/x.png' }), {
			provider: 'local',
			src: '/x.png',
		});
		assert.deepEqual(normalizeLocalMediaValue({ provider: 'r2', src: 'https://a/b.png' }), {
			provider: 'r2',
			src: 'https://a/b.png',
		});
	});

	it('null dates stay null; plain strings stay strings', () => {
		const entry = mapHomepageRow({ ...row, published_at: null, excerpt: 'not {json' });
		assert.equal(entry.data.publishedAt, null);
		assert.equal(entry.data.excerpt, 'not {json');
	});

	it('keeps status on the entry so a draft card can be badged', () => {
		const published = mapHomepageRow(row);
		assert.equal(published.status, 'published');
		assert.equal(published.data.status, 'published');
		assert.ok(!isHomepageDraftEntry(published));
		const draft = mapHomepageRow({ ...row, status: 'draft', published_at: null });
		assert.equal(draft.status, 'draft');
		assert.ok(isHomepageDraftEntry(draft));
	});
});

function entry(partial: {
	slug: string;
	status: string;
	updatedAt: string;
	title?: string;
}): HomepageEntry {
	return {
		id: partial.slug,
		slug: partial.slug,
		status: partial.status,
		data: {
			slug: partial.slug,
			status: partial.status,
			title: partial.title ?? partial.slug,
			updatedAt: new Date(partial.updatedAt),
		},
	};
}

describe('homepage Edit mode: unpublished drafts ahead of published posts', () => {
	const publishedNewer = entry({
		slug: 'weekly-20-dec',
		status: 'published',
		updatedAt: '2026-12-20T12:00:00.000Z',
	});
	const publishedOlder = entry({
		slug: 'weekly-14-dec',
		status: 'published',
		updatedAt: '2026-12-14T12:00:00.000Z',
	});
	const draftOlder = entry({
		slug: 'weekly-21-dec-draft',
		status: 'draft',
		updatedAt: '2026-12-21T08:00:00.000Z',
	});
	const draftNewer = entry({
		slug: 'weekly-27-dec-draft',
		status: 'draft',
		updatedAt: '2026-12-27T18:00:00.000Z',
	});
	const publishedWithDraftRevision = entry({
		slug: 'weekly-20-dec',
		status: 'published',
		updatedAt: '2026-12-28T09:00:00.000Z',
		title: 'Revised live weekly',
	});

	it('public visitors: merge is not used; draft flag is only on status=draft', () => {
		assert.ok(!isHomepageDraftEntry(publishedNewer));
		assert.ok(!isHomepageDraftEntry(publishedWithDraftRevision));
		assert.ok(isHomepageDraftEntry(draftNewer));
		assert.ok(
			isHomepageDraftEntry({ id: 'x', slug: 'x', status: 'draft', data: { title: 'Top-level only' } }),
		);
	});

	it('Edit mode ON: drafts sort newest updated_at first, then published posts', () => {
		const merged = mergeHomepageDraftsAhead(
			[draftOlder, draftNewer],
			[publishedNewer, publishedOlder],
			100,
		);
		assert.deepEqual(
			merged.map((item) => item.slug),
			['weekly-27-dec-draft', 'weekly-21-dec-draft', 'weekly-20-dec', 'weekly-14-dec'],
		);
		assert.ok(isHomepageDraftEntry(merged[0]!));
		assert.ok(!isHomepageDraftEntry(merged[2]!));
	});

	it('does not badge or promote a published post that only has a draft revision', () => {
		const merged = mergeHomepageDraftsAhead([draftNewer], [publishedWithDraftRevision, publishedOlder], 100);
		assert.deepEqual(
			merged.map((item) => item.slug),
			['weekly-27-dec-draft', 'weekly-20-dec', 'weekly-14-dec'],
		);
		assert.ok(!isHomepageDraftEntry(merged[1]!));
	});

	it('drops non-draft rows from the draft list and respects the homepage cap', () => {
		const merged = mergeHomepageDraftsAhead(
			[publishedNewer, draftNewer, draftOlder],
			[publishedNewer, publishedOlder],
			2,
		);
		assert.deepEqual(
			merged.map((item) => item.slug),
			['weekly-27-dec-draft', 'weekly-21-dec-draft'],
		);
	});
});

describe('homepage loader: public SQL stays published-only; drafts only in Edit mode', () => {
	it('public light query still filters status = published and deleted_at IS NULL', () => {
		const publishedSql = readFileSync(fileURLToPath(new URL('../src/lib/content/homepage-entries-sql.ts', import.meta.url)), 'utf8');
		assert.match(homepageEntries, /queryHomepagePublishedRows/);
		assert.match(publishedSql, /WHERE deleted_at IS NULL AND status = 'published'/);
		assert.match(publishedSql, /ORDER BY published_at DESC, updated_at DESC, id DESC/);
		const core = readFileSync(fileURLToPath(new URL('../src/lib/content/homepage-entries-core.ts', import.meta.url)), 'utf8');
		assert.match(core, /if \(!needsPublishedDraftOverlays\)/);
	});

	it('unpublished drafts load only when ctx.editMode is on, never for preview-only or public', () => {
		const core = readFileSync(fileURLToPath(new URL('../src/lib/content/homepage-entries-core.ts', import.meta.url)), 'utf8');
		const draftSql = readFileSync(fileURLToPath(new URL('../src/lib/content/homepage-entries-sql.ts', import.meta.url)), 'utf8');
		assert.match(core, /const editMode = Boolean\(ctx\?\.editMode\)/);
		assert.match(core, /if \(editMode\) \{/);
		assert.match(draftSql, /WHERE p\.deleted_at IS NULL AND p\.status = 'draft'/);
		assert.match(draftSql, /json_extract\(r\.data, '\$\.title'\)/);
		assert.doesNotMatch(draftSql, /json_extract\(r\.data, '\$\.content'\)/);
		assert.match(
			core,
			/const needsPublishedDraftOverlays = editMode \|\| ctx\?\.preview\?\.collection === 'posts'/,
		);
		assert.doesNotMatch(core, /if \(needsPublishedDraftOverlays\) \{\n    let drafts/);
	});

	it('draft collection fallback still asks for status draft, not published', () => {
		assert.match(homepageEntries, /status: 'draft'/);
		assert.match(homepageEntries, /status: 'published'/);
	});

	it('homepage pages mark Edit-mode responses private, no-store', () => {
		const core = readFileSync(fileURLToPath(new URL('../src/lib/content/homepage-entries-core.ts', import.meta.url)), 'utf8');
		assert.match(core, /HOMEPAGE_DRAFT_CACHE_CONTROL = 'private, no-store'/);
		assert.match(core, /headers\.set\('Cache-Control', HOMEPAGE_DRAFT_CACHE_CONTROL\)/);
		for (const page of ['index.astro', 'homepage.astro', '[slug].astro']) {
			const src = readFileSync(fileURLToPath(new URL(`../src/pages/${page}`, import.meta.url)), 'utf8');
			assert.match(src, /applyHomepageDraftCacheHeaders\(Astro\.response\.headers\)/);
		}
	});

	it('HomepageView badges only draft cards, with restrained Draft copy', () => {
		assert.match(homepageView, /isHomepageDraftEntry\(entry\)/);
		assert.equal((homepageView.match(/class="draft-flag">Draft</g) ?? []).length, 3);
		assert.match(homepageView, /\{lead\.isDraft && <p class="draft-flag">Draft<\/p>\}/);
		assert.match(homepageView, /\{secondLead\.isDraft && <p class="draft-flag">Draft<\/p>\}/);
		assert.match(homepageView, /\{story\.isDraft && <p class="draft-flag">Draft<\/p>\}/);
	});
});

describe('draft click-through: /posts/<slug> uses getEmDashEntry, which serves drafts in Edit mode', () => {
	it('posts/[slug].astro loads the entry through getEmDashEntry and does not force published', () => {
		const src = readFileSync(fileURLToPath(new URL('../src/pages/posts/[slug].astro', import.meta.url)), 'utf8');
		assert.match(src, /await getEmDashEntry\('posts', slug\)/);
		assert.doesNotMatch(src, /status:\s*'published'/);
		assert.doesNotMatch(src, /publishedOnly/);
	});

	it('EmDash 1.8 getEmDashEntry serves unpublished rows in edit mode and publishedOnly otherwise', () => {
		const query = readFileSync(
			fileURLToPath(new URL('../node_modules/emdash/src/query.ts', import.meta.url)),
			'utf8',
		);
		assert.match(query, /const serveDrafts = isPreviewMode \|\| isEditMode/);
		assert.match(query, /publishedOnly: true/); // pragma: allowlist secret
		const loader = readFileSync(
			fileURLToPath(new URL('../node_modules/emdash/src/loader.ts', import.meta.url)),
			'utf8',
		);
		assert.match(loader, /const slugVisibility = filter\?\.publishedOnly \? sql`AND c\.status = \$\{"published"\}` : sql``/);
		assert.match(loader, /const status = filter\?\.status \|\| "published"/);
	});
});

describe('homepage light query: EmDash loader drift tripwire', () => {
	// src/lib/content/homepage-entries.ts mirrors emdash's collection loader
	// (locale, status = published, deleted_at IS NULL, ordering, byline hydration).
	// The mirror was diffed against emdash 1.3.1 and re-diffed against 1.4.0 (1.4.0 only changed
	// byline folding and dropped cacheHint.lastModified; WHERE / ORDER BY / locale are unchanged and
	// the light query does no byline hydration). Re-diffed against 1.5.0: the byline fold gained a
	// fieldsVersion key, taxonomy filters use a JSON IN list past SQL_BATCH_SIZE, id-filtered queries
	// add a unary + index pin, and single-entry reads fold titleField; the plain collection query
	// (deleted_at IS NULL, status, locale, ORDER BY) is unchanged. Re-diffed against 1.6.0: plain
	// collection query still WHERE deleted_at IS NULL + status + locale + orderBy (loader.ts ~2072);
	// 1.6 work is cache/admin/scheduler/search scores, not that WHERE/ORDER BY. Widening this range is a
	// deliberate act: re-diff `emdash` loader.ts against homepage-entries.ts first.
	// Re-diffed against 1.7.0: loader.ts differs from 1.6.0 only by a `__proto__` key guard in the draft-copy
	// helper and a locale-first ORDER BY on the translation-group id lookup; the plain collection query
	// (WHERE deleted_at IS NULL + status + locale + orderBy) is unchanged.
	// Re-diffed against 1.8.0: taxonomy hydration and the taxonomy-pivot path changed, and unfiltered
	// collection loads no longer emit a taxonomy EXISTS. The plain collection query used by the homepage
	// (WHERE deleted_at IS NULL + status + locale + orderBy published_at/updated_at/id) is unchanged.
	const SUPPORTED = { min: [1, 4, 0], belowMinor: [1, 9] } as const;
	it('installed emdash is within the range the mirror was verified against (>=1.4.0 <1.9.0)', () => {
		const pkg = JSON.parse(
			readFileSync(fileURLToPath(new URL('../node_modules/emdash/package.json', import.meta.url)), 'utf8'),
		) as { version: string };
		const [major, minor, patch] = pkg.version.split(/[.+-]/).map((n) => Number.parseInt(n, 10));
		const ok =
			major === SUPPORTED.belowMinor[0] &&
			minor < SUPPORTED.belowMinor[1] &&
			(minor > SUPPORTED.min[1] || (minor === SUPPORTED.min[1] && patch >= SUPPORTED.min[2]));
		assert.ok(
			ok,
			`emdash ${pkg.version} is outside >=1.4.0 <1.9.0. Re-diff node_modules/emdash loader (collection query: locale, status, deleted_at, ORDER BY, byline hydration) against src/lib/content/homepage-entries.ts, then update this range.`,
		);
	});
});
