# Agent and operator notes

## Primary guardrails (AI agents)

Numbered items **1–9** apply to **every** Cursor agent session. When one of those guardrails blocks progress, **STOP and wait** for the operator — do not work around unless they **explicitly** override in that same chat. The package-bump note after item 9 is a checklist, not a halt.

**Disaster recovery (production outage / blank homepage / migrate 503 / thin corpus):** Canonical runbook is sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../freedomtimes-agents/docs/DISASTER_RECOVERY.md)**. First minutes: identify last verified `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` → retarget the Worker to `destination.tursoBranch` (`prod-rollback-*`, or the older `prod-backup-*`). Do **not** overwrite named `freedomtimes-emdash-production` first. Script: `pwsh ./scripts/disaster-recover-production-emdash.ps1 -AllowProduction -FromBranch <prod-rollback-stamp>`.

1. **EmDash MCP — IF MCP FAILS WE DO NOT FALL BACK TO SHELL.** When Cursor EmDash MCP (`freedomtimes-staging` / `freedomtimes-production`, or equivalent servers under **Tools & MCP**) is **unavailable**, **errored**, **auth invalid**, or **`call_mcp_tool` is not registered**: **STOP immediately.** Tell the operator: *"EmDash MCP is not available in this session. Enable the EmDash MCP servers under Tools & MCP, restart Cursor if needed, refresh tokens (`emdash login` / PAT), and check Output → MCP Logs. Tell me when ready."* Then **wait**. **Never** fall back to `node web/scripts/emdash-mcp-tools-call.mjs`, `npx emdash content …`, `npx emdash schema …`, REST curl, or other shell/CLI workarounds. **Operators** may run shell helpers manually; **AI agents may not.**

2. **Database backup before any mutate.** Before Turso/libSQL writes, SQL migrations, seeds, or EmDash content writes (`content_update`, `content_publish`, etc.), create a **recoverable backup** of the target database first. For **production EmDash**, back up the DB the **Worker actually uses** (resolve `TURSO_DATABASE_URL` hostname — never assume `freedomtimes-emdash-production`). Canonical command: `pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction`. Then **write + commit** `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` (source DB, dest Turso branch **`prod-rollback-YYYYMMDD-HHMMSS`** + `emdash-production-<stamp>.db`, post counts — no tokens). Promote/backup steps: **`web/CONTENT_PROMOTION_RUNBOOK.md`**. Outage / rollback: sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../freedomtimes-agents/docs/DISASTER_RECOVERY.md)**. CLI paths: **`docs/CLI_PATHS_WINDOWS.md`**. Exception: never export or branch the newsletter subscriber database, and agents do not write to it. See web/docs/SUBSCRIBER_BACKUPS.md.

3. **EmDash MCP-only for schema and content JSON.** Do **not** use `npx emdash schema …` / `npx emdash content …` to inspect or edit stored **`posts` / `pages` `content`** (Portable Text). Use Cursor MCP (`content_get`, `content_update`, …). CLI exceptions: `emdash login`, `emdash media upload` (binary / official OG cards — see §8), `emdash doctor` — auth/upload/diagnostics only. **When writing body content via MCP:** send a **Portable Text array**, never a raw markdown string (see § *EmDash: MCP only* below; sibling **freedomtimes-agents** [AGENTS.md](../freedomtimes-agents/AGENTS.md) §3).

4. **Staging locked — nothing is public.** Never expose anonymous reader or editorial routes on staging. Full policy: **`web/docs/STAGING_ACCESS.md`**.

5. **No production publish without explicit ask — but production edits must go live.** Never run production `content_publish`, `promote-post-staging-to-production.mjs`, or equivalent unless the operator **explicitly asks in that chat**. Asking to **change / fix / update** a production post **is** that ask: after backup + `content_update`, also run **`content_publish`** on the same slug so the live post updates — do **not** stop at a draft revision unless they say draft-only. Warn that publish may notify subscribers; still publish when they asked for a production change. After promote/publish is live, **request Google indexing** for the public URL (GSC MCP `submit_url` / `submit_batch`) — see **`web/CONTENT_PROMOTION_RUNBOOK.md`** §7. The post editor offers **Open X to post** / **Open Bluesky to post**. Do not post, and do not offer to post, in the publish step. After the article has been live for 30 minutes, the agent may offer to post (`web/docs/X_AUTO_POST.md`, checklist item 11). Do not email the post.

5a. **HARD RULE (14 Sep 2026) — weekly promote: keep prior weeklies published.** Backup → promote new slug → preserve `publishedAt` → GSC notify new post + homepage. **Do not** unpublish the previous weekly after promote. **Do not** add a default EmDash 302 from last Sunday → this Sunday (302 only for true slug moves). Homepage archive ordered by `publishedAt`. Details: **`web/CONTENT_PROMOTION_RUNBOOK.md`** §3 HARD RULE; sibling [freedomtimes-agents/AGENTS.md](../freedomtimes-agents/AGENTS.md) §12.

