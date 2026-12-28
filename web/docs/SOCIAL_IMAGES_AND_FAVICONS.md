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
  See [Wide and square cards](#wide-and-square-cards) and [Text layout](#text-layout).
- **Homepage social image:** `1200x630` PNG (`web/public/social/homepage-og.png`).
- **Size:** the generator and the preview script write a card only when it is at most `600KB` (600 x 1024 bytes). A card that cannot get there is an error and no file is left.
- **Hard limit:** `seo.image` and `seo_image_square` must be under **1,000,000 bytes** (Bluesky drops the card image otherwise). Publish scripts check this; see [CONTENT_PROMOTION_RUNBOOK.md](../CONTENT_PROMOTION_RUNBOOK.md#hard-rule-social-images-under-1000000-bytes-258).
- **How cards are shrunk:** a render over the target is re-encoded as a **palette PNG** (256 colours, stepping down only as far as 48 if needed). No JPEG re-compression of the finished card. Do not shrink an official card any other way, and do not upload a raw render.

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

`--render-only` writes both files and stops before upload.

## Text layout

The **default** wide card uses the **classic full-width text layout** from `main` (`wrapTitle` + `buildClassicTextStack`). Switch the wide card with `--mode` (or env `SOCIAL_CARD_MODE`) when you want the headline and footer to survive Reddit's centred 1:1 crop. The square card always uses its own independent wrap.

`--list-modes` on `generate-social-images.ts` or `render-social-card-preview.ts` prints the catalogue. Default mode: **`classic`**. `--help` on either script prints its full usage plus the catalogue. `--preview-crop` writes the centred 1:1 crop (`<name>-social-crop.png`) on `render-social-card-preview.ts`, and `.release/<slug>-social-crop.png` on `generate-social-images.ts` together with `--render-only` (without `--render-only` the generator rejects it). The crop is the `--safe-size` square (default 675×675). When the square card cannot fit the headline, `render-social-card-preview.ts` still writes the wide card and crop but exits 1, as before; `--allow-square-skip` makes it exit 0.

| Mode | Wide 16:9 layout | Use when |
|---|---|---|
| `classic` (default) | Full width, 60 px insets, 72 px headline, up to 4 lines. Long titles may end with `...`. | Current published cards; X/Bluesky 16:9. |
| `safe-compact` | Headline **and** one-line footer inside the centred 675×675 square (`computeSafeArea`, ~6% inner margin, ~593 px text width). Playfair about 36–42 px, typically 3 lines. Never ellipsizes. | Reddit/WhatsApp centre crop, with more of the photo left open. |
| `safe-large` | Same safe square. Larger Playfair about 48–56 px, up to 5 lines. Never ellipsizes. | Stronger type in small thumbnails. |

Safe modes shrink type or add a line rather than truncating. Phrase wrap keeps pairs such as `16 years` together and prefers breaks after `,` / `:`. The footer (`freedom times • freedomtimes.news • <date>`) stays on **one line** inside the safe square. The stack is anchored above the same bottom reserve used for X's title strip (`DEFAULT_BOTTOM_RESERVE_PX`, 45 px). <!-- pragma: allowlist secret -->

`--safe-size` / `--safe-margin` (or `SOCIAL_CARD_SAFE_SIZE` / `SOCIAL_CARD_SAFE_MARGIN`) adjust the safe square in the safe modes. Classic ignores them.

- **Canvas.** Wide: `1200×675`. Square: `1200×1200`. Both use the same visual style (translucent white panels, Playfair Display 900 with Noto Sans fallback, bottom-anchored stack). On the square card the photo fills the space above the text; the type is not laid out to reveal the photo under the words.
- **Classic wide type.** 60 px side margins (max text width 1080 px). Headline at 72 px, footer at 32 px. `wrapTitle` fills up to 4 lines at about 28 characters each, matching `main`. A title that still overflows gets a word-boundary ellipsis on the last line (the same as `main`).
- **Square type.** Same 60 px insets and bottom anchor, but the title is wrapped independently (`fitSquareTitle`) at the largest size in 100–130 px that fits in at most 4 lines in the lower ~55% of the card. Wraps are balanced and avoid a one-word line when the word count allows. The footer is scaled to 40–44 px. The square card does not reuse the wide card's line breaks. `--mode` does not change the square card.
- **Brand/date line.** Classic: `freedom times  •  freedomtimes.news  •  <date>`. Safe modes: `freedom times • freedomtimes.news • <date>` on one panel under the headline. <!-- pragma: allowlist secret -->
- **Card headline override.** `--card-title "<text>"`, then the optional post field `social_card_title`, then the post title.
- **Background focal point.** `--focal x,y` (fractions 0..1 or percentages, e.g. `0.42,0.2` or `42%,20%`), env `SOCIAL_CARD_FOCAL`, or the optional post field `social_card_focal`. This only moves the **photo crop**; it does not change the text layout. Default: centre. A source image the exact shape of the canvas has no slack to move.

Optional post fields `social_card_title` (string) and `social_card_focal` (string, `"x,y"`) are defined in `web/.emdash/schema-migrations/2026-12-07-posts-social-card-fields.json`. **The definition is not applied automatically.** Create the fields on staging via EmDash MCP `schema_create_field` after a Turso backup, as for [`SEO_STRUCTURED_DATA.md`](./SEO_STRUCTURED_DATA.md#applying-the-schema-staging-first). Until they exist the generator behaves as if they were empty and the CLI flags still work. Pipelines (for example `draft:push-staging`) can pass the flags through to the generator.

Render without touching EmDash (no upload, no PUT, no publish):

```powershell
cd web
# Fetches the post for its title/background/date, writes .release/<slug>-social.png and .release/<slug>-social-square.png, then stops.
npx --yes dotenv-cli -e "..\.env.dev" -- tsx scripts/generate-social-images.ts <slug> --render-only --card-title "Vivarium Novum founder arrested" --focal 0.42,0.2

# Fully offline: local background file, no EmDash access (fonts still download from Google Fonts).
npx tsx scripts/render-social-card-preview.ts --title "Vivarium Novum founder arrested" --date 2026-12-07 --bg-file .\hero.jpg --focal 0.42,0.2 --out-dir .release --name my-card

# Compare safe-area modes and write the Reddit-style centre crop next to the 1200×675 card.
npx tsx scripts/render-social-card-preview.ts --list-modes
npx tsx scripts/render-social-card-preview.ts --title "Chris Brain jailed 16 years, Vivarium Novum leaders held: Europe cult news" --date 2026-12-20 --bg-file .\hero.jpg --mode safe-compact --preview-crop --out-dir .release --name weekly-compact
npx tsx scripts/render-social-card-preview.ts --title "Chris Brain jailed 16 years, Vivarium Novum leaders held: Europe cult news" --date 2026-12-20 --bg-file .\hero.jpg --mode safe-large --preview-crop --out-dir .release --name weekly-large
```

## Post image generation

Script: `web/scripts/generate-social-images.ts`

What it does:

1. Fetches post data and featured image.
2. Composes both social cards with Satori + Resvg. The wide card uses `--mode` (`classic` by default; `safe-compact` or `safe-large` to keep type inside the centre square). The square card keeps its independent wrap.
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
   - To check a 16:9 card against Reddit's centre crop, render with `--mode safe-compact` or `--mode safe-large` and `--preview-crop`, then open `.release/<name>-social-crop.png`.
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
