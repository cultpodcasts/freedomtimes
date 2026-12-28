/**
 * Homepage SQL that can run against Kysely or an in-memory SQLite test DB.
 * Kept free of `emdash` imports so behavioral tests can execute the real queries.
 */
import {
  HOMEPAGE_POST_COLUMNS,
  mapHomepageDraftRow,
  mapHomepageRow,
  type HomepageEntry,
} from './homepage-entries-map';

export type HomepageSqlExecutor = {
  execute(sql: string, args?: unknown[]): Promise<Record<string, unknown>[]>;
};

const PUBLISHED_COLUMNS = HOMEPAGE_POST_COLUMNS.join(', ');

/** SQLite/Turso: normalize ISO and `YYYY-MM-DD HH:MM:SS` before datetime compare. */
const NORMALIZED_TS = (expr: string) =>
  `datetime(substr(replace(replace(COALESCE(${expr}, ''), 'T', ' '), 'Z', ''), 1, 19))`;

export const HOMEPAGE_PUBLISHED_SQL = `
SELECT ${PUBLISHED_COLUMNS} FROM ec_posts
WHERE deleted_at IS NULL AND status = 'published'
ORDER BY published_at DESC, updated_at DESC, id DESC
LIMIT ?
`.trim();

/**
 * Unpublished drafts with card fields from the current draft revision.
 * json_extract keeps the article body out of the result set.
 * ORDER BY uses the later of the row updated_at and the revision created_at, before LIMIT.
 */
export const HOMEPAGE_DRAFT_SQL = `
SELECT
  p.id, p.slug, p.status, p.title, p.excerpt, p.subjects, p.featured_image,
  p.created_at, p.updated_at, p.published_at, p.draft_revision_id,
  r.created_at AS revision_created_at,
  json_type(r.data, '$.title') AS revision_title_type,
  json_extract(r.data, '$.title') AS revision_title,
  json_type(r.data, '$.excerpt') AS revision_excerpt_type,
  json_extract(r.data, '$.excerpt') AS revision_excerpt,
  json_type(r.data, '$.subjects') AS revision_subjects_type,
  json_extract(r.data, '$.subjects') AS revision_subjects,
  json_type(r.data, '$.featured_image') AS revision_featured_image_type,
  json_extract(r.data, '$.featured_image') AS revision_featured_image
FROM ec_posts AS p
LEFT JOIN revisions AS r ON r.id = p.draft_revision_id
WHERE p.deleted_at IS NULL AND p.status = 'draft'
ORDER BY
  CASE
    WHEN r.created_at IS NOT NULL
     AND ${NORMALIZED_TS('r.created_at')} > ${NORMALIZED_TS('p.updated_at')}
    THEN ${NORMALIZED_TS('r.created_at')}
    ELSE ${NORMALIZED_TS('p.updated_at')}
  END DESC,
  p.id DESC
LIMIT ?
`.trim();

/** Same narrow revision extracts as the light draft query, without LIMIT. */
export const HOMEPAGE_DRAFT_REVISION_META_SQL = `
SELECT
  p.id, p.slug, p.status, p.title, p.excerpt, p.subjects, p.featured_image,
  p.created_at, p.updated_at, p.published_at, p.draft_revision_id,
  r.created_at AS revision_created_at,
  json_type(r.data, '$.title') AS revision_title_type,
  json_extract(r.data, '$.title') AS revision_title,
  json_type(r.data, '$.excerpt') AS revision_excerpt_type,
  json_extract(r.data, '$.excerpt') AS revision_excerpt,
  json_type(r.data, '$.subjects') AS revision_subjects_type,
  json_extract(r.data, '$.subjects') AS revision_subjects,
  json_type(r.data, '$.featured_image') AS revision_featured_image_type,
  json_extract(r.data, '$.featured_image') AS revision_featured_image
FROM ec_posts AS p
LEFT JOIN revisions AS r ON r.id = p.draft_revision_id
WHERE p.deleted_at IS NULL AND p.status = 'draft'
`.trim();

export async function queryHomepagePublishedRows(
  db: HomepageSqlExecutor,
  limit: number,
): Promise<HomepageEntry[]> {
  const rows = await db.execute(HOMEPAGE_PUBLISHED_SQL, [limit]);
  return rows.map(mapHomepageRow);
}

export async function queryHomepageDraftRows(
  db: HomepageSqlExecutor,
  limit: number,
): Promise<HomepageEntry[]> {
  const rows = await db.execute(HOMEPAGE_DRAFT_SQL, [limit]);
  return rows.map(mapHomepageDraftRow);
}

/** After a collection fallback, overlay revision card fields and effective updated time. */
export async function overlayHomepageDraftCollectionEntries(
  db: HomepageSqlExecutor,
  entries: HomepageEntry[],
): Promise<HomepageEntry[]> {
  if (entries.length === 0) return entries;
  const rows = await db.execute(HOMEPAGE_DRAFT_REVISION_META_SQL);
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (typeof row.id === 'string') byId.set(row.id, row);
  }
  return entries.map((entry) => {
    const dbId = typeof entry.data.id === 'string' ? entry.data.id : '';
    const row = dbId ? byId.get(dbId) : undefined;
    if (!row) return entry;
    const mapped = mapHomepageDraftRow(row);
    return {
      ...mapped,
      data: { ...mapped.data, id: dbId },
    };
  });
}