6. **CLI authentication — IF NOT AUTHENTICATED YOU MUST STOP.** When any required CLI reports an auth failure (not logged in, invalid token, permission denied): **STOP immediately.** Name the CLI, give the exact auth command for that tool, tell the operator to authenticate and confirm when ready, then **wait**. **Never** silently fall back to alternate APIs, unauthenticated endpoints, or skip the step unless the operator **explicitly** approves an alternate path in that same session. Applies to **wrangler**, **gh**, **turso**, **emdash login**, **terraform** / provider tokens, **cloudflare**, etc.

7. **Turso CLI — IF TURSO AUTH FAILS WE DO NOT BYPASS.** **Windows:** `wsl bash -lic "turso auth whoami"` (Turso lives in WSL); interactive `turso auth login` when no Platform API token is in env. **Linux** (cloud VMs, no `wsl`): native `turso` on PATH or `$HOME/.turso/turso`. Local deploy / CI set the CLI token from `TURSO_PLATFORM_API_TOKEN` (else `TURSO_API_TOKEN` / `TF_VAR_turso_api_token` / non-JWT `TURSO_TOKEN`) via `turso config set token`, then `turso auth whoami`. **Never** use `TURSO_AUTH_TOKEN` or other database JWTs for CLI auth. Still run `turso db export` / rollback after auth — do not skip backup. If those keys are missing and whoami fails: **STOP immediately.** Tell the operator: *"Turso CLI is not authenticated. Run `wsl bash -lic \"turso auth login\"` (Windows) or `turso auth login` (Linux), or set `TURSO_PLATFORM_API_TOKEN`, then tell me when ready."* Then **wait**. See **`docs/CLI_PATHS_WINDOWS.md`**.

