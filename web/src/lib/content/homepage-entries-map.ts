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

/**
 * Parse EmDash / SQLite timestamps. ISO strings (`2026-12-28T11:58:34.832Z`) and
 * SQLite's default (`2026-12-28 11:58:34`, treated as UTC) both compare correctly.
 */
export function parseHomepageTimestampMs(value: unknown): number {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const sqlite = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?$/.exec(trimmed);
  const parsed = Date.parse(sqlite ? `${sqlite[1]}T${sqlite[2]}${sqlite[3] ?? ''}Z` : trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function homepageEffectiveUpdatedAtMs(entry: HomepageEntry): number {
  return parseHomepageTimestampMs(entry.data.updatedAt ?? entry.data.updated_at);
}

function laterHomepageTimestamp(a: unknown, b: unknown): Date | null {
  const aMs = parseHomepageTimestampMs(a);
  const bMs = parseHomepageTimestampMs(b);
  if (aMs <= 0 && bMs <= 0) return null;
  return new Date(Math.max(aMs, bMs));
}

function parseHomepageJsonField(value: unknown): unknown {
  if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
    try {
      return normalizeLocalMediaValue(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (value && typeof value === 'object') return normalizeLocalMediaValue(value);
  return value;
}

const HOMEPAGE_REVISION_FIELDS = ['title', 'excerpt', 'subjects', 'featured_image'] as const;

/**
 * Overlay a draft revision onto homepage card fields. Keeps the row `status`
 * so the Draft badge stays on. Does not copy the article body.
 */
export function overlayHomepageDraftRevision(
  entry: HomepageEntry,
  revision: Record<string, unknown> | null,
  revisionCreatedAt: unknown,
): HomepageEntry {
  const data = { ...entry.data };
  // Keep the stored ec_posts.slug for card links. EmDash 1.8 copies a staged
  // `_slug` onto the row only at publish; Edit-mode getEmDashEntry resolves
  // `c.slug` or `c.id`, not the staged slug.
  const slug = typeof data.slug === 'string' && data.slug.length > 0 ? data.slug : entry.slug;
  if (revision) {
    for (const field of HOMEPAGE_REVISION_FIELDS) {
      if (field in revision) data[field] = parseHomepageJsonField(revision[field]);
    }
  }
  data.slug = slug;
  const effective = laterHomepageTimestamp(data.updatedAt ?? data.updated_at, revisionCreatedAt);
  if (effective) data.updatedAt = effective;
  const status = typeof data.status === 'string' ? data.status : entry.status;
  return status ? { id: slug || entry.id, slug, status, data } : { id: slug || entry.id, slug, data };
}

/** Map a draft light-query row, overlaying extracted revision card fields when present. */
export function mapHomepageDraftRow(row: Record<string, unknown>): HomepageEntry {
  const baseRow: Record<string, unknown> = {};
  for (const col of HOMEPAGE_POST_COLUMNS) {
    if (col in row) baseRow[col] = row[col];
  }
  const entry = mapHomepageRow(baseRow);
  const revision: Record<string, unknown> = {};
  let hasRevisionField = false; // pragma: allowlist secret
  for (const field of HOMEPAGE_REVISION_FIELDS) {
    const typeKey = `revision_${field}_type`;
    const valueKey = `revision_${field}`;
    if (row[typeKey] != null) {
      revision[field] = row[valueKey];
      hasRevisionField = true; // pragma: allowlist secret
    }
  }
  if (!hasRevisionField && row.revision_created_at == null) return entry;
  return overlayHomepageDraftRevision(entry, hasRevisionField ? revision : null, row.revision_created_at);
}

function homepageEntryKey(entry: HomepageEntry): string {
  return entry.slug || entry.id;
}

/**
 * Edit-mode homepage order: unpublished drafts first (newest effective
 * `updated_at`, including the current revision's `created_at`),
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
    const delta = homepageEffectiveUpdatedAtMs(b) - homepageEffectiveUpdatedAtMs(a);
    if (delta !== 0) return delta;
    return homepageEntryKey(b).localeCompare(homepageEntryKey(a));
  });
  const seen = new Set(draftOnly.map(homepageEntryKey));
  const rest = published.filter((entry) => !seen.has(homepageEntryKey(entry)) && !isHomepageDraftEntry(entry));
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : draftOnly.length + rest.length;
  return [...draftOnly, ...rest].slice(0, cap);
}
