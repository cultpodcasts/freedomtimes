/**
 * Behavioral homepage loader tests: in-memory SQLite + mocked request context.
 * Executes the real published/draft SQL and loadHomepageEntriesCore.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createClient, type Client } from '@libsql/client';

import {
	applyHomepageDraftCacheHeaders,
	loadHomepageEntriesCore,
	type HomepageLoadDeps,
	type HomepageRequestContext,
} from '../src/lib/content/homepage-entries-core.ts';
import { isHomepageDraftEntry, type HomepageEntry } from '../src/lib/content/homepage-entries-map.ts';
import {
	overlayHomepageDraftCollectionEntries,
	queryHomepageDraftRows,
	queryHomepagePublishedRows,
	type HomepageSqlExecutor,
} from '../src/lib/content/homepage-entries-sql.ts';

async function openDb(): Promise<{ client: Client; sql: HomepageSqlExecutor }> {
	const client = createClient({ url: ':memory:' });
	await client.execute(`
		CREATE TABLE ec_posts (
			id TEXT PRIMARY KEY,
			slug TEXT,
			status TEXT,
			title TEXT,
			excerpt TEXT,
			subjects TEXT,
			featured_image TEXT,
			content TEXT,
			created_at TEXT,
			updated_at TEXT,
			published_at TEXT,
			deleted_at TEXT,
			draft_revision_id TEXT
		)
	`);
	await client.execute(`
		CREATE TABLE revisions (
			id TEXT PRIMARY KEY,
			collection TEXT,
			entry_id TEXT,
			data TEXT,
			created_at TEXT
		)
	`);
	const sql: HomepageSqlExecutor = {
		async execute(query, args = []) {
			const result = await client.execute({ sql: query, args: args as (string | number)[] });
			return result.rows as unknown as Record<string, unknown>[];
		},
	};
	return { client, sql };
}

async function insertPost(
	client: Client,
	row: {
		id: string;
		slug: string;
		status: string;
		title: string;
		excerpt?: string;
		updated_at: string;
		published_at?: string | null;
		deleted_at?: string | null;
		draft_revision_id?: string | null;
	},
) {
	await client.execute({
		sql: `INSERT INTO ec_posts (id, slug, status, title, excerpt, subjects, featured_image, content, created_at, updated_at, published_at, deleted_at, draft_revision_id)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		args: [
			row.id,
			row.slug,
			row.status,
			row.title,
			row.excerpt ?? 'dek',
			'["UK"]',
			'{"provider":"local","src":"hero.png"}',
			'[{"_type":"block","children":[{"text":"BODY MUST NOT LOAD"}]}]',
			row.updated_at,
			row.updated_at,
			row.published_at ?? null,
			row.deleted_at ?? null,
			row.draft_revision_id ?? null,
		],
	});
}

function depsFor(
	sql: HomepageSqlExecutor,
	ctx: HomepageRequestContext,
	over: Partial<HomepageLoadDeps> = {},
): HomepageLoadDeps {
	return {
		getContext: () => ctx,
		loadPublishedLight: (limit) => queryHomepagePublishedRows(sql, limit),
		loadDraftsLight: (limit) => queryHomepageDraftRows(sql, limit),
		loadPublishedCollection: (limit) => queryHomepagePublishedRows(sql, limit),
		loadDraftCollection: async () => {
			throw new Error('draft collection fallback should not run');
		},
		overlayDraftCollection: (entries) => overlayHomepageDraftCollectionEntries(sql, entries),
		assertReady: async () => undefined,
		rethrowLookupFailure: async (error) => {
			throw error;
		},
		...over,
	};
}

describe('homepage loader behavior', () => {
	it('anonymous / no context returns only published, non-deleted posts', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd1',
			slug: 'weekly-27-dec',
			status: 'draft',
			title: 'Draft weekly',
			updated_at: '2026-12-27T18:00:00.000Z',
		});
		const entries = await loadHomepageEntriesCore(100, depsFor(sql, undefined));
		assert.deepEqual(entries.map((e) => e.slug), ['weekly-20-dec']);
		assert.ok(!entries.some(isHomepageDraftEntry));
	});

	it('Edit mode off and preview-only never load unpublished drafts', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd1',
			slug: 'weekly-27-dec',
			status: 'draft',
			title: 'Draft weekly',
			updated_at: '2026-12-27T18:00:00.000Z',
		});
		const off = await loadHomepageEntriesCore(100, depsFor(sql, { editMode: false })); // pragma: allowlist secret
		assert.deepEqual(off.map((e) => e.slug), ['weekly-20-dec']);

		let draftLoads = 0;
		const preview = await loadHomepageEntriesCore(
			100,
			depsFor(sql, { editMode: false, preview: { collection: 'posts' } }, { // pragma: allowlist secret
				loadPublishedLight: async () => {
					throw new Error('preview uses the published collection overlay path');
				},
				loadPublishedCollection: async () => queryHomepagePublishedRows(sql, 100),
				loadDraftsLight: async (limit) => {
					draftLoads += 1;
					return queryHomepageDraftRows(sql, limit);
				},
			}),
		);
		assert.equal(draftLoads, 0);
		assert.deepEqual(preview.map((e) => e.slug), ['weekly-20-dec']);
	});

	it('Edit mode on lists drafts first, overlays revision card fields, and skips deleted drafts', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
			draft_revision_id: 'rev-live',
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: [
				'rev-live',
				'p1',
				JSON.stringify({ title: 'Revised live weekly', content: [{ text: 'secret body' }] }),
				'2026-12-28 09:00:00',
			],
		});
		await insertPost(client, {
			id: 'd-old',
			slug: 'weekly-21-dec',
			status: 'draft',
			title: 'Stale draft title',
			excerpt: 'Stale dek',
			updated_at: '2026-12-21 08:00:00',
			draft_revision_id: 'rev-old',
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: [
				'rev-old',
				'd-old',
				JSON.stringify({
					title: 'Revised older draft',
					excerpt: 'Fresh dek',
					subjects: ['Italy'],
					featured_image: { provider: 'local', src: 'revised.png' },
					_slug: 'weekly-21-dec-revised',
					content: [{ text: 'BODY MUST NOT LOAD' }],
				}),
				'2026-12-28T11:00:00.000Z',
			],
		});
		await insertPost(client, {
			id: 'd-new',
			slug: 'weekly-27-dec',
			status: 'draft',
			title: 'Newer draft by row time',
			updated_at: '2026-12-27T18:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd-trash',
			slug: 'trashed-draft',
			status: 'draft',
			title: 'Trashed',
			updated_at: '2026-12-28T12:00:00.000Z',
			deleted_at: '2026-12-28T12:00:00.000Z',
		});

		const entries = await loadHomepageEntriesCore(100, depsFor(sql, { editMode: true })); // pragma: allowlist secret
		assert.deepEqual(
			entries.map((e) => e.slug),
			['weekly-21-dec', 'weekly-27-dec', 'weekly-20-dec'],
		);
		const lead = entries[0]!;
		assert.ok(isHomepageDraftEntry(lead));
		assert.equal(lead.slug, 'weekly-21-dec', 'card link stays on the stored slug Edit mode can open');
		assert.equal(lead.data.slug, 'weekly-21-dec');
		assert.equal(lead.data.title, 'Revised older draft');
		assert.equal(lead.data.excerpt, 'Fresh dek');
		assert.deepEqual(lead.data.subjects, ['Italy']);
		assert.equal((lead.data.featured_image as { src: string }).src, '/_emdash/api/media/file/revised.png');
		assert.equal(lead.data.status, 'draft');
		assert.equal('content' in lead.data, false); // pragma: allowlist secret
		assert.ok(entries[1] && isHomepageDraftEntry(entries[1]));
		assert.ok(entries[2] && !isHomepageDraftEntry(entries[2]));
		assert.equal(entries[2]?.data.title, 'Live weekly');
	});

	it('LIMIT uses the revision timestamp so a newly revised older draft is not cut off', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd-old',
			slug: 'older-draft',
			status: 'draft',
			title: 'Older',
			updated_at: '2026-12-01T00:00:00.000Z',
			draft_revision_id: 'rev-old',
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: ['rev-old', 'd-old', JSON.stringify({ title: 'Older but just edited' }), '2026-12-28 12:00:00'],
		});
		await insertPost(client, {
			id: 'd-mid',
			slug: 'mid-draft',
			status: 'draft',
			title: 'Mid',
			updated_at: '2026-12-15T00:00:00.000Z',
		});
		const entries = await loadHomepageEntriesCore(2, depsFor(sql, { editMode: true })); // pragma: allowlist secret
		assert.deepEqual(entries.map((e) => e.slug), ['older-draft', 'mid-draft']);
		assert.equal(entries[0]?.data.title, 'Older but just edited');
	});

	it('published light-query failure falls back to the published collection and still hides drafts when Edit mode is off', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd1',
			slug: 'weekly-27-dec',
			status: 'draft',
			title: 'Draft weekly',
			updated_at: '2026-12-27T18:00:00.000Z',
		});
		const entries = await loadHomepageEntriesCore(
			100,
			depsFor(sql, { editMode: false }, { // pragma: allowlist secret
				loadPublishedLight: async () => {
					throw new Error('light published query failed');
				},
				loadPublishedCollection: async () => queryHomepagePublishedRows(sql, 100),
			}),
		);
		assert.deepEqual(entries.map((e) => e.slug), ['weekly-20-dec']);
	});

	it('draft light-query failure falls back to the draft collection and overlays revisions', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd1',
			slug: 'weekly-27-dec',
			status: 'draft',
			title: 'Stale draft title',
			updated_at: '2026-12-21T08:00:00.000Z',
			draft_revision_id: 'rev-d1',
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: ['rev-d1', 'd1', JSON.stringify({ title: 'Fallback overlay title' }), '2026-12-28 10:00:00'],
		});
		const staleDraft: HomepageEntry = {
			id: 'staged-27-dec',
			slug: 'staged-27-dec',
			status: 'draft',
			data: { id: 'd1', slug: 'staged-27-dec', status: 'draft', title: 'Stale draft title', updatedAt: new Date('2026-12-21T08:00:00.000Z') },
		};
		const entries = await loadHomepageEntriesCore(
			100,
			depsFor(sql, { editMode: true }, { // pragma: allowlist secret
				loadDraftsLight: async () => {
					throw new Error('light draft query failed');
				},
				loadDraftCollection: async () => [staleDraft],
			}),
		);
		assert.equal(entries[0]?.slug, 'weekly-27-dec');
		assert.equal(entries[0]?.data.slug, 'weekly-27-dec');
		assert.equal(entries[0]?.data.title, 'Fallback overlay title');
		assert.ok(isHomepageDraftEntry(entries[0]!));
	});

	it('fallback overlay matches by database id when a staged slug collides with another draft', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await insertPost(client, {
			id: 'd-a',
			slug: 'old-a',
			status: 'draft',
			title: 'Draft A base',
			updated_at: '2026-12-21T08:00:00.000Z',
			draft_revision_id: 'rev-a',
		});
		await insertPost(client, {
			id: 'd-b',
			slug: 'new-a',
			status: 'draft',
			title: 'Draft B base',
			updated_at: '2026-12-22T08:00:00.000Z',
			draft_revision_id: 'rev-b',
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: ['rev-a', 'd-a', JSON.stringify({ title: 'Draft A revised', _slug: 'new-a' }), '2026-12-28 11:00:00'],
		});
		await client.execute({
			sql: `INSERT INTO revisions (id, collection, entry_id, data, created_at) VALUES (?, 'posts', ?, ?, ?)`,
			args: ['rev-b', 'd-b', JSON.stringify({ title: 'Draft B revised' }), '2026-12-27 11:00:00'],
		});
		const collectionDrafts: HomepageEntry[] = [
			{
				id: 'new-a',
				slug: 'new-a',
				status: 'draft',
				data: { id: 'd-a', slug: 'new-a', status: 'draft', title: 'Draft A revised', updatedAt: new Date('2026-12-21T08:00:00.000Z') },
			},
			{
				id: 'new-a',
				slug: 'new-a',
				status: 'draft',
				data: { id: 'd-b', slug: 'new-a', status: 'draft', title: 'Draft B revised', updatedAt: new Date('2026-12-22T08:00:00.000Z') },
			},
		];
		const entries = await loadHomepageEntriesCore(
			100,
			depsFor(sql, { editMode: true }, { // pragma: allowlist secret
				loadDraftsLight: async () => {
					throw new Error('light draft query failed');
				},
				loadDraftCollection: async () => collectionDrafts,
			}),
		);
		assert.deepEqual(entries.map((e) => e.slug), ['old-a', 'new-a', 'weekly-20-dec']);
		assert.equal(entries[0]?.data.title, 'Draft A revised');
		assert.equal(entries[1]?.data.title, 'Draft B revised');
	});

	it('when both draft load paths fail, the error is rethrown instead of a published-only homepage', async () => {
		const { client, sql } = await openDb();
		await insertPost(client, {
			id: 'p1',
			slug: 'weekly-20-dec',
			status: 'published',
			title: 'Live weekly',
			updated_at: '2026-12-20T12:00:00.000Z',
			published_at: '2026-12-20T12:00:00.000Z',
		});
		await assert.rejects(
			() =>
				loadHomepageEntriesCore(
					100,
					depsFor(sql, { editMode: true }, { // pragma: allowlist secret
						loadDraftsLight: async () => {
							throw new Error('light draft query failed');
						},
						loadDraftCollection: async () => {
							throw new Error('draft collection failed');
						},
					}),
				),
			/draft collection failed/,
		);
	});

	it('Edit mode homepage headers are private, no-store; public headers are left unchanged', () => {
		const edit = new Headers({ 'Cache-Control': 'public, max-age=0' });
		applyHomepageDraftCacheHeaders(edit, true); // pragma: allowlist secret
		assert.equal(edit.get('Cache-Control'), 'private, no-store');
		const pub = new Headers({ 'Cache-Control': 'public, max-age=0' });
		applyHomepageDraftCacheHeaders(pub, false); // pragma: allowlist secret
		assert.equal(pub.get('Cache-Control'), 'public, max-age=0');
	});
});
