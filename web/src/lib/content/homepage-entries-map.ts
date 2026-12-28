/**
 * Pure row → entry mapping for the lightweight homepage query
 * (see homepage-entries.ts). Kept free of `emdash` / `cloudflare:workers`
 * imports so it can be unit-tested with tsx.
 */
export type HomepageEntry = {
  id: string;
  slug: string;
  /** Present on `getEmDashCollection` entries; light-query rows put status on `data`. */
  status?: string;
  data: Record<string, unknown>;
};

/** Columns the homepage renders (no `content`, no byline/taxonomy hydration). */
export const HOMEPAGE_POST_COLUMNS = [
  'id',
  'slug',
  'status',
  'title',
  'excerpt',
  'subjects',
  'featured_image',
  'created_at',
  'updated_at',
  'published_at',
] as const;

const LOCAL_MEDIA_FILE_PREFIX = '/_emdash/api/media/file/';
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const DATE_COLUMNS: Record<string, string> = {
  created_at: 'createdAt',
  updated_at: 'updatedAt',
  published_at: 'publishedAt',
};
const SYSTEM_PASSTHROUGH: Record<string, string> = { id: 'id', status: 'status' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Mirror of emdash loader `normalizeLocalMediaValue` (1.3.x). */
export function normalizeLocalMediaValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeLocalMediaValue);
  if (!isRecord(value)) return value;
  const normalized: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) normalized[key] = normalizeLocalMediaValue(child);
  if (normalized.provider === 'local' && typeof normalized.src === 'string' && normalized.src.length > 0) {
    const src = normalized.src;
    if (src.startsWith(LOCAL_MEDIA_FILE_PREFIX)) {
      const id = src.slice(LOCAL_MEDIA_FILE_PREFIX.length);
      if (!normalized.id && id) normalized.id = id;
    } else if (!src.startsWith('/') && !URL_SCHEME_PATTERN.test(src)) {
      if (!normalized.id) normalized.id = src;
      normalized.src = `${LOCAL_MEDIA_FILE_PREFIX}${src}`;
    }
  }
  return normalized;
}

/** Map one narrow `ec_posts` row to the loader's entry shape (subset of `mapRowToData`). */
export function mapHomepageRow(row: Record<string, unknown>): HomepageEntry {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key in DATE_COLUMNS) {
      data[DATE_COLUMNS[key]] = typeof value === 'string' ? new Date(value) : null;
      continue;
    }
    if (key in SYSTEM_PASSTHROUGH) {
      data[SYSTEM_PASSTHROUGH[key]] = value;
      continue;
    }
    if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
      try {
        data[key] = normalizeLocalMediaValue(JSON.parse(value));
      } catch {
        data[key] = value;
      }
      continue;
    }
    data[key] = value;
  }
  const slug = typeof row.slug === 'string' ? row.slug : '';
  const id = slug || (typeof row.id === 'string' ? row.id : '');
  const status = typeof data.status === 'string' ? data.status : undefined;
  return status ? { id, slug, status, data } : { id, slug, data };
}

/** Live row status: light-query `data.status`, else the collection entry's top-level status. */
export function homepageEntryStatus(entry: HomepageEntry): string {
  if (typeof entry.data.status === 'string' && entry.data.status.length > 0) {
    return entry.data.status;
  }
  return typeof entry.status === 'string' ? entry.status : '';
}

/** Unpublished `status = 'draft'` rows only. Published posts with a draft revision stay published. */
export function isHomepageDraftEntry(entry: HomepageEntry): boolean {
  return homepageEntryStatus(entry) === 'draft';
}

function homepageUpdatedAtMs(entry: HomepageEntry): number {
  const value = entry.data.updatedAt ?? entry.data.updated_at;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return 0;
}

function homepageEntryKey(entry: HomepageEntry): string {
  return entry.slug || entry.id;
}

/**
 * Edit-mode homepage order: unpublished drafts first (newest `updated_at`),
 * then the published list in its existing order. Drafts win on slug collision.
 * Trashed rows must already have been excluded by the loader (`deleted_at IS NULL`).
 */
export function mergeHomepageDraftsAhead(
  drafts: HomepageEntry[],
  published: HomepageEntry[],
  limit: number,
): HomepageEntry[] {
  const draftOnly = drafts.filter(isHomepageDraftEntry);
  draftOnly.sort((a, b) => {
    const delta = homepageUpdatedAtMs(b) - homepageUpdatedAtMs(a);
    if (delta !== 0) return delta;
    return homepageEntryKey(b).localeCompare(homepageEntryKey(a));
  });
  const seen = new Set(draftOnly.map(homepageEntryKey));
  const rest = published.filter((entry) => !seen.has(homepageEntryKey(entry)) && !isHomepageDraftEntry(entry));
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : draftOnly.length + rest.length;
  return [...draftOnly, ...rest].slice(0, cap);
}
