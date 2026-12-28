/**
 * Lightweight homepage post list.
 *
 * `getEmDashCollection('posts', …)` runs `SELECT *` (plus byline/taxonomy JSON
 * hydration) on `ec_posts`, which pulls every post's full Portable Text body —
 * ~1.6 MB of JSON for ~32 posts on production — only for the homepage to read
 * slug, title, excerpt, subjects, featured image and dates.
 *
 * This module selects just those columns with the same WHERE / ORDER BY / LIMIT
 * semantics as EmDash's collection loader (emdash 1.4.x–1.8.x `loader.ts`):
 *   WHERE deleted_at IS NULL AND status = 'published'
 *   ORDER BY published_at DESC, updated_at DESC, id DESC
 * and maps rows to the same `{ id, slug, data }` shape the loader returns
 * (dates as `Date`, JSON columns parsed, local media values normalised), so
 * the homepage's existing entry → Story mapping is unchanged.
 *
 * Edit mode / preview requests (editors seeing draft revisions of published
 * posts) keep using `getEmDashCollection` with `status: 'published'`, which
 * overlays draft revisions. Brand-new `status = 'draft'` posts are excluded by
 * that filter, so Edit mode also loads unpublished drafts (light columns plus
 * json_extract of the current draft revision, `deleted_at IS NULL`) and places
 * them ahead of the published list. Preview tokens stay item-scoped: they do
 * not list other drafts.
 *
 * Any failure of the light query (logged, never thrown) on a healthy content
 * store falls back to `getEmDashCollection`. An unmigrated, empty or
 * unreachable store throws `ContentStoreUnavailableError` instead (503, #128).
 */
import { getEmDashCollection, getRequestContext } from 'emdash';
import { getDb } from 'emdash/runtime';
import { sql } from 'kysely';

import { rethrowLookupFailure } from '../content-store-guard';
import { assertContentStoreReady } from '../content-store-guard-db';
import {
  applyHomepageDraftCacheHeaders as applyHomepageDraftCacheHeadersForMode,
  HOMEPAGE_DRAFT_CACHE_CONTROL,
  loadHomepageEntriesCore,
} from './homepage-entries-core';
import { mapHomepageRow, type HomepageEntry } from './homepage-entries-map';
import {
  overlayHomepageDraftCollectionEntries,
  queryHomepageDraftRows,
  type HomepageSqlExecutor,
} from './homepage-entries-sql';

export { HOMEPAGE_DRAFT_CACHE_CONTROL };

export type { HomepageEntry };

/**
 * Show all published posts (newest first). A hard cap of 12 was dropping older features
 * (PBCC, Ahmadi, intro) once weekly roundups filled the slot.
 */
export const HOMEPAGE_POST_LIMIT = 100;

/** Whether EmDash Edit mode is on for this request (cookie AND authenticated editor). */
export function homepageEditModeShowsDrafts(): boolean {
  return Boolean(getRequestContext()?.editMode);
}

/** Defense in depth: draft-bearing homepage HTML must never be stored by a shared cache. */
export function applyHomepageDraftCacheHeaders(headers: Headers): void {
  applyHomepageDraftCacheHeadersForMode(headers, homepageEditModeShowsDrafts());
}

async function executeBoundSql(query: string, args: unknown[]): Promise<Record<string, unknown>[]> {
  const db = await getDb();
  if (args.length === 0) {
    const result = await sql<Record<string, unknown>>`${sql.raw(query)}`.execute(db);
    return result.rows;
  }
  if (args.length === 1 && typeof args[0] === 'number') {
    const withoutLimit = query.replace(/\sLIMIT \?\s*$/i, '');
    const result = await sql<Record<string, unknown>>`${sql.raw(withoutLimit)} LIMIT ${args[0]}`.execute(db);
    return result.rows;
  }
  throw new Error('homepage SQL executor only binds a single LIMIT argument');
}

async function homepageSql(): Promise<HomepageSqlExecutor> {
  return { execute: executeBoundSql };
}

async function loadHomepagePublishedViaCollection(limit: number): Promise<HomepageEntry[]> {
  const collection = await getEmDashCollection('posts', {
    status: 'published',
    limit,
    orderBy: { published_at: 'desc', updated_at: 'desc' },
  });
  if (collection.error) await rethrowLookupFailure(collection.error, assertContentStoreReady);
  return collection.entries as unknown as HomepageEntry[];
}

async function loadHomepageDraftCollection(limit: number): Promise<HomepageEntry[]> {
  const collection = await getEmDashCollection('posts', {
    status: 'draft',
    limit,
    orderBy: { updated_at: 'desc' },
  });
  if (collection.error) await rethrowLookupFailure(collection.error, assertContentStoreReady);
  return collection.entries as unknown as HomepageEntry[];
}

/**
 * Published posts for the homepage, newest first. Same filter/order/limit as
 * `getEmDashCollection('posts', { status: 'published', limit, orderBy: { published_at: 'desc', updated_at: 'desc' } })`.
 *
 * When EmDash Edit mode is on, unpublished drafts are prepended (newest
 * effective updated time first) so an editor can preview a new weekly in the lead slot.
 */
export async function loadHomepageEntries(limit = HOMEPAGE_POST_LIMIT): Promise<HomepageEntry[]> {
  return loadHomepageEntriesCore(limit, {
    getContext: () => getRequestContext(),
    loadPublishedLight: async (n) => {
      const db = await getDb();
      const cols = sql.join(
        ['id', 'slug', 'status', 'title', 'excerpt', 'subjects', 'featured_image', 'created_at', 'updated_at', 'published_at'].map(
          (c) => sql.ref(c),
        ),
      );
      const result = await sql<Record<string, unknown>>`
        SELECT ${cols} FROM ${sql.ref('ec_posts')}
        WHERE deleted_at IS NULL AND status = ${'published'}
        ORDER BY ${sql.ref('published_at')} DESC, ${sql.ref('updated_at')} DESC, ${sql.ref('id')} DESC
        LIMIT ${n}
      `.execute(db);
      return result.rows.map(mapHomepageRow);
    },
    loadDraftsLight: async (n) => queryHomepageDraftRows(await homepageSql(), n),
    loadPublishedCollection: loadHomepagePublishedViaCollection,
    loadDraftCollection: loadHomepageDraftCollection,
    overlayDraftCollection: async (entries) => overlayHomepageDraftCollectionEntries(await homepageSql(), entries),
    assertReady: (options) => assertContentStoreReady(options),
    rethrowLookupFailure: (error) => rethrowLookupFailure(error, assertContentStoreReady),
  });
}
