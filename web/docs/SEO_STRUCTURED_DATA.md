# SEO: meta, structured data, weekly-summary navigation, sitemaps

Code: `web/src/lib/seo/article-seo.ts`, `web/src/lib/sitemap-resilience.ts`,
`web/src/lib/site-sitemap.ts`, `web/src/lib/site-sitemap-db.ts`,
`web/src/components/EmDashContentView.astro`,
`web/src/middleware.ts`. Tests: `npm run test:article-seo`, `npm run test:sitemap-resilience`,
`npm run test:site-sitemap` (all also run in `npm run build`); built-Worker checks in
`npm run test:worker-routes`.

## Meta (posts and pages)

| Output | Source | Fallback (previous behaviour) |
|---|---|---|
| `<title>` | `seo.title` | entry title |
| `og:title` / `twitter:title` | `social_title`, then `seo.title` | entry title (no date suffix any more) |
| meta / og / twitter description | `seo.description` | first excerpt paragraph |
| canonical | `seo.canonical` (http(s) or `/path`) | own URL: `/posts/<slug>` or `/<slug>` for `pages` (`contentCanonicalPath`) |
| robots | `seo.noIndex` → `noindex,nofollow` | `index,follow,max-image-preview:large` |

### Hero image (posts and pages)

`resolveHeroImage` (`web/src/lib/content/heroImage.ts`) picks the hero once and reads its `src` and
alt from the same field: `featured_image` when it has a file, otherwise `cover_image` when it has
one. A featured image with alt but no file does not count, so the cover (and its alt) is used.

Hero `<img>` alt order: the alt stored on the rendered image (`featured_image.alt` or
`cover_image.alt`), then the legacy flat string for that field (`featured_image_alt` /
`cover_image_alt`), then the other field's legacy string, then `"<title> featured image"`. Empty or
whitespace-only alt counts as unset.