8. **Large media — never MCP `media_upload` base64.** Official OG/social PNGs (typically 200–600KB) **truncate, time out, or become 1×1 placeholders** when sent as MCP `base64`. Ignore the `media_upload` tool’s `base64` hint for those files. Put bytes with **`emdash media upload`** (already a CLI exception for binary — this is the correct path for OG cards) or **`POST /_emdash/api/media`** multipart (or Admin/raw R2 put; then MCP **`media_create`** if there is no library row, else **`media_update`**). Then MCP **`content_update`** with **`seo.image`** set to the same-origin file path **`/_emdash/api/media/file/<storageKey>`** (same as `seoImageFieldValueFromNormalizedRow` in `web/scripts/generate-social-images.ts`). A **bare media id** validates but leaves the admin OG Image widget empty; do **not** store a raw `storageKey` without the prefix. Do **not** JPEG-crush or replace official `generate-social-images.ts` / `draft:push-staging` cards. Official cards are a wide 1200×675 (`seo.image`, `twitter:image`, classic full-width 72px layout) and a square 1200×1200 (`data.seo_image_square`, second `og:image`, same style with a larger independently wrapped headline) (`--card-title`, `--focal`; see `web/docs/SOCIAL_IMAGES_AND_FAVICONS.md`). Procedure: **[docs/CURSOR_EMDASH_MCP.md § Large media uploads](docs/CURSOR_EMDASH_MCP.md#large-media-uploads-avoid-mcp-base64-truncation)**. Schema and content JSON remain MCP-only (guardrail §3).

9. **GitHub PRs — CultPodcasts, not the Cursor App.** New cloud agents authenticate as the `cursor` GitHub App: they can **push** `cursor/*` branches but **cannot** create issues/PRs (`must be a collaborator`, `Resource not accessible by integration`). Repo admin is **`cultpodcasts`** (CultPodcastsBot); that is who opens PRs. **Do not stop** at a compare URL.

   **Prefer the Cursor environment secret `CULTPODCASTS_GH_TOKEN`** (exact name; CultPodcasts PAT with `repo`, `read:org`, `workflow`). **90-day expiry** — the token stored 2026-08-31 lapses ~2026-11-29; rotate the GitHub PAT and update this secret before then. The secret is injected on every cloud agent; **do not assume `gh` is already `cultpodcasts` at boot** (environment `start` is detached and git token-refresh can leave the Cursor App account active). Always: `printf '%s\n' "$CULTPODCASTS_GH_TOKEN" | gh auth login --hostname github.com --with-token --insecure-storage` then `gh auth switch --user cultpodcasts`. **Never** name or export this as `GH_TOKEN` / `GITHUB_TOKEN` (that replaces the App token used for `git push`). If the secret is missing or `gh auth` fails: device-login as **CultPodcasts** (https://github.com/login/device + one-time code), then switch and `gh pr create`. Full steps: **[docs/CLOUD_AGENT_GITHUB_PR.md](docs/CLOUD_AGENT_GITHUB_PR.md)**.

**Dependency bumps (EmDash):** `web/src/lib/content/homepage-entries.ts` mirrors EmDash's collection loader query. When bumping `emdash` past the range in `web/scripts/test-homepage-entries-map.mts` (currently `>=1.4.0 <1.9.0`), re-diff the EmDash loader against that file and widen the range in the same PR; the test fails until you do.

**PR packaging (not a STOP guardrail):** PRs do **not** bump `web/package.json` / `web/package-lock.json`. The deploy stamps the version at deploy time ([web/docs/DEPLOY.md § Build version](web/docs/DEPLOY.md#build-version-stamped-at-deploy-time), [#168](https://github.com/cultpodcasts/freedomtimes/issues/168)). Canonical checklist: **[docs/CLOUD_AGENT_GITHUB_PR.md](docs/CLOUD_AGENT_GITHUB_PR.md)** § *What agents must do*.

## CLI paths (Windows vs WSL)

**Primary reference:** **[docs/CLI_PATHS_WINDOWS.md](docs/CLI_PATHS_WINDOWS.md)** — Windows-native Terraform vs WSL Turso (Windows) / native Turso (Linux), PATH verification, and repo script patterns.

- Quick check: `where.exe terraform` (Windows). Turso: `wsl bash -lic "turso auth whoami"` then `turso db list` in WSL; on Linux `turso auth whoami` / `$HOME/.turso/turso`.
- Do not run parallel Terraform operations on the same environment (staging/production/auth0-shared); `scripts/terraform-run.ps1` enforces a per-environment file lock.
- Auth failures: **Primary guardrails §6–§7** — STOP; do not bypass.
- Turso backups and verify-or-fail promote gate: **[web/CONTENT_PROMOTION_RUNBOOK.md](web/CONTENT_PROMOTION_RUNBOOK.md)**. Disaster recovery (canonical): sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../freedomtimes-agents/docs/DISASTER_RECOVERY.md)**. Committed record: `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json`.

## EmDash: MCP only for schema and content (hard rule)

**Do not use the EmDash CLI** (`npx emdash schema …`, `npx emdash content …`) **to inspect collection schema or to read/edit/publish content** when you care about the **real stored JSON** (especially **`posts` / `pages` `content`** as Portable Text). The CLI’s JSON output **does not reliably expose** the underlying document shape and has misled debugging repeatedly.

**If MCP can write Portable Text, always do so.** For `content_create` / `content_update`, `data.content` must be a **Portable Text JSON array** — **never** a markdown string. EmDash’s built-in MD→PT leaves reader-visible artefacts (literal `*emphasis*`, image text in `alt` only). Agent drafts convert with sibling **freedomtimes-agents** `scripts/markdown-to-portable-text.mts` / `draft:push-staging` (see that repo’s [AGENTS.md](../freedomtimes-agents/AGENTS.md) §3).

**AI agents — Cursor MCP only:** Use **Cursor** EmDash MCP servers (`freedomtimes-staging`, `freedomtimes-production`) when they appear under **Tools & MCP**. Setup/repair on Windows: **`docs/CURSOR_EMDASH_MCP.md`**; operator skill **`~/.cursor/skills/freedomtimes-emdash-mcp/SKILL.md`**. Call **`content_get`**, **`content_update`**, **`content_publish`**, **`content_create`**, **`schema_list_collections`**, **`schema_get_collection`**, etc. via **`call_mcp_tool`** — not via shell. **If MCP fails, see Primary guardrails §1 — STOP; do not use shell.**

**Operators (humans) — shell MCP helper (optional):** From a terminal, `node web/scripts/emdash-mcp-tools-call.mjs [--url <origin>] <toolName> '<json-args>'` (or `--args-file path.json` for large PT) hits the same `POST /_emdash/api/mcp` + JSON-RPC `tools/call` as the IDE. Token: `~/.config/emdash/auth.json` or `EMDASH_STAGING_TOKEN` / `EMDASH_PRODUCTION_TOKEN` / `EMDASH_MCP_TOKEN`. Operators may choose this when Cursor MCP is awkward; **AI agents must not** — see **Primary guardrails §1**. Large self-hosted video / PT writes: **`web/docs/SELF_HOSTED_VIDEO_EMBEDS.md`**.

**Examples:** `content_get` → `{"collection":"posts","id":"<slug>"}`; **`schema_list_collections`** → `{}`; **`schema_get_collection`** → `{"slug":"posts"}` (there is no `schema_get` tool).

Repo scripts **`promote-post-staging-to-production.mjs`** and **`merge-staging-post-from-patch.mjs`** apply this rule: staging reads and production writes use **MCP** (or REST only where noted for `_rev` resolution), not `emdash content` / `emdash schema`.

**CLI exceptions (outside schema + content JSON):** e.g. **`emdash login`**, **`emdash media upload`** (binary / official OG cards — never MCP `media_upload` base64; see **Primary guardrails** §8), **`emdash doctor`** — only when the task is explicitly about auth, binary upload, or local diagnostics, not about inspecting or editing entry JSON.

**Cursor `call_mcp_tool` vs this repo:** Some agent sessions only register built-in MCP servers (e.g. `cursor-ide-browser`) and do **not** see Freedom Times EmDash servers. That is a **Primary guardrails §1 blocker** — enable servers under **Ctrl+Shift+J → Tools & MCP**, restart Cursor, check **Output → MCP Logs**, then **wait** for the operator.

Details: **`web/docs/PLAN_EMDASH_CONTENT_FORMAT_AND_MCP_HANDOFF.md`** (section **CLI vs MCP**) and **`web/docs/PR_CHECKLIST_EMDASH_CONTENT.md`** (§**2.0a**). For **English-ledes, French outlet glosses, hoisting stakes, and the canonical French `blockquote` + English translation `<details>` PT block order**, see **`web/docs/EDITORIAL_ENGLISH_GLOSSES.md`**. Published self-hosted `<video>` missing after an editor save, or a large PT `content_update` that will not fit in Cursor MCP: **`web/docs/SELF_HOSTED_VIDEO_EMBEDS.md`**.

## Databases: backup before any change

See **Primary guardrails §2**. Before **any** mutating operation on a database or CMS-backed store (Turso / libSQL, SQL migrations, seeds, EmDash content writes, MCP updates), create a **recoverable backup** of the **target** database first. Do not skip this for small edits.

**Production EmDash (content / promote / migrate):**

1. `pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction` — snapshot of **whatever Turso DB the production Worker is using**; Turso branch is always `prod-rollback-YYYYMMDD-HHMMSS` (never `prod-work-embeds-…`) + `.release/backups/emdash-production-YYYYMMDD-HHMMSS.db`. Older `prod-backup-*` branches (Sept to 31 Oct 2026) remain valid DR restore sources.
2. After `turso db export`, **verify the file** exists and is a non-trivial size (`ls -lh`; optional `sqlite3` integrity) before any promote/content mutate. Export alone is not enough — see **Verify** in **`web/CONTENT_PROMOTION_RUNBOOK.md`**.
3. Inventory verify must PASS (backup published count ≥ live Worker; no missing weeklies) or promote/deploy stops.
4. Commit `../freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` (manual follow-up after every production backup; the CI deploy does not write the file, so add it from the run's job summary — [DEPLOY.md § Standard path](web/docs/DEPLOY.md#standard-path-github-actions-deploy-workeryml)). <!-- pragma: allowlist secret -->
5. **Disaster recovery:** sibling **[freedomtimes-agents/docs/DISASTER_RECOVERY.md](../freedomtimes-agents/docs/DISASTER_RECOVERY.md)** — retarget the Worker to the backup branch first; do **not** restore onto named production. Script: `pwsh ./scripts/disaster-recover-production-emdash.ps1 -AllowProduction -FromBranch <prod-rollback-stamp>` (older `prod-backup-*` also accepted). <!-- pragma: allowlist secret -->

Staging / scheduler / subscriptions file dumps: **`web/CONTENT_PROMOTION_RUNBOOK.md`**; Turso CLI in **WSL on Windows**, **native on Linux** — **`docs/CLI_PATHS_WINDOWS.md`**.

## Staging access: NOTHING IS PUBLIC (hard rule for AI agents)

See **Primary guardrails §4**. Staging (`SITE_ACCESS_MODE=locked`, `staging.freedomtimes.news`) must **never** expose anonymous reader or editorial routes. The only paths that bypass the outer Auth0 wall are EmDash internal auth (`/_emdash/*`, `/.well-known/*`) plus `/auth/*` and the `/` login wall.

- **Do not** add routes to `AUTH_BYPASS_RULES` in `web/src/middleware.ts` except EmDash/OAuth metadata.
- **Do not** add staging-only public exceptions.
- Production-public reader routes belong in `PUBLIC_READER_PATHS` (`web/src/lib/auth.ts`) and **must** call `authorizeReaderApiRequest` (API) or `requireReaderPageSession` (page) from `web/src/lib/editorial-session.ts`.
- To test reader flows on staging: sign in first (`admin`, `editor`, or `staging-reader`), then open the route. `staging-reader` is content pages only — not `/admin` and not EmDash CMS.

Full policy: **`web/docs/STAGING_ACCESS.md`**.

## Local deploy (AI agents)

**Canonical reference:** **[web/docs/DEPLOY.md](web/docs/DEPLOY.md)** — script decision table, flags, step order, prerequisites, and failure troubleshooting. Read the [For AI agents](web/docs/DEPLOY.md#for-ai-agents) section before running any deploy command.

**Standard web Worker deploy is GitHub Actions** ([DEPLOY.md § Standard path](web/docs/DEPLOY.md#standard-path-github-actions-deploy-workeryml)): a PR from a `cultpodcasts/freedomtimes` branch deploys staging via `.github/workflows/deploy-worker.yml`; after the operator merges, the same workflow takes a verified production Turso backup (Turso branch `prod-rollback-YYYYMMDD-HHMMSS` only; CI never exports or uploads a `.db`) and then deploys production. Agents open the PR and watch the staging job; they never merge. The local scripts below are the fallback.

**Entry points only** (from repo root):

| Script | Purpose |
|--------|---------|
| `.github/workflows/deploy-worker.yml` | Standard: PR → staging Worker; merge to `main` → production backup + Worker deploy |
| `scripts/deploy-staging-local.ps1` | Fallback staging deploy (full, `-WorkerOnly`, or `-WorkersOnly`) |
| `scripts/deploy-production-local.ps1` | Fallback local production deploy (full or `-WorkerOnly -AllowProduction`) |
| `scripts/production-release.ps1` | Legacy Terraform dispatch (refused while the `holding_page` drift exists); not the standard Worker deploy |

**Do not invoke:** `Deploy-EnvironmentCommon.ps1` (helpers only); deprecated `*-rebuild-local.ps1` (use `deploy-*-local.ps1`).

**Hard rules for agents:**

- Do **not** run production deploy (`deploy-production-local.ps1`, `production-release.ps1`) unless the operator **explicitly asks in this chat**. Merging a PR to `main` triggers the production deploy job, so only the operator merges.
- Full `deploy-production-local.ps1` and `-WorkerOnly` create a Turso rollback checkpoint **before** `emdash migrate` (except `-UseFreshTursoCheckpoint`, used only by `deploy-worker.yml` after its own verified backup step) — requires authenticated Turso CLI (**Primary guardrails §7**; WSL on Windows, native on Linux). Staging `turso db export` uses `TF_VAR_TURSO_DATABASE_NAME_STAGING` when set; otherwise the Terraform staging `turso_database_name` default (do not require that env key as a Cursor secret). **Turso hosts:** process `TURSO_DATABASE_URL` on this Cloud env is often **production** EmDash and equals `TURSO_PRODUCTION_EMDASH_DB_URL`. Do not abort because process hosts match. `Select-StagingEmdashTursoUrl` skips a production process URL (hint match or `*-emdash-production-*`) and still sets `IgnoredProcessProductionShadow` when Terraform URL wins, so process JWT is not used. **Never** copy the process production pair into `.env.dev`. Resolve **throws** if the selected `.env.dev` or Terraform URL is production. Staging Turso is database name `freedomtimes-emdash-staging`. Pass `-SkipTursoBackup` only when the operator **explicitly** orders skip: the flag skips export/rollback with no 24h-file requirement, and `-WorkerOnly`/`-WorkersOnly` also skip emdash migrate. <!-- pragma: allowlist secret -->
- Deploy scripts ship Workers and infra; they do **not** publish EmDash content (**Primary guardrails §5** for `content_publish`).
- On deploy failure, use the canonical doc's [Quick symptom index](web/docs/DEPLOY.md#quick-symptom-index) — do not improvise alternate script names.

Context-specific runbooks (link to canonical doc for script details): [PRODUCTION_RELEASE_RUNBOOK.md](PRODUCTION_RELEASE_RUNBOOK.md) (CI + promotion), [STAGING_RECOVERY.md](STAGING_RECOVERY.md) (recovery checklist).

### Cloud Agents (Linux VM — staging and production)

When the operator asks for a **full staging or production stack** (Terraform + workers), run the **full** script. Do **not** default to `-WorkerOnly` / `-WorkersOnly`. Canonical step order stays in **[web/docs/DEPLOY.md](web/docs/DEPLOY.md)** — do not duplicate it here. This subsection is Cloud VM pitfalls. Full issue log: **[web/docs/CLOUD_AGENT_DEPLOY_ISSUES.md](web/docs/CLOUD_AGENT_DEPLOY_ISSUES.md)** (CA-01…). Scripts now handle most of them; do not work around by writing production Turso into `.env.dev`.

**Hard rules**

- Staging only unless the operator asked for production in the same chat.
- No new PR for a deploy; stay on the branch under test.
- Deploy scripts do not publish EmDash content (**Primary guardrails §5**).
- If a required Cursor secret is missing, **STOP** and list **names** only. Do not fall back to Jon's Windows `.env.dev`. Do not copy `.env.dev` from MSI.

**Secrets / env (names only; never print values)**

- Use **Cursor environment/repo secrets**, not Jon's Windows `.env.dev`.
- Terraform Cloud: Cursor secret name is `TF_TOKEN_APP_TERRAFORM_IO`. `scripts/terraform-preflight.ps1` copies process `TF_TOKEN_APP_TERRAFORM_IO` to `TF_TOKEN_app_terraform_io` if that name is empty, else loads `~/.terraform.d/credentials.tfrc.json`. It does not remap `TF_TOKEN` or `TFE_TOKEN`. Do not copy it by hand unless preflight still reports a missing token. Never print the value.
- Do not copy Cloudflare tokens by hand. Deploy remaps a missing or short (`<40`) `CLOUDFLARE_API_TOKEN` from `TF_VAR_CLOUDFLARE_API_TOKEN` and fills `CLOUDFLARE_ACCOUNT_ID` from `TF_VAR_CLOUDFLARE_ACCOUNT_ID`. It **throws** if Wrangler still has no plausible token. Never print token values.
- **Turso hosts (staging):** process `TURSO_DATABASE_URL` on this Cloud env is often **production** EmDash. Do **not** abort because process hosts match, and do **not** unset process `TURSO_*` by hand. `Select-StagingEmdashTursoUrl` treats a process URL as a production shadow when it matches `TURSO_PRODUCTION_EMDASH_DB_URL` **or** looks like `*-emdash-production-*`. It still uses Terraform / `.env.dev` staging, and sets `IgnoredProcessProductionShadow` even when Terraform URL wins so process JWT is not paired with staging. **Never** copy the process production pair into `.env.dev`. Resolve **throws** if the selected Terraform or `.env.dev` URL is itself production. The staging Terraform output `turso_database_auth_token` is accepted by Turso (checked 31 Oct 2026, [#140](https://github.com/cultpodcasts/freedomtimes/issues/140)) and wins over `.env.dev`, as in `terraform-staging.yml`. If Turso rejects it with an auth error, the deploy falls back to the `.env.dev` staging `TURSO_AUTH_TOKEN` before migrate (`Confirm-DeployStagingEmdashTursoToken`, read-only check) and warns; any other failure (including a bare 404, which can mean a wrong URL) stops before migrate. Mint a staging token with `turso db show` / `turso db tokens create` against `freedomtimes-emdash-staging` after `turso config set token` from `TURSO_PLATFORM_API_TOKEN` (never `TURSO_AUTH_TOKEN` for CLI login). <!-- pragma: allowlist secret -->
- Do **not** require `EMDASH_TARGET_FINGERPRINT_*` as Cursor secrets for local `deploy-*-local.ps1`. After `web/` build, `Ensure-DeployEmdashTargetFingerprintFromStatus` sets process `EMDASH_TARGET_FINGERPRINT` from `node web/scripts/emdash-core-migrate.mjs print-fingerprint` (same-run `--status --json`). Production local also sets process `EMDASH_TARGET_FINGERPRINT_PRODUCTION` to that value. CI still maps `EMDASH_TARGET_FINGERPRINT_STAGING` / `EMDASH_TARGET_FINGERPRINT_PRODUCTION` → `EMDASH_TARGET_FINGERPRINT`. Do not write the pin into `.env.dev`.

**Linux Cloud VM bootstrap (this image)**

- Default `node` can be 22.14; need **22.23.5** (`registerHooks`) via nvm. **`/exec-daemon/node` shadows nvm**. `Initialize-LinuxNvmNodePath` prepends `$NVM_DIR/versions/node/v22.23.5/bin` and **throws** on this Cloud VM if that binary is missing while `/exec-daemon` is on `PATH`. Do not prepend nvm yourself when using `deploy-*-local.ps1`. If deploy throws: `nvm install 22.23.5` and re-run (do not rely on `nvm use`).
- Install `pwsh`, native `turso` (`$HOME/.turso/turso`), and `terraform` if missing. Do **not** run `wsl` or `where.exe` on this Linux VM.
- `terraform init` on a VM with no `.terraform` is **required** before the first full apply for **that** environment. Full `deploy-*-local.ps1` (`Invoke-DeployTerraformApplyWithRecovery`) does that init, then apply. If apply fails with missing plugins or lockfile checksum mismatch, it inits and **retries apply once**. Manual `pwsh ./scripts/terraform-run.ps1 -Environment staging -Operation init -LoadEnvFiles` is only a contingency when you are not using the full deploy script, or that retry still failed.
- **Lockfile timing:** Linux `terraform init` dirties `.terraform.lock.hcl` with extra platform hashes. **Leave that file dirty through apply and through `terraform output`** (Auth0 sync, worker name). Reverting after apply but before output is CA-23 (production 2026-09-01). After those reads succeed, the deploy script reverts the hash-only diff when the lockfile was clean at start. Never commit those hashes unless the operator asked for a lockfile change.

**Staging-deploy contingencies (do not work around by editing `.env.dev` to production)**

| ID | Symptom | Scripted path | If it still fails |
|----|---------|---------------|-------------------|
| CA-01 | Process `TURSO_DATABASE_URL` = production EmDash | Skip process URL (even if Terraform URL is set) and skip process token (`IgnoredProcessProductionShadow`) | Run deploy. **STOP** only if resolve **throws**. Do not write that pair into `.env.dev`. Mint a staging JWT in `.env.dev` |
| CA-06 / CA-07 / CA-23 | No `.terraform` / plugin checksum vs lockfile / output after apply | Auto-init; retry apply once; leave lockfile dirty **through apply and `terraform output`**; revert hash-only after Auth0/worker-name reads | Manual `terraform-run.ps1 -Operation init` then full deploy. Do **not** `git checkout` the lockfile before apply **or** before `terraform output` |
| CA-03 | Missing Terraform Cloud token | Remap `TF_TOKEN_APP_TERRAFORM_IO` → `TF_TOKEN_app_terraform_io` | Copy that Cursor secret into the preflight name in process env (never print it) |
| CA-04 | Wrangler `6111` / `9106` | Replace short `CLOUDFLARE_API_TOKEN` stub with `TF_VAR_CLOUDFLARE_API_TOKEN` | Same overwrite in process env |
| CA-05 | `EBADENGINE` / Node 22.14 | Prepend nvm 22.23.5 | Install that nvm version; prepend its `bin` |
| CA-08 / CA-15 | `EMDASH_TARGET_FINGERPRINT` unset | Local `deploy-*-local.ps1` pins process env from same-run `--status` (`print-fingerprint`) | If apply still refuses, wrong host. Do not invent Cursor secrets |
| CA-14 | Production process URL = production hint; `.env.dev` stays staging | Production resolve uses `TURSO_PRODUCTION_EMDASH_DB_TOKEN` / paired JWT. Never write that pair into `.env.dev` | Copy process JWT into `TURSO_PRODUCTION_EMDASH_DB_TOKEN` only |
| CA-16 | Rollback JSON mtime 1970 / old `createdAtUtc` | Skip check uses `createdAtUtc`; epoch mtime is not fresh | Omit `-SkipTursoBackup`; create a new rollback branch |
| CA-09 | GitHub `Apply to Staging` / Android / iOS fail in ~3s with empty steps | Not a code failure. Cause is Actions **billing lock** (`job was not started`), not empty YAML | Do not patch those workflows. Tell the operator, who unlocks Actions billing; the standard `deploy-worker.yml` deploy (web/docs/DEPLOY.md § Standard path) also needs Actions |
| CA-10 | Staging `/` 1–3s with `Server-Timing` | Success | A hang is **0-byte pending**, not a slow 200 |
| CA-11 | `punycode` deprecation | Ignore | Noise. A `[patch-cloudflare-bundle] ERROR` (exit 1) is **not** noise: see [web/docs/PATCH_CLOUDFLARE_BUNDLE.md](web/docs/PATCH_CLOUDFLARE_BUNDLE.md) |
| CA-18 | Agents unset process `TURSO_*` by hand | Scripts skip the process pair; do not unset | Only if resolve still selected production |
| CA-19 | Process `TURSO_DATABASE_URL` equals `TURSO_PRODUCTION_EMDASH_DB_URL` | Run `deploy-*-local.ps1`. Do not abort because process hosts match | STOP only if resolve throws |
| CA-20 | `wsl` / `where.exe` on this Linux VM | Native `turso` (`$HOME/.turso/turso`) and `terraform` on PATH | Interactive `turso auth login` only if platform token missing |
| CA-21 | Terraform-minted EmDash token rejected (404 / auth role not found) | Staging: the Terraform output is live and wins; the deploy falls back to the `.env.dev` token only when Turso rejects it with an auth error, before migrate ([#140](https://github.com/cultpodcasts/freedomtimes/issues/140)). Production: `TURSO_PRODUCTION_EMDASH_DB_TOKEN` is the single source, locally (`.env.dev`; Cloud Agents may pair the process token, CA-14) and in `terraform-production.yml` (repo secret, required). Terraform no longer mints the production EmDash token ([#137](https://github.com/cultpodcasts/freedomtimes/issues/137)) | Mint JWT with `turso db tokens create` after platform CLI login |
| CA-22 | Child `pwsh` missing TF remap / nvm PATH | Do not skip `-LoadEnvFiles` / preflight; use `deploy-*-local.ps1` | Direct `terraform` without `terraform-run.ps1` misses the remap |
| CA-25 | `Missing EMDASH_AUTH_SECRET_PRODUCTION` on secret sync | Skip sync when `.env.production` is missing | Finish `-WorkerOnly -AllowProduction` without `-SyncCloudflareWorkerSecrets` |

**Full staging command**

- `pwsh ./scripts/deploy-staging-local.ps1` with **no** `-WorkerOnly` / `-WorkersOnly`. That **does** run Terraform (init + apply recovery above).
- Staging backup: in CI (`deploy-worker.yml`, `-TursoBranchBackup`) it is a `staging-rollback-YYYYMMDD-HHMMSS` Turso branch, never a file ([web/docs/DEPLOY.md § Standard path](web/docs/DEPLOY.md#standard-path-github-actions-deploy-workeryml); backups are never public: [§ Backups are never public](web/docs/DEPLOY.md#backups-are-never-public)). Local runs like this one use `turso db export` of `freedomtimes-emdash-staging` → `.release/backups/emdash-staging-<stamp>.db` (git-ignored). Export does **not** require `TF_VAR_TURSO_DATABASE_NAME_STAGING` (Terraform default name). After a successful export, retry may use `-SkipTursoBackup` against that fresh file. <!-- pragma: allowlist secret -->
- A successful Terraform mutate can be small (example: `0 added, 2 changed, 0 destroyed`). That is not a required delta next time. Apply delta of `0 added, 1 changed, 0 destroyed` on the holding-page Worker is expected inside this full deploy only: it replaces the live Worker with Terraform's single-module upload until the wrangler deploy later in the run ([NON_TERRAFORM_RESOURCES.md](NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift), [#116](https://github.com/cultpodcasts/freedomtimes/issues/116)). Never apply it on its own.
- After apply: `emdash migrate` apply, wrangler staging, `emdash migrate --check`. Pending none is success.
- Probe `https://staging.freedomtimes.news/` HTTP 200 is the **locked holding page** (title Secure Access, Log in with Google). That is success, not a worker failure. Staging stays locked (**Primary guardrails §4**). Cold `/` with `Server-Timing` in 1–3s is not a hang. <!-- pragma: allowlist secret -->
- **`staging-reader`:** staging Terraform can create the Auth0 role (`create_staging_reader_role = true`). Deploy does **not** assign users. The operator must assign the role in Auth0. Do not invite those users as EmDash CMS users. Locked `/homepage` without cookies stays 302 `/`.

**Production extras (only when the operator asked in this chat)**

- Full stack: `pwsh ./scripts/deploy-production-local.ps1` with **no** `-WorkerOnly`. That creates a Turso rollback branch, applies Terraform, skips Worker secret sync when `.env.production` is missing (CA-25), builds, migrates, and deploys. Pass `-SkipTursoBackup` only when the operator **explicitly** orders skip (no 24h-file requirement; `-WorkerOnly` also skips emdash migrate).
- **`TURSO_PRODUCTION_EMDASH_DB_TOKEN`** is often unset as a Cursor secret. If process `TURSO_DATABASE_URL` is production EmDash, copy process `TURSO_AUTH_TOKEN` into `TURSO_PRODUCTION_EMDASH_DB_TOKEN` only. Do **not** write that pair into `.env.dev` as `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` (file `TURSO_DATABASE_URL` stays staging). Do **not** source staging Turso PATH overlays during a production deploy.
- Resolve helpers read the production EmDash JWT from `TURSO_PRODUCTION_EMDASH_DB_TOKEN` (or the CA-14 paired process `TURSO_AUTH_TOKEN`). Terraform no longer mints it: `turso_database_token.emdash` and its `turso_database_auth_token` output were retired after they **404'd** (#137). Mint/set the production JWT yourself; do not use process `TURSO_AUTH_TOKEN` as a *staging* token when the hosts match.
- Fingerprint: after `web/` build, `Ensure-DeployEmdashTargetFingerprintFromStatus` sets process `EMDASH_TARGET_FINGERPRINT` from `print-fingerprint` (production also sets `EMDASH_TARGET_FINGERPRINT_PRODUCTION`). Do not require those names as Cursor secrets. Do not write the pin into `.env.dev`.
- If Terraform apply **succeeds** and a later step fails: do not re-apply blindly. The live Worker may be running Terraform's single-module upload until wrangler deploy runs, so finish promptly with `pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction` (add `-SkipTursoBackup` only when the operator explicitly orders skip). Add `-SyncCloudflareWorkerSecrets` only when `.env.production` exists (CA-25). If Terraform itself failed: **STOP** before wrangler.
- Apply delta of `0 added, 1 changed, 0 destroyed` on the holding-page Worker is expected inside this full deploy only: it replaces the live Worker with Terraform's single-module upload until the wrangler deploy later in the run ([NON_TERRAFORM_RESOURCES.md](NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift), [#116](https://github.com/cultpodcasts/freedomtimes/issues/116)). Never apply it on its own.
- Probe apex `/` (200 newsroom, not Secure Access) and `/homepage` (301 → `/` on the same host). Do not require `www` (may have no DNS). Staging probes stay the locked wall.
