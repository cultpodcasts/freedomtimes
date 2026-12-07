# Social Images and Favicons

This document defines how Freedom Times generates social share images and favicon assets, and the metadata/tag practices we should follow.

## Goals

- Consistent social previews across X/Twitter, WhatsApp, Facebook, LinkedIn, Slack, etc.
- Predictable dimensions and typography.
- Keep generated social images under `600KB`.
- Keep favicon coverage complete (`.ico`, `.png`, `.svg`, Apple touch icon).

## Current image standards

- **Post social images:** two official cards from the generator script:
  - **Wide:** `1200x675` PNG, stored as **`seo.image`**. This is `twitter:image` and the first `og:image` (X and Bluesky).
  - **Square:** `1200x1200` PNG, laid out for the square (not a crop of the wide card), stored as **`data.seo_image_square`**. Emitted as a second `og:image` (with `og:image:width` / `height` 1200) so Reddit and WhatsApp can pick it. If the field is missing, the head falls back to the wide card only.
  See [Text safe area](#text-safe-area-square-crops) and [Wide and square cards](#wide-and-square-cards).
- **Homepage social image:** `1200x630` PNG (`web/public/social/homepage-og.png`).
- **Hard size target:** each generated social image should be `<= 600KB`.

## Metadata tags used

Tags are rendered in `web/src/layouts/Layout.astro`.

- Open Graph:
  - `og:site_name`
  - `og:type`
  - `og:title`
  - `og:description`
  - `og:url`
  - `og:image`
  - `og:image:secure_url`
  - `og:image:alt`
  - `og:image:width`
  - `og:image:height`
- Twitter/X:
  - `twitter:card`
  - `twitter:title`
  - `twitter:description`
  - `twitter:image`
  - `twitter:image:alt`

Notes:

- `og:image` values are absolute URLs at render time.
- On a post, `og:image:alt` / `twitter:image:alt` are the social title when the image is a social card. When `og:image` falls back to the hero, the alt is the hero's stored alt, not the social title and not the generic `"<title> featured image"` ([#132](https://github.com/cultpodcasts/freedomtimes/issues/132)).
- `og:image:width` and `og:image:height` are configurable per page via `Layout` props.
- Posts pass `ogImageWidth={1200}` and `ogImageHeight={675}`.


## Wide and square cards

Each post gets **two** official cards, generated together by `web/scripts/generate-social-images.ts` (and the offline preview script):

| Card | Size | Stored as | Used for |
|---|---|---|---|
| Wide | 1200×675 | `seo.image` (`/_emdash/api/media/file/<storageKey>`) | `twitter:image`, first `og:image`. X and Bluesky. |
| Square | 1200×1200, laid out for the square | `data.seo_image_square` (same path shape) | Second `og:image` (width/height 1200). Reddit, WhatsApp, iMessage. |

**EmDash SEO support:** `ContentSeo` / `ContentSeoInput` expose a single `image: string | null`. There is no second SEO image column in `_emdash_seo`, and a PUT of `seo.image_square` would be stripped or rejected. The square card is therefore a posts collection field, `seo_image_square`, defined in `web/.emdash/schema-migrations/2026-12-07-posts-seo-image-square.json`. **Do not apply that migration to production from this change.** Apply it on staging only, via EmDash MCP `schema_create_field` after a Turso backup (`AGENTS.md` §2–§3), the same way as other collection-field definitions.

Until the field exists, the generator still renders and uploads both PNGs, writes them to `.release/<slug>-social.png` and `.release/<slug>-social-square.png`, sets `seo.image` to the wide card, and retries the PUT without `seo_image_square` if validation rejects the unknown field (it logs a warning). The head then keeps the previous behaviour (wide only) until the field is applied and the post is regenerated.

`draft:push-staging` in freedomtimes-agents already calls this generator; once the web checkout includes this change, a normal push writes both cards. `web/scripts/promote-post-staging-to-production.mjs` remaps `seo.image` and `data.seo_image_square` when promoting (re-upload to production, never copy staging media ids).

`--render-only` writes both files (and the wide card's centred-crop preview) and stops before upload.

## Text safe area (square crops)

Reddit (r/cults), WhatsApp and iMessage crop the wide `1200x675` card to a **centred square thumbnail**. A headline that runs the full card width loses the start and end of every line (the 22–28 Nov 2026 weekly card showed exactly this on Reddit). The generator therefore lays out **all text** (headline, brand line, date) inside a centred square, so any centred square crop shows all of it.

How it works (`web/scripts/lib/og-card.ts` = layout maths, `og-card-render.ts` = Satori/Resvg rendering):

- **Safe area.** Default: the central `675x675` of the card (x 263..938), minus a 6% inner margin (about 41 px). Text boxes are laid out inside that inset region, anchored to the bottom with the existing 45 px clearance for X/Twitter's bottom title strip. Configure with `--safe-size <px>` (200..675) and `--safe-margin <ratio>` (0..0.3), or the env vars `SOCIAL_CARD_SAFE_SIZE` / `SOCIAL_CARD_SAFE_MARGIN`. Flags beat env.
- **Card headline.** The card headline is, in order: `--card-title "<text>"`, then the optional post field `social_card_title`, then the post title. Aim for a short card headline (about 3–6 words, e.g. "Vivarium Novum founder arrested"): short lines are set large and cover less of the photo. The headline is auto-fitted: it starts at 72 px and steps down to 36 px (and may drop up to 12 px to save a line), at most 5 lines. It **never truncates with an ellipsis** and never splits a word. If it cannot fit at 36 px the generator **fails with a clear error** asking for a shorter card headline.
- **Brand/date line.** `freedom times • freedomtimes.news • <date>` stays on one line when it fits at 22 px or larger; otherwise it is split into at most two lines.
- **Background focal point.** `--focal x,y` (fractions 0..1 or percentages, e.g. `0.42,0.2` or `42%,20%`), env `SOCIAL_CARD_FOCAL`, or the optional post field `social_card_focal` (same `"x,y"` string). The cover crop is centred on that point, then clamped to the image, so a face near the top of a tall photo stays near the top, above the text block. Default: centre. A source image the exact shape of the card (16:9) has no slack to move.
- **Legibility.** Each text line sits on the translucent white panel as before, over a darkening gradient scrim (transparent at the top, darkest at the bottom). Strength `--scrim <0..0.9>` or `SOCIAL_CARD_SCRIM`; default `0.3`; `0` turns it off.
- **Check (fails the run).** After layout the generator renders the text stack alone with opaque panels, measures its bounding box from the pixels and asserts it is inside the safe area. On failure it exits non-zero and nothing is uploaded. It writes the published square card as **`.release/<slug>-social-square.png`** (1200×1200, full layout) and still writes **`.release/<slug>-social-square-preview.png`** (a centred crop of the *wide* card) to check that the wide safe area holds.

Optional post fields `social_card_title` (string) and `social_card_focal` (string, `"x,y"`) are defined in `web/.emdash/schema-migrations/2026-12-07-posts-social-card-fields.json`. **The definition is not applied automatically.** Create the fields on staging via EmDash MCP `schema_create_field` after a Turso backup, as for [`SEO_STRUCTURED_DATA.md`](./SEO_STRUCTURED_DATA.md#applying-the-schema-staging-first). Until they exist the generator behaves as if they were empty and the CLI flags still work. Pipelines (for example `draft:push-staging`) can pass the flags through to the generator.

Render without touching EmDash (no upload, no PUT, no publish):

```powershell
cd web
# Fetches the post for its title/background/date, writes .release/<slug>-social.png and the square preview, then stops.
npx --yes dotenv-cli -e "..\.env.dev" -- tsx scripts/generate-social-images.ts <slug> --render-only --card-title "Vivarium Novum founder arrested" --focal 0.42,0.2

# Fully offline: local background file, no EmDash access (fonts still download from Google Fonts).
npx tsx scripts/render-social-card-preview.ts --title "Vivarium Novum founder arrested" --date 2026-12-07 --bg-file .\hero.jpg --focal 0.42,0.2 --out-dir .release --name my-card
```

## Post image generation

Script: `web/scripts/generate-social-images.ts`

What it does:

1. Fetches post data and featured image.
2. Composes social card with Satori + Resvg, text inside the safe area (see above), and fails if the measured text is not inside it.
3. Applies PNG optimization pass (palette/compression attempts).
4. Enforces hard limit (`<= 600KB`), failing if still above threshold.
5. Uploads media to EmDash.
6. Persists **`seo.image`** as the same-origin admin file path **`/_emdash/api/media/file/<storageKey>`** via **`seoImageFieldValueFromNormalizedRow`** (source of truth in this script). EmDash types **`ContentSeo.image`** as **`string | null` only** — objects are rejected by REST validation. A **bare media id** validates but leaves the **admin OG Image** widget empty. Do **not** store a raw **`storageKey`** without the `/_emdash/api/media/file/` prefix (after deduplicated uploads, the R2 key’s ULID can differ from **`media.id`**). Staging example that worked **23 Aug 2026**: `/_emdash/api/media/file/01M0QT8Y0RP9SEZSKVMHXBYEXQ.png`. The public site can still resolve older bare ids in **`resolveSocialImageSrc`** (Turso `media` lookup only, no HTTP fallback, [#195](https://github.com/cultpodcasts/freedomtimes/issues/195)); new writes must use the file path. Writes use **`PUT /_emdash/api/content/posts/:slug`** with a partial body (`seo` only once `social_image` is removed from schema). Agents attaching a pre-generated official card must **not** use MCP **`media_upload` `base64`** — put bytes with **`emdash media upload`** or **`POST /_emdash/api/media`** multipart, then set **`seo.image`** to that file path (see **`docs/CURSOR_EMDASH_MCP.md`** § Large media uploads).
7. For **published** posts, **`POST …/publish`** only if there is a **pending draft** (`draftRevisionId` set). If the PUT applied with no separate draft, publish is **skipped** (calling publish with nothing pending returns 500 in current EmDash).

8. After **`--all`** completes, **orphan cleanup**: deletes **`image/png`** media whose **`filename`** ends with **`-social.png`** and whose **`id`** is **not** referenced by any post (`seo.image`, featured image, etc.). Use **`--no-cleanup-media`** to skip deletion.

**`updatedAt`:** EmDash advances this timestamp on successful content writes. There is **no supported** REST/MCP flag to keep the old value.

**Remove the legacy “Social Image” field from the schema** (stops the empty field in admin; **irreversible**, drops column data — run after posts use **`seo.image`**):

```powershell
cd web
npx --yes dotenv-cli -e "..\.env.dev" -- tsx scripts/generate-social-images.ts --all --drop-social-image-field
```

That calls MCP **`schema_delete_field`** for **`posts.social_image`**, then skips `data.social_image` in PUTs for that run.

Run for one post (slug only; add `--render-only` to stop after rendering; uses `EMDASH_URL` / `EMDASH_STAGING_URL` and token from `..\.env.dev` or `~/.config/emdash/auth.json`):

```powershell
cd web
npx --yes dotenv-cli -e "..\.env.dev" -- tsx scripts/generate-social-images.ts building-the-cult-what-katie-simpsons-murder-reveals-about-coercive-control-group-dynamics-and-the-laws-that-should-have-saved-her
```

Regenerate **all draft and published** posts (upload + REST partial PUT + **`content_publish`** when published, unless `--no-publish`). Use after changing layout constants such as `SOCIAL_CLIENT_BOTTOM_TITLEBAR_RESERVE_PX`.

```powershell
cd web
npx --yes dotenv-cli -e "..\.env.dev" -- tsx scripts/generate-social-images.ts --all
```

Published-only (previous behaviour):

```powershell
tsx scripts/generate-social-images.ts --all --published-only
```

Example article title: *"Building the Cult": How the Law Failed Katie Simpson*. The headline stack is shifted up from the bottom by **`CONTENT_INSET_PX` + `SOCIAL_CLIENT_BOTTOM_TITLEBAR_RESERVE_PX`** in `web/scripts/generate-social-images.ts` so X/Twitter’s overlaid title bar is less likely to cover the last line; increase the reserve if a client still clips.

## Homepage social image

Source output:

- Final asset: `web/public/social/homepage-og.png`
- Working renderer: `web/scripts/render-homepage-og-preview.mjs`

Generate/regenerate:

```powershell
cd web
node scripts/render-homepage-og-preview.mjs
```

This script writes:

- `web/public/social/homepage-og.png` (used by homepage metadata)
- `web/public/social/homepage-og-preview.png` (local review artifact)

Homepage page binding:

- `web/src/pages/homepage.astro` uses:
  - `const socialImage = '/social/homepage-og.png';`

## Favicon generation

Script: `web/scripts/generate-favicons.mjs`

What it does:

- Fetches Playfair font.
- Renders branded glyph artwork.
- Outputs:
  - `web/public/favicon.ico` (multi-resolution)
  - `web/public/favicon.png`
  - `web/public/apple-touch-icon.png`

Run:

```powershell
cd web
node scripts/generate-favicons.mjs
```

## Required head links

In `Layout.astro`, keep:

```html
<link rel="icon" href="/favicon.ico" sizes="any" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
```

## Validation checklist (before deploy)

1. Build succeeds:

```powershell
cd web
npx --yes dotenv-cli -e "..\.env.dev" -- npm run build
```

2. Verify generated file sizes:
   - Post social images in `.release` are under `600KB`.
   - `web/public/social/homepage-og.png` looks correct.
   - For a weekly or any new post card: open `.release/<slug>-social-square-preview.png` and confirm the headline is whole, then re-test the Reddit/WhatsApp thumbnail.
3. Confirm metadata output on a target page:
   - `og:image`, `og:image:width`, `og:image:height`
   - `twitter:image` and `twitter:card`
4. Re-test in validators/debuggers:
   - X Card Validator
   - Facebook Sharing Debugger
   - WhatsApp share preview (actual app/device check)

## Reference practices

- Open Graph image baseline and tag guidance:
  - [Open Graph image size and best practices](https://doinwp.com/og-image-size-and-requirements/)
- Meta sharing docs:
  - [Meta Sharing Best Practices](https://developers.facebook.com/docs/sharing/best-practices)
  - [Meta Image docs](https://developers.facebook.com/docs/sharing/webmasters/images/)
- X Cards:
  - [X Summary Card with Large Image](https://developer.x.com/en/docs/x-for-websites/cards/overview/summary-card-with-large-image)

## Operational notes

- For any batch operation that mutates CMS-backed content (`social_image` rewrites), perform a recoverable backup of target DB first.
- Prefer staging regeneration/audit first, then production rollout.
