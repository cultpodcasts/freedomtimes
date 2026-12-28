# EmDash Content Promotion Runbook (Staging -> Production)

This runbook documents the repeatable process for getting verified staging content live on production.

## Contents

- [Turso backups before any mutating work](#turso-backups-before-any-mutating-work) — **where backups live**, naming, Worker-resolve rule
- [Verify after `turso db export`](#verify-after-turso-db-export) — **file exists + non-trivial size** before any promote mutate
- [Production backup verify (promote gate)](#production-backup-verify-promote-gate)
- [Step 0 before content promote](#0-step-0-verified-production-backup-mandatory)
- [HARD RULE — weekly promote: keep prior weeklies published](#hard-rule-14-sep-2026--weekly-promote-keep-prior-weeklies-published)
- [Archive entry operations](#41-archive-entry-operations-add-take-down-remove-backfill) — add, take down, remove, backfill, missing PDF
- [Archives metadata model](#411-archives-metadata-model-169) — checksum, file size, edition, source attribution, publish states
- [Disaster recovery](#disaster-recovery) — **canonical:** sibling `freedomtimes-agents/docs/DISASTER_RECOVERY.md` (retarget Worker; do not overwrite named production)

## Scope

- Promote entries (for example `posts`, `pages`, `archives`) from staging to production.
- Verify items are truly published (not draft-only).
- Recover from admin "Collection not found" when schema/metadata drifted between environments (not legacy manifest cache — see §5).
- For `archives`, validate associated media assets are present in production before go-live.
- Prevent content corruption during promotion by using UTF-8-safe transfer and explicit staging-versus-production content checks.

## Staging Policy

- Staging is publish-only for `posts` and `pages` (no drafts workflow).
- Local staging deploy enforces `supports` as `["revisions","search"]` for `posts` and `pages` via `web/scripts/enforce-publish-only-collections.cjs` (step in full `deploy-staging-local.ps1` — see [DEPLOY.md](docs/DEPLOY.md#local-deploy-scripts)).

## Prerequisites

1. Node dependencies installed in `web/` (`npm install`).
2. EmDash API token for staging and production.
3. Collection schema parity between staging and production.
4. A **verified Worker-resolved** production EmDash backup exists (branch + local file + agents log). Do **not** assume `freedomtimes-emdash-production` is live.
5. The promotion path being used is scripted and UTF-8-safe. Do not use manual copy/paste or ad hoc terminal redirection for content payloads.

## Turso backups before any mutating work

**MUST BE CLEAR WHERE IT IS.** After every production EmDash backup, look here first. Production **outage / rollback** is not this file — sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../freedomtimes-agents/docs/DISASTER_RECOVERY.md)** (retarget Worker; do not overwrite named production).

| Artifact | Exact path pattern | Committed? |
|----------|-------------------|------------|
| **Canonical operator log** | `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` | **Yes — commit in freedomtimes-agents** |
| Staging log (when recorded) | `freedomtimes-agents/data/backups/staging-emdash-YYYYMMDD-HHMMSS.json` | Yes |
| Turso backup branch | `prod-rollback-YYYYMMDD-HHMMSS` | Turso only (THE production EmDash content backup — **always this name**, never `prod-work-embeds-…`. Older restore sources may be `prod-backup-*` (Sept to 31 Oct 2026).) |
| Local file | `freedomtimes/.release/backups/emdash-production-YYYYMMDD-HHMMSS.db` | No (gitignored binary) |
| Local metadata | `freedomtimes/.release/rollback-branches/YYYYMMDD-HHMMSS-prod-rollback-YYYYMMDD-HHMMSS.json` | No (gitignored; includes `sourceDatabase` = Worker-resolved live DB, `workerTursoHost`, `postCount`, `weeklySlugsSample`, `verification`) |

Do **not** commit tokens or `.db` files into freedomtimes-agents. After backup, **write + commit** the JSON log.

### Hard rule: back up the DB the production Worker actually uses

Resolve Worker `TURSO_DATABASE_URL` hostname → Turso database name. **Never** blindly assume `freedomtimes-emdash-production`.

Incident 2026-09-07: named `freedomtimes-emdash-production` was a **stale thin corpus** (15 July-capped posts) while the live Worker used `prod-work-embeds-20260729-183444` (23 posts). Restoring “named production” backups could not recover August/September. That work-embeds name is a **source**, not a backup. The next backup of whatever the Worker uses will be named `prod-rollback-<stamp>`.

Canonical command (Windows WSL Turso / Linux native):

```powershell
pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction
```

On Linux / a Cloud Agent box, native `turso` is the default; `-UseNativeTurso` is optional.
The script first reads `web/wrangler.jsonc` `env.production` and `env.staging`
`FT_CONTENT_BACKEND` (default `turso`, never hard-coded). If production is `d1`, it
exports the EMDASH D1 database with `wrangler d1 export --remote` to
`.release/backups/emdash-production-<stamp>.sql` instead of creating a Turso
`prod-rollback-*` branch. The list below is the Turso path (current ship state).

That script:

1. Fills a fixed allowlist of keys from `.env.dev`, only where the process value is empty (exported values always win): `TURSO_PRODUCTION_EMDASH_DB_URL`, `TURSO_PRODUCTION_EMDASH_DB_TOKEN`, `TURSO_PRODUCTION_EMDASH_DB_NAME`, `TF_VAR_TURSO_ORGANIZATION`, `TURSO_ORGANIZATION`, `TF_VAR_TURSO_DATABASE_GROUP_PRODUCTION`. It never loads the generic `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` pair (that would let a failed Worker resolve fall back to a static, possibly stale DB) or any other key. A missing `.env.dev` is not an error; the resolver reports missing values. Only key names are printed.
2. Resolves the live Worker Turso host (`web/scripts/resolve-production-worker-turso.mjs`) — **whatever** DB the Worker uses.
3. Confirms the resolved source DB with read-only `turso db show <name>` before any branch or export, and also under `-DryRun` (`[dry-run] source DB confirmed: <name>`). On failure it stops with "Could not confirm Turso database '<name>' exists (exit N)", the possible causes (CLI not logged in — WSL has its own `~/.turso` login — network, CLI org differs from the resolver org, org slug left on the name), the resolver's org, and the CLI output with token-like lines redacted.
4. Creates Turso branch `prod-rollback-YYYYMMDD-HHMMSS` **from that resolved name** (never named after the source).
5. Exports `.release/backups/emdash-production-YYYYMMDD-HHMMSS.db`.
6. **Verify** that export file exists and is a non-trivial size (see [Verify after `turso db export`](#verify-after-turso-db-export)). Export alone is not enough.
7. Verifies backup published slugs match live Worker inventory (FAIL if thin / missing weeklies).
8. Writes metadata under `.release/rollback-branches/`.
9. Writes the committed log under `../freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json`, including `liveProvenanceCheck` (`match` = source proven to be the live Worker's DB; `bootstrap` / `skipped` = not proven, #148) and `resolveSource` (schemaVersion 2, #154; field contract in freedomtimes-agents `data/backups/README.md`). <!-- pragma: allowlist secret -->

Local tests for steps 1 and 3 (no network, fake values, no CI): `pwsh -NoProfile -File ./scripts/test-backup-production-env-and-preflight.ps1`. The `.env` parser is shared with the deploy scripts in `scripts/lib/EnvFile.ps1`.

Then **commit the agents log** (operator/agent required step — do not skip):

```powershell
cd ..\freedomtimes-agents
git add data/backups/prod-emdash-YYYYMMDD-HHMMSS.json
git commit -m "Record production EmDash backup prod-emdash-YYYYMMDD-HHMMSS"
```

### Turso CLI in WSL

**Linux Cloud VM (not WSL):** native `turso` on PATH or `$HOME/.turso/turso`. Deploy scripts run `turso config set token` from `TURSO_PLATFORM_API_TOKEN`. Do not use `wsl`. Snapshot rollback JSON under `.release/rollback-branches/` may show Unix-epoch mtimes — that is **not** a fresh checkpoint ([CLOUD_AGENT_DEPLOY_ISSUES.md](docs/CLOUD_AGENT_DEPLOY_ISSUES.md) CA-16).

**Primary reference:** **[docs/CLI_PATHS_WINDOWS.md](../docs/CLI_PATHS_WINDOWS.md)** — Turso is WSL-only **on Windows**.

From **PowerShell** at repo root:

```powershell
wsl bash -lic "turso db list"
```

**Rule:** create a **recoverable backup** of the **specific Turso database** you are about to change **before** migrations, seeds, manual SQL, content promotion, or bulk CMS updates.

**Staging file export** (not the production Worker path):

```powershell
wsl bash -lc 'export PATH="$HOME/.turso:$PATH"; mkdir -p .release/backups; turso db export freedomtimes-emdash-staging --output-file ./.release/backups/emdash-staging-$(date +%Y%m%d-%H%M%S).db'
```

Record a staging log with `node web/scripts/write-emdash-backup-log.mjs` (`environment: staging`) and commit `data/backups/staging-emdash-*.json` in freedomtimes-agents.

Agents and operators should treat **scheduler** and **subscriptions** databases the same way whenever `web/scripts/apply-turso-sql.ts` or direct SQL is used against them.

### Verify (after `turso db export`)

**Export is not enough.** Confirm the backup file exists and is a recoverable size **before** any promote or content mutate. Do **not** promote until this verify passes.

If `turso auth whoami` fails: **STOP**, tell the operator, and wait — never bypass (**`AGENTS.md`** §7).

After export (scripted `backup-production-emdash.ps1` or a manual `turso db export`):

```bash
ls -lh .release/backups/emdash-production-<stamp>.db
```

- The file must exist.
- Size must be **non-zero / non-trivial**. Production EmDash exports are typically **multi-MB**. A missing, 0-byte, or kilobyte-scale file is a failed backup — do not promote.

Optional, when `sqlite3` is available:

```bash
sqlite3 .release/backups/emdash-production-<stamp>.db "PRAGMA integrity_check;"
```

Expect `ok`. Skip this command if `sqlite3` is not installed; the `ls -lh` size check is still required.

Illustrative naming only (a label suffix is optional; the scripted `emdash-production-YYYYMMDD-HHMMSS.db` stamp remains valid):

```text
.release/backups/emdash-production-<utc>-pre-weekly-<label>.db
```

Then run the inventory/slug promote gate below. Both the file-size verify and the inventory verify must pass.

### Production backup verify (promote gate)

```powershell
node web/scripts/verify-production-emdash-backup.mjs --backup-db .release/backups/emdash-production-YYYYMMDD-HHMMSS.db --from-worker --compare-staging
node web/scripts/verify-production-emdash-backup.mjs --check-metadata auto
```

`--compare-staging` (on by default in `backup-production-emdash.ps1`) needs a staging EmDash token: `EMDASH_STAGING_PAT` or `EMDASH_STAGING_TOKEN`, the same variables as below; the backup script also reads them from `.env.dev`. The full list of `.env.dev` keys a local backup needs is in `web/docs/DEPLOY.md` “Local backup credentials” ([#161](https://github.com/cultpodcasts/freedomtimes/issues/161)).

**FAIL (non-zero)** when:

- Any live published slug (`ec_posts` where `deleted_at IS NULL` and `status = published`) is missing from the backup.
- Backup post count is thinner than the live Worker inventory.
- Live weeklies that exist on staging/live are missing from the backup.

`--check-metadata auto` (the promote gate) also requires the backup's **source to be proven** to be the database the live production Worker reads ([`web/scripts/lib/backup-metadata-gate.mjs`](scripts/lib/backup-metadata-gate.mjs)): either `resolveSource` is the production Worker proxy (`wrangler-getPlatformProxy-production`), or `liveProvenanceCheck` is `match` (the sha256 of the backed-up Turso host equals `tursoHostSha256` from the public `https://freedomtimes.news/api/deploy-provenance.json`, [#148](https://github.com/cultpodcasts/freedomtimes/issues/148)). An env-fallback source whose live check was `skipped` or `bootstrap` is refused, even with `verification.pass`; the refusal names the rejected file and why.

**No production wrangler (AI agents; 14 Dec 2026).** Agents must not run production wrangler, so they make the backup with `-NoWorkerProxy`: the resolver skips `getPlatformProxy` and reads `TURSO_PRODUCTION_EMDASH_DB_URL`/`TOKEN` (process or `.env.dev`), the live provenance hash **must** match before any branch (a `bootstrap` outcome or `-SkipLiveProvenanceCheck` is refused), and `-SkipFileExport` verifies the new `prod-rollback-*` branch directly, so no database is exported or uploaded ([§ Backups are never public](docs/DEPLOY.md#backups-are-never-public)). Needs the Turso CLI login and the staging token, as before; no Cloudflare token, no wrangler, no new secret.

```powershell
pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy -UseNativeTurso -SkipFileExport
# or, backup + promote in one go:
pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction -NoWorkerProxy
```

`promote-post-staging-to-production.mjs` invokes `--check-metadata auto` and **refuses to proceed** on failure. Use the wrapper to refresh then promote:

```powershell
pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction
```

For **PR review** (EmDash version bumps, `content` / Portable Text refactors), use **`docs/PR_CHECKLIST_EMDASH_CONTENT.md`** — includes a **canary `content get`** to verify whether `data.content` is PT (`array`) or a legacy string.

For **English copy** that cites French media or institutions (glosses on *France Inter*, *France Info*, hoisting stakes in the lede), use **`web/docs/EDITORIAL_ENGLISH_GLOSSES.md`** — including the **canonical Portable Text pattern** for a **French `blockquote` + English `<details>`** translation fold (same section).

Self-hosted hall/video embed present in the editor but missing on the published article, or a body too large for Cursor `content_update`: **`web/docs/SELF_HOSTED_VIDEO_EMBEDS.md`**.

Set local env vars before running commands:

```powershell
$env:EMDASH_STAGING_URL = "https://staging.freedomtimes.news"
$env:EMDASH_PRODUCTION_URL = "https://freedomtimes.news"
$env:EMDASH_STAGING_TOKEN = "<staging-token>"
$env:EMDASH_PRODUCTION_TOKEN = "<production-token>"
```

## 0. Step 0: Verified production backup (mandatory)

Before any staging→production content promote:

```powershell
pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction
```

Or, separately:

```powershell
pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction
# commit ../freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json
node web/scripts/promote-post-staging-to-production.mjs posts <slug> --i-understand-production
```

Agents (no production wrangler): `pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy -UseNativeTurso -SkipFileExport`, or the wrapper, which takes that path by default off Windows or when `CI`/`CURSOR_AGENT` is set ([Production backup verify](#production-backup-verify-promote-gate)).

Promote **fails** without a verified metadata file newer than 24h (`verification.pass = true`) whose source is proven (Worker proxy or live provenance `match`). `--skip-backup-verify="<reason>"` (or `FT_SKIP_BACKUP_REASON`) is **emergency-only**, for when the backup itself cannot run: refused without a reason (10+ characters) and on GitHub Actions; promote prints a boxed EMERGENCY banner before and after the write and writes a skip record to `.release/rollback-branches/` (listed by later gate output); tell Jon. It is not the workaround for "agents can't run wrangler"; `-NoWorkerProxy` is. Also do not promote until the export-file **Verify** (`ls -lh` / non-trivial size) in [Verify after `turso db export`](#verify-after-turso-db-export) has passed.

## 1. Step 1: Prove Production Matches Staging Before Content Promotion

Schema changes are made on staging during development. By release time, staging schema should already be valid.

Step 1 is not just a field check. Step 1 is to prove that production matches staging in schema semantics and runtime visibility before promoting any content.

What must be true before content promotion begins:

1. The collection exists in production.
2. Field definitions match staging.
3. Collection-level metadata and behavior match staging, especially `source`, `supports`, labels, and other collection settings that affect runtime/editor behavior.
4. The collection appears in the production manifest.
5. The production admin collection route resolves.

If any of those fail, stop. Fix schema or manifest state first. Content promotion is not the step that should reveal schema drift.

This step also requires that a production rollback branch already exists. Never start migration into production without taking that checkpoint first.

Release rule: if a PR contains code or content promotion that depends on EmDash schema, do not close the PR and do not allow the `main` deployment until this parity check passes or the missing schema has been applied to production.

From the **repo root**, verify the collection exists and inspect it in both environments using **EmDash MCP** (not `npx emdash schema …` — see **`AGENTS.md`**). `cd web` first; token comes from the documented env PATs (`EMDASH_STAGING_PAT` / `EMDASH_PRODUCTION_PAT`, or `EMDASH_*_TOKEN` / `FREEDOMTIMES_PRODUCTION_EMDASH_PAT`) first, and from `~/.config/emdash/auth.json` only if that file exists. Missing `auth.json` is not an error when an env PAT is set.

```powershell
cd web
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL schema_list_collections '{}'
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_PRODUCTION_URL schema_list_collections '{}'

node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL schema_get_collection '{"slug":"archives"}'
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_PRODUCTION_URL schema_get_collection '{"slug":"archives"}'
```

Do not promote content until collection fields and collection metadata match.

Then verify runtime visibility in production:

1. `/_emdash/api/manifest` contains the collection.
2. `/_emdash/admin/content/<collection>` resolves.
3. If schema appears correct but the collection is missing from `/_emdash/api/manifest` or the admin route fails, compare `_emdash_collections` metadata (`supports`, `source`, labels) between staging and production before promoting content (see §5). EmDash **0.9+** builds the admin manifest from the live database on each request — there is no `emdash:manifest_cache` row to clear on current releases (`emdash@0.27.x`).

## 2. Confirm Staging Item Is Actually Published

Listing published entries is not enough when draft/live pointers were previously inconsistent.
Check both draft view and published view for each item:

```powershell
cd web
# Example: post slug "example-post" — MCP content_get (raw JSON / PT-safe)
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL content_get '{"collection":"posts","id":"example-post"}'
```

Expected outcome:

- `item.status` is `published` when the live version is published.
- Inspect `item.data` (including `data.content` as an array when storage is Portable Text).

If needed, publish explicitly via MCP:

```powershell
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL content_publish '{"collection":"posts","id":"example-post"}'
```

## 3. Promote Content to Production

### HARD RULE (14 Sep 2026) — weekly promote: keep prior weeklies published

When promoting a new Sunday weekly roundup:

0. **Public slug first (14 Dec 2026).** A weekly has an edition id `weekly-summary-{d}-{month}-{yyyy}` (files, first staging push) and a public slug `<groups>-cult-news-{d}-{month}-{yyyy}`. Rename staging to the public slug after Jon's proof, then promote that slug. `promote-post-staging-to-production.mjs` **refuses to create** a new production post at a `weekly-summary-…` slug (updates/re-promotes of production weeklies that already live at an edition-id slug, 8 Jun – 1 Nov 2026, are still allowed), and refuses to create a public-slug weekly when production already has that week at its edition id (rename that post instead; freedom-times-emdash-redirects). The guard runs before the backup gate, and the wrapper runs it (`--slug-guard-only`) before any backup. On the site a public slug counts as a weekly only with `coverage_start` and `coverage_end` set. The site treats both shapes as weeklies (prev/next links, `articleSection`): one rule in `shared/weekly-slug.mjs`.

1. **Backup** (Step 0) → **promote new slug** → **preserve `publishedAt`** → **GSC notify** the new post + homepage.
2. The **prior weekly stays published** for the homepage archive (ordered by `publishedAt`: new first, prior second).
3. **Do not** `content_unpublish` last Sunday’s weekly as part of promote.
4. **Do not** add a default EmDash **302** from prior weekly → new weekly. EmDash 302 / Turso `_emdash_redirects` is **only** for a **true slug move** (same edition renamed) — **never** as a routine last-Sunday→this-Sunday promote step.

Incident: unpublishing 6 Sep when promoting 13 Sep broke the homepage archive; Jon republished/renamed and restored `publishedAt` — never again. Sibling agents: [freedomtimes-agents/AGENTS.md](../../freedomtimes-agents/AGENTS.md) §12; [editions/weekly-summary-13-september-2026.md](../../freedomtimes-agents/docs/editions/weekly-summary-13-september-2026.md).

Recommended operational pattern:

1. Read source item from staging via **MCP `content_get`** (or the promote script below).
2. Create or update the same slug in production via **MCP** (or the promote script — it uses `content_create` / `content_update` / `content_publish`).
3. Do **not** use `npx emdash content …` for these steps when you need the real stored JSON (**`AGENTS.md`**).
4. For weeklies: leave the previous Sunday’s post **published** (see HARD RULE above).

Hard rule:

- Do not manually copy JSON between terminals, editors, clipboards, or shell redirection steps when promoting content.
- Use a scripted UTF-8-safe path only (promote script writes `.tmp` artifacts as UTF-8).
- If the promotion path cannot prove UTF-8 preservation, do not use it for production.
- **Do not** unpublish the previous weekly after promoting the new one; **do not** default-302 prior → new.

Manual MCP verification (optional):

```powershell
cd web
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL content_get '{"collection":"posts","id":"example-post"}'
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_PRODUCTION_URL content_get '{"collection":"posts","id":"example-post"}'
```

Notes:

- `archives` usually include media references; ensure required files exist in production media storage.
- For updates, MCP `content_update` requires `_rev` from `content_get` (or REST `GET /_emdash/api/content/...`); the scripted promoter handles this.
- **In-place production edits:** when the operator asks to change / fix / update a live production post, after backup + `content_update` also run **`content_publish`** on the same slug (unless they say draft-only). `content_update` alone leaves an unpublished draft; warn that publish may notify subscribers, then still publish. See root **`AGENTS.md`** §5.

### Square share card (`seo_image_square`) ordering

Posts can carry a companion square card in `data.seo_image_square` (see `docs/SOCIAL_IMAGES_AND_FAVICONS.md`). The field is defined by `.emdash/schema-migrations/2026-12-07-posts-seo-image-square.json`, which is **not** applied to production by promote.

- **Order:** apply that migration to production first (backup, then MCP `schema_create_field`, operator-approved), *then* promote a post that carries the square card.
- **Safety net:** before any media upload or write, the promote script reads production `schema_get_collection` (read-only). If production lacks the field it drops `seo_image_square` from the payload and prints a `WARNING` (the wide `seo.image` still promotes); re-promote after the migration. If the schema cannot be read, promote stops before writing anything.
- **Publish `_rev`:** `promote-post-staging-to-production.mjs` and `merge-staging-post-from-patch.mjs` pass the `_rev` from the preceding `content_update` (or a fresh `content_get`) to `content_publish`; EmDash rejects a publish without it. Logic and tests: `scripts/lib/promote-content-helpers.mjs`, `scripts/test-promote-content-helpers.mts`.

### Featured media and bylines (posts)


## HARD RULE — never break production images (21 September 2026)

Staging EmDash media IDs and `storageKey`s **do not exist** on production. Pasting staging Portable Text / `featured_image` into production without remapping **404s every still** (shipped fail: `weekly-summary-20-september-2026` Eternal Values patch).

### Required on every production content write (promote or in-place patch)

1. **Freedom Times–hosted stills only** for unit images and the hero. Upload to production EmDash; reference `/_emdash/api/media/file/<production-storageKey>` only. **Do not** hotlink outlet CDNs (gazettelive, ytimg maxres for unit stills, etc.).
2. **Remap every media reference** from staging → production: `featured_image.id` + `meta.storageKey`, every inline PT image, and `seo.image`. Use the official promote script media remap, or download-from-staging + upload-to-production. **Never** string-paste staging keys.
3. **Pre-publish gate:** for every `/_emdash/api/media/file/<key>` in the production payload, HTTP GET/HEAD on `https://freedomtimes.news` must return **200**. If any key 404s, **do not publish**.
4. **Post-promote live page QA (mandatory before reporting done):** fetch `https://freedomtimes.news/posts/<slug>`, collect every media file key in the HTML (hero + body), confirm each returns 200, confirm the hero `<img>` is a production key, confirm no off-domain unit still URLs remain. Fix any miss before telling the operator the promote succeeded.


Staging media IDs and R2 keys do **not** exist in production. Promoting only the `data` JSON without fixing `featured_image` leaves production pointing at missing media (broken hero images).

Bylines are **not** set by copying `primaryBylineId` in a raw JSON file: the API expects a `bylines` array on create/update (see EmDash `contentUpdateBody`). Use `bylines: [{ "bylineId": "<id>" }]` in a follow-up `PUT` to `/_emdash/api/content/<collection>/<slug>`, or use the scripted promoter below.

**Scripted path (recommended for `posts`):** from repo root, after `emdash login` for both URLs:

```powershell
pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <slug> -AllowProduction
# equivalent after Step 0 backup:
# node web/scripts/promote-post-staging-to-production.mjs posts <slug> --i-understand-production
```

This script:

0. Wrapper / promote gate: verified Worker-resolved production backup (`--check-metadata auto`) or refuse.
1. Loads staging **`data` via MCP `content_get` only** (keeps **Portable Text** arrays in `data.content`). There is **no** CLI fallback.
2. Writes production with **MCP** `content_create` / `content_update` / `content_publish` (not `npx emdash content …`).
3. If `data.featured_image` references a media id that does not exist in production, downloads the file from the **public** staging URL `/_emdash/api/media/file/<storageKey>`, uploads it to production, and rewrites `featured_image` before create/update.
4. If staging has `primaryBylineId`, applies **`content_update`** with `bylines: [{ bylineId }]`, then **`content_publish`**.

Ensure the byline id already exists in production (for example list `GET /_emdash/api/admin/bylines` with a bearer token). If the guest author only exists on staging, create the matching byline in production first.

Required content-integrity rule:

- Before publishing production content, compare the staged source fields with the production fields that matter for rendering.
- At minimum compare `title`, `abstract`, `excerpt`, `description`, and any other text fields rendered on the public route.
- Fail the promotion if production text differs from staging text unexpectedly.
- Treat mojibake signatures such as `ΓÇ`, `â€™`, `â€œ`, `â€`, or `╬ô├ç├û` as a hard stop.

Minimum integrity verification after create/update and before sign-off:

```powershell
cd web
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_STAGING_URL content_get '{"collection":"posts","id":"example-post"}' | Out-File -Encoding utf8 ..\.tmp\integrity-staging.json
node scripts/emdash-mcp-tools-call.mjs --url $env:EMDASH_PRODUCTION_URL content_get '{"collection":"posts","id":"example-post"}' | Out-File -Encoding utf8 ..\.tmp\integrity-production.json
```

If production text is corrupted and staging is clean, use the guarded repair helper instead of manual edits:

```powershell
.\scripts\repair-production-content-from-staging.ps1 -Collection archives -Ids 2024-07-14-freedom-times -FieldNames abstract -RollbackMetadataFile .\.release\rollback-branches\<timestamp>-<rollback-db>.json -AllowProduction
```

## 4. Archives Media/R2 Preflight (Required for Archives Releases)

If promoting `archives`, run this preflight before final publish checks:

```powershell
# Compare staging vs production media inventory (high-level)
npx --prefix web emdash media list -u $env:EMDASH_STAGING_URL -t $env:EMDASH_STAGING_TOKEN --json
npx --prefix web emdash media list -u $env:EMDASH_PRODUCTION_URL -t $env:EMDASH_PRODUCTION_TOKEN --json

# Inspect specific media record referenced by archive content
npx --prefix web emdash media get <media-id> -u $env:EMDASH_PRODUCTION_URL -t $env:EMDASH_PRODUCTION_TOKEN --json

# Upload missing media into production
npx --prefix web emdash media upload .\path\to\asset.png --alt "Archive asset" -u $env:EMDASH_PRODUCTION_URL -t $env:EMDASH_PRODUCTION_TOKEN --json
```

Operational rule:

- Do not mark an archives release complete until all referenced media records resolve in production and the corresponding archive pages render with working image/file links.
- Do not mark an archives release complete until rendered archive text also matches staging for the promoted fields and contains no mojibake.

### 4.1 Archive entry operations (add, take down, remove, backfill)

Every production write below follows [Step 0](#0-step-0-verified-production-backup-mandatory) (verified backup first) and the [images HARD RULE](#hard-rule--never-break-production-images-21-september-2026). Do the same on staging first.

- **Add / backfill an issue:** upload the PDF (and any page images) to the target environment with `emdash media upload`, create the `archives` entry with `pdf_file` pointing at that environment's media (staging media IDs and R2 keys do not exist in production), then publish. Backfilling older PDFs is the same per issue. Run the §4 preflight before publishing, then open `/archives/<slug>` and check that **Open original PDF** downloads.
- **Take down (reversible):** `npx --prefix web emdash content unpublish archives <id-or-slug> -u <url> -t <token>`. The page then returns **410 Gone** ("Archive issue withdrawn", noindex like a 404, `Cache-Control: no-store`) and drops out of `/archives` and the sitemap ([#151](https://github.com/cultpodcasts/freedomtimes/issues/151)). Republish with `emdash content publish`; the next request renders the issue again. A slug that never matched an entry, or an entry that was never published, stays a plain **404**.
- **Remove:** `emdash content delete archives <id-or-slug>` moves the entry to trash (`emdash content restore` brings it back); while it is in trash the page returns **410 Gone**, as above. Once an entry is permanently purged from trash nothing is left to tell, so the page becomes a plain **404**. Delete the PDF with `emdash media delete <media-id>` only when no other entry uses it.
- **Missing PDF:** if a published entry's PDF is gone from the `MEDIA` R2 bucket, `/archives/<slug>` still renders but shows "The original PDF for this issue is currently unavailable" instead of the link, and the Worker logs `ft.archives.pdf_missing` with the slug and storage key. A failed R2 lookup logs `ft.archives.pdf_check_failed` and keeps the link. To find them, search Workers Logs (observability is enabled in `wrangler.jsonc`) for those tags, or run `npx wrangler tail --env <env> --search ft.archives` from `web/` (read-only). To fix one, re-upload the file per §4 and, if the new upload has a different media ID, save the entry with the new `pdf_file`. The "unavailable" page is sent with `Cache-Control: no-store`, so it is never page-cached and the next request after the fix shows the link again. These logs are the whole signal: by decision (31 Oct 2026, [#151](https://github.com/cultpodcasts/freedomtimes/issues/151)) no alerting channel is wired to them, so check them after archive work or when a reader reports a missing PDF. A failed withdrawn-entry lookup logs `ft.archives.withdrawn_check_failed` and answers a plain 404.

#### 4.1.1 Archives metadata model ([#169](https://github.com/cultpodcasts/freedomtimes/issues/169))

This is the **single standards home** for archive field semantics (no separate archives standards doc). Gap coverage from [#34](https://github.com/cultpodcasts/freedomtimes/issues/34) / [#151](https://github.com/cultpodcasts/freedomtimes/issues/151) gap 3.

**Do not** add EmDash entry columns that duplicate media library facts. File **size** and **checksum** live on the EmDash media row for `pdf_file` (`size`, `contentHash`, e.g. `sha1:…`). The archive page may show a humanized size next to **Open original PDF** when the availability check returns `available` with bytes from R2 `head` `size` (`checkArchivePdf` → `byteSize`); media-row `size` / `contentHash` remain operator-verification via MCP `media_get` / admin media detail (checksum already has no page label).

| Concern | Where it lives | Required to publish? |
| --- | --- | --- |
| Title | `archives.title` | Yes (existing) |
| Cover / page images / PDF | `cover_image`, `page_images`, `pdf_file` | Cover + PDF yes (existing) |
| Issue date | `archives.date` | Yes (existing) |
| Edition | `volume_number` + `regional_variant` + `date` (no separate `edition` field) | No — set when known; volume shown on the page when present |
| File size | Media `size` for `pdf_file` (derived; never an entry column) | n/a |
| Checksum | Media `contentHash` for `pdf_file` (derived; never an entry column) | n/a |
| Source attribution | `archives.source_attribution` (optional string) | **No** — set when provenance is known; leave blank on legacy rows rather than guessing |
| Abstract | `archives.abstract` | No |

**Publish-state matrix** (EmDash entry lifecycle — no custom status field):

| Entry state | Public `/archives/<slug>` | Index / sitemap |
| --- | --- | --- |
| Published | 200 (or 200 with missing-PDF notice) | Listed when published |
| Draft / scheduled (never published) | **404** (do not reveal unreleased issues) | Not listed |
| Was published, then unpublished or in trash | **410 Gone** (§4.1 take down / remove) | Not listed |
| Permanently purged from trash / unknown slug | **404** | Not listed |

**Add / backfill checklist** (extends the §4.1 add bullet):

1. Upload the PDF (and page images) with `emdash media upload` on the **target** environment.
2. Confirm media `size` and `contentHash` on the new media id (`media_get` / admin).
3. Create or update the `archives` entry: `pdf_file`, `cover_image`, `page_images`, `date`, `volume_number`, `regional_variant` when applicable.
4. Set `source_attribution` when the provenance is known (for example a third-party scan credit). Do **not** bulk-fill legacy rows with a guessed string.
5. Publish; run the §4 archives media preflight; open `/archives/<slug>` and confirm **Open original PDF** (and size label when bytes are known).

Schema: add `source_attribution` on staging first (`schema_create_field`), then production only after [Step 0](#0-step-0-verified-production-backup-mandatory) and an explicit operator go-ahead. Keep [`web/.emdash/seed.json`](.emdash/seed.json) in sync for new environments.

## 5. Recover From "Collection not found" Admin Issues

Symptom:

- Admin route shows `Collection "archives" not found` (or similar).
- Row exists in `_emdash_collections`, but metadata differs from staging or the manifest API omits the collection.

**EmDash 0.9+ (including `emdash@0.27.x`):** the admin manifest is built fresh from `_emdash_collections` on each admin request. There is **no** runtime `emdash:manifest_cache` options row to invalidate. Deleting a legacy `emdash:manifest_cache` row (if one survived an old upgrade) is harmless but usually unnecessary.

Recovery (for the target environment database):

1. Compare staging vs production `_emdash_collections` for the slug: `supports`, `source`, labels, and related field rows.
2. Fix metadata drift (schema promotion script, MCP `schema_*`, or targeted SQL on the rollback branch) — do not promote content until parity matches staging semantics.
3. Reload `/_emdash/api/manifest` and `/_emdash/admin/content/<collection>`.

Optional legacy cleanup (only if you confirm a pre-0.9 row still exists and want to shrink `options`):

```sql
delete from options where name = 'emdash:manifest_cache';
```

After metadata is aligned, reload admin and re-test the collection route.

## 6. Production Go-Live Checklist

0. Step 0 backup verified (Worker-resolved): export file exists and is a non-trivial size ([Verify after `turso db export`](#verify-after-turso-db-export)), inventory/slug gate passes, and `data/backups/prod-emdash-*.json` committed in freedomtimes-agents. <!-- pragma: allowlist secret -->
1. Schema parity confirmed (`schema list/get`).
2. Staging source item validated as published.
3. Production item created/updated and published.
4. Production `--published` read returns expected content.
5. Public route renders expected page.
6. For archives, media links and downloadable file URLs work.
7. Staging-versus-production text-bearing fields were compared for the promoted items.
8. No mojibake signatures appear in production content or on the rendered public route.
9. **Request Google indexing** for the live public URL(s) (§7) — do not treat promote as complete until this is done (or explicitly deferred by the operator).
10. **Weekly archive HARD RULE:** prior Sunday’s weekly still **published**; no default 302 prior→new (§3 HARD RULE).
11. **Social post, after a delay:** do not post, and do not offer to post, in the publish step. The post editor already offers **Open X to post** / **Open Bluesky to post** (new tab), and **Open Reddit to post** for a person to submit by hand. After the article has been live for 30 minutes, the agent may offer to post to X and Bluesky only, never to Reddit ([X_AUTO_POST.md](docs/X_AUTO_POST.md)). Do not email the text. Do not post from staging.

## 7. Request indexing (Google Search Console)

After a production promote (or an in-place production content change that is published), **notify Google** so new/updated URLs leave “Discovered – currently not indexed” sooner. Sitemap discovery alone is slow; Freedom Times has repeatedly seen weeklies stuck undiscovered or discovered-but-uncrawled until an explicit indexing request.

### Live URL shape

| Collection | Public URL |
|------------|------------|
| `posts` | `https://freedomtimes.news/posts/<slug>` |
| `pages` | `https://freedomtimes.news/<slug>` (homepage: `https://freedomtimes.news/`) |
| `archives` | `https://freedomtimes.news/archives/<slug>` |

GSC property for this site is the **domain** property: `sc-domain:freedomtimes.news` (not a URL-prefix). Cursor MCP `gsc` must use `GSC_SITE_URL=sc-domain:freedomtimes.news`.

### Preferred path — Cursor GSC MCP (`gsc`)

Prerequisites (one-time / if tools fail):

1. **Web Search Indexing API** enabled on GCP project **Freedom Times Web** (`indexing.googleapis.com`).
2. OAuth token for `developer@freedomtimes.news` (or another GSC owner) cached under `%USERPROFILE%\.gsc-mcp\oauth-token.json` — see Suganthan GSC MCP setup; first login opens Google consent.
3. Cursor **Tools & MCP**: server `gsc` enabled and ready.

After the public route is verified live:

1. **`inspect_url`** on the live URL — note coverage state (indexed / discovered / unknown).
2. **`submit_url`** (single) or **`submit_batch`** (`URL_UPDATED`) for the promoted URL. For a weekly roundup, always include at least:
   - `https://freedomtimes.news/posts/<slug>` (the **new** weekly)
   - `https://freedomtimes.news/` (homepage archive — new first, prior second via `publishedAt`)
   - the **prior** weekly URL **only** if you actually moved/redirected that slug (not a routine promote)
3. Resubmit sitemaps so Google refreshes the index (domain property — use OAuth + Search Console API if MCP `list_sitemaps` / `submit_sitemap` rewrites to a missing URL-prefix):
   - `https://freedomtimes.news/sitemap.xml`
   - `https://freedomtimes.news/sitemap-posts.xml`
   - `https://freedomtimes.news/sitemap-site-pages.xml` (homepage, about/contact/privacy, archives; also listed in `sitemap.xml`)
4. Re-run **`inspect_url`** later (hours–days) to confirm crawl/index progress. Do not expect instant “Submitted and indexed.”

Example agent/operator asks after promote:

- “Submit indexing for `https://freedomtimes.news/posts/<slug>`”
- “Batch `URL_UPDATED` for homepage + the new post”

### Manual fallback — Search Console UI

If MCP/Indexing API is unavailable:

1. Open [Google Search Console](https://search.google.com/search-console) → property `freedomtimes.news` (domain).
2. **URL Inspection** → paste `https://freedomtimes.news/posts/<slug>` → **Request indexing**.
3. **Sitemaps** → ensure `sitemap.xml` / `sitemap-posts.xml` / `sitemap-site-pages.xml` are submitted; use **Resubmit** if stale.

### Notes

- Indexing API notifications are a crawl hint, not a guarantee. Official docs emphasize JobPosting/BroadcastEvent; requests for ordinary pages still work in practice but priority is not assured.
- Daily Indexing API quota is limited (~200 URL notifications). Prefer the new/changed URLs, not a full-site flood every promote.
- Staging URLs must **never** be submitted for indexing (`staging.freedomtimes.news` is locked / not public).
- Same step applies after **in-place production edits** that change reader-visible copy or SEO fields — publish first (§3), then request indexing for the same live URL.

## Disaster recovery

**Canonical:** sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../freedomtimes-agents/docs/DISASTER_RECOVERY.md)** — immediate run plan, Worker-resolve, verify-or-fail, and the retarget script. This runbook stays the promote path (Steps 0–7 above). Do **not** treat this file as a second full DR source of truth.

First minutes (do **not** overwrite named `freedomtimes-emdash-production`): identify last verified `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` → `pwsh ./scripts/disaster-recover-production-emdash.ps1 -AllowProduction -FromBranch <destination.tursoBranch>`.
