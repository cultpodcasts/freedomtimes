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
 * that filter, so Edit mode also loads unpublished drafts (light columns,
 * `deleted_at IS NULL`) and places them ahead of the published list.
 * Preview tokens stay item-scoped: they do not list other drafts.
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
  HOMEPAGE_POST_COLUMNS,
  mapHomepageRow,
  mergeHomepageDraftsAhead,
  type HomepageEntry,
} from './homepage-entries-map';

export type { HomepageEntry };

/**
 * Show all published posts (newest first). A hard cap of 12 was dropping older features
 * (PBCC, Ahmadi, intro) once weekly roundups filled the slot.
 */
export const HOMEPAGE_POST_LIMIT = 100;

/** Cache-Control for a homepage that listed unpublished drafts. Matches EmDash edit/preview. */
export const HOMEPAGE_DRAFT_CACHE_CONTROL = 'private, no-store';

/** Whether EmDash Edit mode is on for this request (cookie AND authenticated editor). */
export function homepageEditModeShowsDrafts(): boolean {
  return Boolean(getRequestContext()?.editMode);
}

/** Defense in depth: draft-bearing homepage HTML must never be stored by a shared cache. */
export function applyHomepageDraftCacheHeaders(headers: Headers): void {
  if (homepageEditModeShowsDrafts()) {
    headers.set('Cache-Control', HOMEPAGE_DRAFT_CACHE_CONTROL);
  }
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

async function loadHomepageDraftEntries(limit: number): Promise<HomepageEntry[]> {
  try {
    const db = await getDb();
    const cols = sql.join(HOMEPAGE_POST_COLUMNS.map((c) => sql.ref(c)));
    const result = await sql<Record<string, unknown>>`
      SELECT ${cols} FROM ${sql.ref('ec_posts')}
      WHERE deleted_at IS NULL AND status = ${'draft'}
      ORDER BY ${sql.ref('updated_at')} DESC, ${sql.ref('id')} DESC
      LIMIT ${limit}
    `.execute(db);
    return result.rows.map(mapHomepageRow);
  } catch (error) {
    console.warn('[ft-homepage] light draft posts query failed; falling back to getEmDashCollection', error);
    await assertContentStoreReady({ fresh: true }); // pragma: allowlist secret
    const collection = await getEmDashCollection('posts', {
      status: 'draft',
      limit,
      orderBy: { updated_at: 'desc' },
    });
    if (collection.error) {
      console.warn('[ft-homepage] draft collection load failed; homepage stays published-only', collection.error);
      return [];
    }
    return collection.entries as unknown as HomepageEntry[];
  }
}

/**
 * Published posts for the homepage, newest first. Same filter/order/limit as
 * `getEmDashCollection('posts', { status: 'published', limit, orderBy: { published_at: 'desc', updated_at: 'desc' } })`.
 *
 * When EmDash Edit mode is on, unpublished drafts are prepended (newest
 * `updated_at` first) so an editor can preview a new weekly in the lead slot.
 */
export async function loadHomepageEntries(limit = HOMEPAGE_POST_LIMIT): Promise<HomepageEntry[]> {
  const ctx = getRequestContext();
  const editMode = Boolean(ctx?.editMode);
  const needsPublishedDraftOverlays = editMode || ctx?.preview?.collection === 'posts';
  let entries: HomepageEntry[] | null = null;
  if (!needsPublishedDraftOverlays) {
    try {
      const db = await getDb();
      const cols = sql.join(HOMEPAGE_POST_COLUMNS.map((c) => sql.ref(c)));
      const result = await sql<Record<string, unknown>>`
        SELECT ${cols} FROM ${sql.ref('ec_posts')}
        WHERE deleted_at IS NULL AND status = ${'published'}
        ORDER BY ${sql.ref('published_at')} DESC, ${sql.ref('updated_at')} DESC, ${sql.ref('id')} DESC
        LIMIT ${limit}
      `.execute(db);
      entries = result.rows.map(mapHomepageRow);
    } catch (error) {
      console.warn('[ft-homepage] light posts query failed; falling back to getEmDashCollection', error);
      // A missing ec_posts or a dead database is a 503, not a fallback that EmDash would turn into
      // an empty 200 homepage (#128). A healthy store keeps the fallback.
      await assertContentStoreReady({ fresh: true }); // pragma: allowlist secret
    }
  }
  if (entries === null) {
    entries = await loadHomepagePublishedViaCollection(limit);
  }
  if (editMode) {
    const drafts = await loadHomepageDraftEntries(limit);
    entries = mergeHomepageDraftsAhead(drafts, entries, limit);
  }
  // A homepage with no posts means an empty or wrong database, never a real state of this site:
  // 503 so Google retries, not a 200 that lists nothing (#128). Edit mode may legitimately
  // list only drafts, which is not an empty store.
  if (entries.length === 0) await assertContentStoreReady();
  return entries;
}