The stored alt is a snapshot. In EmDash 1.3.1 the admin picker copies the media library item's alt
onto the post's image value when the image is chosen. On save, EmDash fills an empty alt from the
media item only when it also has to look up other metadata (dimensions, storage key, file info or
placeholder). Editing alt in the media library does **not** change a non-empty snapshot on the post —
set the alt on the post's image field, or re-pick the image. When the snapshot is empty, the reader
looks up `media.alt` by the rendered field's media id (Turso only, capped by `timedRenderLookup`
and the page's shared render budget; no HTTP fallback, see
[#195](https://github.com/cultpodcasts/freedomtimes/issues/195) and
[EMDASH_MIDDLEWARE_AND_ROUTING.md](EMDASH_MIDDLEWARE_AND_ROUTING.md#anonymous-reader-page-cache-production-only))
and keeps the generic `"<title> featured image"` if that fails or times out
([#133](https://github.com/cultpodcasts/freedomtimes/issues/133)).

Hero caption comes from the same rendered field as the hero `src` / alt
([#135](https://github.com/cultpodcasts/freedomtimes/issues/135)).

`og:image:alt` / `twitter:image:alt` are the social title when the post has its own social image
(`seo.image` / `social_image`, the wide 1200×675 card). When a square card is stored on `seo_image_square`, the head also emits it as a second `og:image` (1200×1200) after the wide one; `twitter:image` stays the wide card. When the wide image is missing, `og:image` falls back to the hero, and
the alt is the hero's stored alt. The generic `"<title> featured image"` is not used; the social
title stays in that case
([#132](https://github.com/cultpodcasts/freedomtimes/issues/132)).

Test: `npm run test:hero-image-alt` (also in `npm test`). See
[#108](https://github.com/cultpodcasts/freedomtimes/issues/108).

## Structured data (posts only)

Every post emits `NewsArticle` and `BreadcrumbList` JSON-LD. Empty properties are omitted.
Discrete optional fields on `posts` (populated by the AI pipeline; empty = omitted):

| Field | Type | JSON-LD |
|---|---|---|
| `lede` | text | `description` (else meta description) |
| `coverage_start`, `coverage_end` | datetime | `temporalCoverage` `start/end`; weekly ordering |
| `people` | repeater {name*, url} | `mentions[]` Person |
| `organisations` | repeater {name*, type, url} | `about[]` Organization |
| `places` | repeater {name*} | `spatialCoverage[]` Place |
| `social_title` | string | og:title / twitter:title |

Existing data used: title, published/updated dates, byline, `seo.image` + featured image,
publisher (`/social/avatar-ft-400.png` logo), `subjects` (keywords).

### Applying the schema (staging first)

Definition: `web/.emdash/schema-migrations/2026-10-13-posts-structured-data-fields.json`
(also merged into `web/.emdash/seed.json`).

1. Back up staging Turso (AGENTS.md §2), e.g.
   `turso db create staging-rollback-<stamp> --from-db freedomtimes-emdash-staging --group freedomtimes-staging`.
2. For each field in the migration file call EmDash MCP `schema_create_field` on
   `freedomtimes-staging` with `collection: "posts"` and the field definition (AGENTS.md §3: MCP only).
3. `schema_get_collection {"slug":"posts"}` to verify. Production only when the operator asks.

The template tolerates the fields being absent, so code can deploy before or after the schema.

## Weekly summaries

Slug prefix `weekly-summary-`. Posts get previous/next links (`rel="prev"`/`rel="next"`) ordered by
`coverage_start`, else published date. There is no hub page: the homepage links every weekly summary,
and the retired `/weekly-summaries` URL 301s to `/`.

## Redirects (301)

`/posts/<slug>/` → `/posts/<slug>`; `/weekly-summaries` and `/weekly-summaries/` → `/`;
`/posts/{about-us,contact-us,privacy-policy,submit-a-tip}` → `/<slug>`.

## Sitemaps

| Sitemap | Lists | Built by |
|---|---|---|
| `/sitemap.xml` | index: `/sitemap-posts(-n).xml`, plus `/sitemap-site-pages.xml` on the public site | EmDash; the middleware adds the site-pages entry |
| `/sitemap-posts(-n).xml` | every indexable post at `/posts/<slug>` | EmDash (`posts` is the only collection with SEO + a URL pattern) |
| `/sitemap-site-pages.xml` | `/`, `/about-us`, `/contact-us`, `/privacy-policy`, `/terms-conditions`, `/editorial-standards`, `/authors/he-who-shant-be-named`, each indexable `/subjects/<slug>`. `/search` is not listed. | middleware (`site-sitemap.ts`, #34) |

`/sitemap-site-pages.xml` uses the same row rule as EmDash's sitemaps: published, not deleted,
non-empty slug, not `seo_no_index`; drafts and unpublished items are never listed. Pages are
limited to `SITEMAP_PAGE_SLUGS` (about, contact, privacy, terms). `/terms-conditions` is listed here but is not linked from the footer (owner decision, #221: the footer link was dropped because Google News does not require a T&Cs page). The code-backed `/editorial-standards` and `/authors/he-who-shant-be-named` pages (#221) are listed without `lastmod`; the author page only while there is at least one indexable published post. A row whose SEO canonical points
elsewhere is left out, so every `<loc>` equals the page's `<link rel="canonical">`. `lastmod`:
the row's `updated_at`. `/` uses the newest update over published, non-deleted posts, the
set the homepage lists (`loadHomepageEntries()`, noindex posts included), so it moves when `/`
changes. The `archives` collection and its `/archives` routes were removed, so no archive URL is listed (old URLs answer 410 Gone on the public site, see `src/lib/removed-routes.ts`). Each
`/subjects/<slug>` is listed when at least one post on that page is indexable, and its
`lastmod` is the newest update among the posts listed there. Those URLs come from an extra
published-post read in `site-sitemap-db.ts` (`loadPublishedSubjectRows()`), which pages
through every published post and does not stop at a fixed cap. `/search` is a reader page
and is absent from this sitemap.

```mermaid
flowchart LR
  R["GET /sitemap-site-pages.xml"] --> L{"site locked?"}
  L -- "yes (staging)" --> E["EmDash 404 (unchanged)"]
  L -- "no (production)" --> W["serveSitemapResiliently"]
  W -- "fresh cache" --> C["200 cached"]
  W -- "miss" --> G["site-sitemap-db.ts: pages, homepage lastmod, plus every published post for /subjects"]
  G -- "ok" --> S["200 + store"]
  G -- "throw" --> F["last-known-good, else 503 + Retry-After"]
```

The database read runs in `src/middleware.ts`, never in `middleware.outer`; see
[EMDASH_MIDDLEWARE_AND_ROUTING.md](EMDASH_MIDDLEWARE_AND_ROUTING.md) (Where database calls may run).

All three are edge-cached (15 min fresh, 7 days last-known-good). If generation fails (any
non-200 or throw) the last-known-good copy is served, else `503` + `Retry-After: 300`. These
paths never 404 on the public site. Header `X-FT-Sitemap: generated|cache|stale`.

Locked staging (`SITE_ACCESS_MODE` not `public`): unchanged. `/sitemap.xml` and
`/sitemap-posts.xml` pass through EmDash uncached (`private, no-store`), the index does not list
`/sitemap-site-pages.xml`, and that path is EmDash's 404. Who can fetch sitemaps is unchanged.

## Author page and publisher name (#221)

Posts show the byline as a link (`rel="author"`) to `/authors/he-who-shant-be-named`, and post `NewsArticle` JSON-LD sets `author.url` to that page. The author page carries `ProfilePage` + `Person` JSON-LD and lists the published, indexable posts. `publisher.name` in `NewsArticle` JSON-LD and `og:site_name` use `SITE_PUBLISHER_NAME` ("Freedom Times"); the visible logotype `SITE_DISPLAY_NAME` stays lowercase. Published and Updated dates on articles show the UK date and time inside `<time datetime>`. A value stored as a bare date or at exactly midnight UTC (e.g. `2026-04-30T00:00:00.000Z`) is treated as date-only: the date is shown without a time, and `datetime` holds the date alone.
