/**
 * Homepage list assembly with injected loaders, so tests can mock request
 * context and the database without importing EmDash.
 */
import { mergeHomepageDraftsAhead, type HomepageEntry } from './homepage-entries-map';

/** Cache-Control for a homepage that listed unpublished drafts. Matches EmDash edit/preview. */
export const HOMEPAGE_DRAFT_CACHE_CONTROL = 'private, no-store';

/** Draft-bearing homepage HTML must never be stored by a shared cache. */
export function applyHomepageDraftCacheHeaders(headers: Headers, editMode: boolean): void {
  if (editMode) {
    headers.set('Cache-Control', HOMEPAGE_DRAFT_CACHE_CONTROL);
  }
}

export type HomepageRequestContext = {
  editMode?: boolean;
  preview?: { collection?: string };
} | null | undefined;

export type HomepageLoadDeps = {
  getContext: () => HomepageRequestContext;
  loadPublishedLight: (limit: number) => Promise<HomepageEntry[]>;
  loadDraftsLight: (limit: number) => Promise<HomepageEntry[]>;
  loadPublishedCollection: (limit: number) => Promise<HomepageEntry[]>;
  loadDraftCollection: (limit: number) => Promise<HomepageEntry[]>;
  overlayDraftCollection?: (entries: HomepageEntry[]) => Promise<HomepageEntry[]>;
  assertReady: (options?: { fresh?: boolean }) => Promise<void>;
  rethrowLookupFailure: (error: unknown) => Promise<never>;
};

export async function loadHomepageEntriesCore(
  limit: number,
  deps: HomepageLoadDeps,
): Promise<HomepageEntry[]> {
  const ctx = deps.getContext();
  const editMode = Boolean(ctx?.editMode);
  const needsPublishedDraftOverlays = editMode || ctx?.preview?.collection === 'posts';
  let entries: HomepageEntry[] | null = null;
  if (!needsPublishedDraftOverlays) {
    try {
      entries = await deps.loadPublishedLight(limit);
    } catch (error) {
      console.warn('[ft-homepage] light posts query failed; falling back to getEmDashCollection', error);
      await deps.assertReady({ fresh: true }); // pragma: allowlist secret
    }
  }
  if (entries === null) {
    entries = await deps.loadPublishedCollection(limit);
  }
  if (editMode) {
    let drafts: HomepageEntry[];
    try {
      drafts = await deps.loadDraftsLight(limit);
    } catch (error) {
      console.warn('[ft-homepage] light draft posts query failed; falling back to getEmDashCollection', error);
      await deps.assertReady({ fresh: true }); // pragma: allowlist secret
      try {
        drafts = await deps.loadDraftCollection(limit);
        if (deps.overlayDraftCollection) {
          drafts = await deps.overlayDraftCollection(drafts);
        }
      } catch (fallbackError) {
        await deps.rethrowLookupFailure(fallbackError);
        throw fallbackError;
      }
    }
    entries = mergeHomepageDraftsAhead(drafts, entries, limit);
  }
  if (entries.length === 0) await deps.assertReady();
  return entries;
}
