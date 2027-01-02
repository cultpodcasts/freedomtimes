# Deploy guide — staging and production

**Canonical reference** for the standard GitHub Actions Worker deploy ([§ Standard path](#standard-path-github-actions-deploy-workeryml)), the local deploy scripts (fallback), prerequisites, and deploy failure troubleshooting. Other docs link here for script matrices and step order — do not duplicate them elsewhere.

**Related docs (context-specific only):**

| Doc | Use for |
|-----|---------|
| [AGENTS.md](../../AGENTS.md) | AI guardrails (MCP, Turso auth, production publish) |
| Sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md) | **Canonical** production EmDash disaster recovery (retarget Worker) |
| [docs/CLI_PATHS_WINDOWS.md](../../docs/CLI_PATHS_WINDOWS.md) | Windows Terraform PATH; Turso CLI (WSL on Windows, native on Linux) |
| [PRODUCTION_RELEASE_RUNBOOK.md](../../PRODUCTION_RELEASE_RUNBOOK.md) | CI release workflow (`production-release.ps1`), schema/content promotion |
| [STAGING_RECOVERY.md](../../STAGING_RECOVERY.md) | Staging teardown/recovery checklist, worker rename |
| [ENVIRONMENT_SETUP.md](../../ENVIRONMENT_SETUP.md) | Secret sync categories, FCM credential prep |
| [PUSH_NOTIFICATIONS_OPERATOR.md](./PUSH_NOTIFICATIONS_OPERATOR.md) | Full `.env.dev` push key reference |
| [EMDASH_CLOUDFLARE_EMAIL.md](./EMDASH_CLOUDFLARE_EMAIL.md) | EmDash magic links via Cloudflare Email Sending (`EMAIL` binding) |
| [scripts/set-github-secrets.md](../../scripts/set-github-secrets.md) | Cloudflare token permissions for CI |
| [CLOUD_AGENT_DEPLOY_ISSUES.md](./CLOUD_AGENT_DEPLOY_ISSUES.md) | Cloud VM staging/production deploy pitfalls (CA-01…); scripted vs STOP |

---

## Standard path: GitHub Actions (`deploy-worker.yml`)

**This is the one place that defines the standard web Worker deploy.** Other docs link here.

1. Push a branch to `cultpodcasts/freedomtimes` and open a PR to `main`. The PR does **not** edit the version: each deploy stamps its own ([§ Build version](#build-version-stamped-at-deploy-time), [#168](https://github.com/cultpodcasts/freedomtimes/issues/168)). Docs-only changes (`*.md`, `web/docs/**`) and native-shell changes (`web/android/**`, `web/ios/**`) do not run this workflow; script and workflow changes still deploy staging on the PR.
2. Job **Deploy Worker to Staging** (`.github/workflows/deploy-worker.yml`, GitHub environment `staging`) runs on every PR push from a branch of this repo (forks and Dependabot never deploy). Before any secret-bearing step it runs the no-secrets guards (`scripts/ci-check-no-public-backups.mjs` and `scripts/test-deploy-cloud-agent-guards.ps1`, also run on every PR and push by `.github/workflows/ci-guards.yml`). A passing guard run prints no `WARNING:` lines: the warnings its fixtures trigger on purpose (a 31-char stub `CLOUDFLARE_API_TOKEN`, a production-looking process `TURSO_DATABASE_URL`) are captured and asserted, and `[guard test env]` lines are notes about the runner (for example no nvm Node 22.23.5), not deploy problems ([#147](https://github.com/cultpodcasts/freedomtimes/issues/147)). It then prunes old staging backup branches (`turso-backup-retention.mjs --ci-staging-only --delete`, never fails the deploy, skipped when Turso is bypassed; [§ Backup branch retention](#backup-branch-retention-143)) and runs the same script as local: `pwsh ./scripts/deploy-staging-local.ps1 -WorkerOnly -TursoBranchBackup` (push-secrets preflight, staging backup as Turso branch `staging-rollback-YYYYMMDD-HHMMSS`, build with Turso creds from `terraform output` of the staging workspace, `emdash migrate`, [schema fields](#schema-fields-from-source-392), `wrangler deploy`, `--check`, secret-name verify). The job summary lists the backup branch and `wrangler deployments` (the new version id). Check https://staging.freedomtimes.news (still behind the Auth0 lock).
3. The operator (Jon) merges the PR. Agents never merge.
4. Job **Backup + Deploy Worker to Production** (environment `production`) runs on the push to `main` **when the merge changes something that ships in the Worker**: `web/**` except docs (`*.md`, `web/docs/**`), web tests (`web/scripts/test-*.mts`, `web/scripts/**/*.test.mjs`, `web/scripts/fixtures/**`), native shells (`web/android/**`, `web/ios/**`) and `web/.vscode/**`. A merge that only changes those, deploy tooling (`scripts/**`) or the workflow itself runs no production backup or deploy; it ships with the next Worker change (#168). If such a change must reach production sooner, Jon runs the [local fallback](#deploy-production-localps1) (`deploy-production-local.ps1 -WorkerOnly -AllowProduction`) or waits for the next `web/**` merge; do not add a dispatch trigger or a no-op web edit to force a run. It runs in this order. Each step runs only if the one before it passed, so nothing is migrated or deployed unless the backup is verified:
   1. Checkout, Node, the no-secrets guards (as for staging), `npm ci`, and the pinned Turso CLI (`scripts/ci-install-turso-cli.sh`: fixed release, sha256-checked). None of these steps gets a secret.
   2. **Backup:** `scripts/backup-production-emdash.ps1 -AllowProduction -SkipStagingCompare -UseNativeTurso -SkipFileExport -SkipAgentsLog`: Worker-resolved DB, then the **pre-backup live Worker provenance check** ([#148](https://github.com/cultpodcasts/freedomtimes/issues/148)): before any Turso branch is created it **refuses to back up** unless the live Worker's `tursoHostSha256` (same endpoint and rules as step 3 below, including the #144 bootstrap) equals the hash of the resolved source host. Then Turso branch `prod-rollback-YYYYMMDD-HHMMSS`, inventory verify **read from that branch** (read-only token for that branch only, expires in 1 day, masked in the log), rollback metadata on the runner. The step fails unless verify passes. **CI never exports, uploads or stores a `.db` file or backup artifact** ([§ Backups are never public](#backups-are-never-public)): the Turso branch is the backup. In CI the verify output is reduced to counts and hashes (no slugs) and the Worker's Turso host is masked.
   3. **Deploy:** `pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction -UseFreshTursoCheckpoint`: same build, migrate, [schema fields](#schema-fields-from-source-392), deploy, `--check` and secret verify as local. `-UseFreshTursoCheckpoint` takes no second backup; it requires the metadata from step 2 to be verified (`verificationPass`), fresh (24h) and a `prod-rollback-*` branch (an older `prod-backup-*` name is also accepted). Then the **live Worker provenance check** ([#142](https://github.com/cultpodcasts/freedomtimes/issues/142)): it fetches `https://freedomtimes.news/api/deploy-provenance.json` (`FT_PRODUCTION_SITE_ORIGIN` overrides the origin) and **refuses to build, migrate or deploy** unless the live Worker's `tursoHostSha256` equals the hash of the backed-up `workerTursoHost`. After the build it also **refuses to migrate** unless the emdash migrate target host equals that `workerTursoHost`. Right after `wrangler deploy` it polls the same endpoint until the **new** version answers (its `commitSha` is this commit) and fails the job unless the hash still matches.
5. Check https://freedomtimes.news and the job summary (build version, backup branch, deployments list). `https://freedomtimes.news/api/version.json` reports the same `version` and `commitSha`.

**Production gating (GitHub environment `production`, #141 thread 412).** The production job declares `environment: production`, which is configured in the repo settings as follows:
- **Deployment branches:** custom policy, `main` only. A run from any other branch cannot use the environment or its secrets.
- **Required reviewer:** `cultpodcasts` (Jon). Every production run waits at **Review deployments** until Jon approves it. Nothing (backup, migrate or deploy) runs before that approval. Agents never approve the production Review deployments gate; only Jon does.
- **Prevent self-review:** off. Jon merges as `cultpodcasts`, so turning it on would stop him approving his own merges.
- **Environment secrets:** `TURSO_PRODUCTION_EMDASH_DB_URL`, the only secret used by nothing but this job. `scripts/set-github-secrets.ps1` syncs it to the environment (`gh secret set NAME --env production`), never to the repo. An environment secret shadows a repo secret with the same name. The other production secrets this job reads (`TURSO_TOKEN`, `TURSO_PRODUCTION_EMDASH_DB_TOKEN`, `PUSH_PRODUCTION_*`, `TF_VAR_CLOUDFLARE_*`) stay repo-level, because `terraform-production.yml` (and, for `TF_VAR_CLOUDFLARE_*`, the staging jobs) read them too.

**Approving a production deployment is Jon's action alone.** Agents and bots authenticate as the same `cultpodcasts` account, so GitHub would let them approve. They must never do so: not in the UI, not through the API (`pending_deployments`), and not by any other route. The same applies to admin bypass of the environment rules. If a run is waiting for review, tell Jon and stop.

**Backup = migrate target = live Worker DB (invariant).** In CI the resolver cannot read the Worker's own binding (wrangler's local proxy has no secrets), so the backup resolves from the `TURSO_PRODUCTION_EMDASH_DB_URL` / `_TOKEN` secrets (`resolveSource` in the metadata is that env fallback), and the build migrates the URL from the same secret. The pre-backup check in step 4.2 (#148) compares that host with the DB the **live** Worker actually uses **before anything is backed up**, and the provenance check in step 4.3 repeats it against the selected backup before anything is built or migrated, so a Worker retargeted (DR) without updating the secret fails closed before any branch is created. When the pre-backup check matches, the resolver's caveats (env fallback, "named DB stale/thin", "Source is the named production DB") are superseded: the step writes one `::notice::` (Backup source verified (#148)) instead of warnings, the metadata records `liveProvenanceCheck: match`, and the job summary says the source was verified by live Worker provenance. On a bootstrap (or a local `-SkipLiveProvenanceCheck`) nothing proved the source, so those caveats stay warnings and the job also writes the `env fallback` `::notice::`. **After any DR retarget of the production Worker, update `TURSO_PRODUCTION_EMDASH_DB_URL` (a `production` environment secret) and `_TOKEN` (`scripts/set-github-secrets.ps1` writes each to the right place) before the next merge**, or the next production job stops at that check.

**Provenance endpoint.** `GET /api/deploy-provenance.json` returns only `{ schema, commitSha, tursoHostSha256 }`, where the hash is `sha256("freedomtimes-turso-host-v1:" + lowercase Turso hostname)` (`web/src/lib/deploy-provenance.ts`; the PowerShell side is `Get-DeployTursoHostProvenanceHash`). It never returns the hostname, URL or any token, and is `no-store` (never page-cached). Staging keeps it behind the Auth0 lock like every reader route. Optional hardening: set the same random value as Worker secret `DEPLOY_PROVENANCE_TOKEN` (production) and GitHub secret `DEPLOY_PROVENANCE_TOKEN`; the endpoint then answers 401 without `Authorization: Bearer <value>`, and the backup and deploy steps send it. Unset, the endpoint is open (hash only).

**Bootstrap (live Worker older than the endpoint, [#144](https://github.com/cultpodcasts/freedomtimes/issues/144)).** On the first production run after the endpoint ships, the live Worker predates the endpoint, so the pre-backup and pre-deploy fetches get 404. The pre-backup check (#148) applies exactly the rules below (same evidence, same failures; it says `Nothing was backed up, migrated or deployed`). Its bootstrap warning is titled `Live Worker provenance bootstrap (#148)` and its job-summary line says the backup source is not proven and the deploy step re-checks; the pre-deploy lines below name #142. A pre-deploy 404 is accepted as a bootstrap **only with positive evidence** that the live Worker predates the endpoint: the job reads the live build commit from `https://freedomtimes.news/api/version.json`, and that commit must be a full SHA present in the checkout's history (the production job checks out with `fetch-depth: 0`), its tree must not contain `web/src/pages/api/deploy-provenance.json.ts`, and no commit that added that route may be its ancestor (`git merge-base --is-ancestor`). Then the job writes a loud `::warning::` (Live Worker provenance bootstrap (#142)), the job summary says **bootstrap** with the live commit, and that run relies on the secret-vs-backup host check. Every other 404 fails closed before anything is built, migrated or deployed (`Not a provenance bootstrap (#144)`): `version.json` unreachable, redirected, non-200 or not JSON; a missing, short or `unknown` commit; a commit not in history (a local or unpushed build: deploy from a full, fetched clone); a shallow checkout; any git error; or a live commit that already ships the endpoint (a route regression, a build without the page, a `PUBLIC_READER_PATHS` change or a misrouted origin). The post-deploy check has no bootstrap: once the new Worker is deployed a 404, a missing hash or a different hash fails the job. Any 401/403, redirect, non-JSON body or missing hash before deploy also fails closed. Bootstrap can pass again only when the live Worker really runs a pre-endpoint build: for example after a `wrangler rollback` past the first deploy that shipped the endpoint (see [If the production job fails](#if-the-production-job-fails)), or a local deploy of a commit older than the endpoint. The job summary then shows **bootstrap** with that live commit; treat it as expected only if you did that rollback or older deploy, and otherwise stop and investigate.

**Backup log:** CI does not write the `freedomtimes-agents/data/backups/prod-emdash-*.json` log (no sibling repo on the runner). The Turso branch name is on the job summary. Adding the log entry to `freedomtimes-agents` is a **manual follow-up** after a CI deploy, the same as after a local backup (the local script writes the file; committing it is manual). A hand-written CI entry records `liveProvenanceCheck` from the job summary's `Live Worker provenance (PreBackup, #148)` line (`match`, or `bootstrap` when unproven), like the local log does (#154; field contract in freedomtimes-agents `data/backups/README.md`). Whether to automate it is Jon's open decision #3.

**Concurrency:** the staging job uses group `staging-emdash-migrate` and production uses `production-emdash-migrate`. `terraform-*.yml` joins those groups only for a `workflow_dispatch` that can mutate (apply or worker deploy); push and PR plan runs use their own group, so they never displace a deploy. A running deploy is never cancelled. GitHub keeps one **pending** run per group and cancels the older pending one, so with several PRs open the most recent push owns staging; a `deploy-worker` run shown as cancelled was superseded and must be re-run if its commit still needs deploying.

**Secrets and vars it reads** (names only; set from `.env.dev` with `scripts/set-github-secrets.ps1` or `gh secret set` via stdin). Each is passed only to the step that uses it: `TF_TOKEN_APP_TERRAFORM_IO` (staging Terraform init + deploy, **only when the staging Turso secrets are not set**: on the secrets path neither step gets it), `TF_VAR_CLOUDFLARE_API_TOKEN`, `TF_VAR_CLOUDFLARE_ACCOUNT_ID` (deploy + deployments list), `TURSO_TOKEN_STAGING` (staging prune step and staging deploy step: backup branch), `TURSO_STAGING_EMDASH_DB_URL` and `TURSO_STAGING_EMDASH_DB_TOKEN` (both `staging` environment secrets; the token is minted with an expiry, see [Staging EmDash Turso secrets](#staging-emdash-turso-secrets-scope-expiry-and-rotation)): staging EmDash DB credentials, mirroring the production pair (the URL also goes to the staging prune step, which never deletes the database it names). When both are set, **Deploy Worker to Staging** skips `Setup Terraform` and `Terraform init` and passes them to the deploy script as `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`, so a staging deploy does not need HCP Terraform Cloud; when either is missing it falls back to the Terraform outputs. `TURSO_TOKEN` (production backup step), `TURSO_PRODUCTION_EMDASH_DB_URL` (`production` environment secret), `TURSO_PRODUCTION_EMDASH_DB_TOKEN` (production backup + deploy steps), optional `DEPLOY_PROVENANCE_TOKEN` (production deploy step; see Provenance endpoint), `PUSH_STAGING_*` / `PUSH_PRODUCTION_*` (VAPID + FCM, deploy steps); vars `TF_VAR_TURSO_ORGANIZATION`, `TF_VAR_TURSO_DATABASE_GROUP_STAGING`, `TF_VAR_TURSO_DATABASE_GROUP_PRODUCTION`, `TF_VAR_TURSO_DATABASE_NAME_PRODUCTION`, `TF_VAR_WORKER_NAME_*`. CI does not pass `EMDASH_TARGET_FINGERPRINT_*`: the script pins the fingerprint from same-run `emdash migrate --status`, as it does locally. The job summary drops the `Author:` lines of `wrangler deployments list` (Cloudflare account email; the logs are public).

### Schema fields from source (#392)

A deploy adds EmDash collection fields that are declared in source and missing from the content database: `web/scripts/emdash-schema-fields.mjs`, run by `deploy-staging-local.ps1` and `deploy-production-local.ps1` (so by both `deploy-worker.yml` jobs) after the backup and `emdash migrate`, before `wrangler deploy`.

- **Opt in per file:** only `web/.emdash/schema-migrations/*.json` with `"applyOnDeploy": true`. Other files are named in the log and left alone. Merging an opted-in file adds its fields to production.
- **Add-only:** a field with the same type is skipped; a different type, a missing collection, a bad or reserved slug or an unsupported key fails the deploy before anything is added. Nothing is updated, renamed or removed, and no collection is created. `reference`, `blocks` and indexed fields are not supported. Changing a label or validation in the file does nothing to an existing field; use EmDash MCP.
- **A PR push changes shared staging:** its opted-in fields are added to the staging database before review, and closing the PR or changing the type later does not undo that. A changed type then fails staging deploys until the field is fixed through EmDash MCP.
- **Removed fields come back:** a field deleted through MCP is added again by the next deploy while its file still says `applyOnDeploy: true`. Remove the opt-in first.
- **Full local deploys:** a conflict is found after the Terraform apply, while Terraform's upload is live ([#116](https://github.com/cultpodcasts/freedomtimes/issues/116)). Fix it and finish with `-WorkerOnly`.
- **Same writes as MCP:** EmDash's `SchemaRegistry.createField` (field metadata and column). No hand-written SQL.
- **Same target protection as `emdash migrate`:** `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`, and in CI or for production-looking hosts `EMDASH_TARGET_FINGERPRINT` must match that URL. No new secrets. In deploys the pin comes from the same URL, so it does not prove which database that is: CI production relies on the backup-host and live provenance checks, which local production deploys do not run.
- **Skipped (with a WARNING) when the run takes no backup:** `-SkipTursoBackup`, the d1 content backend or `FT_SKIP_TURSO=1`. Deploying code that needs the field then needs a later normal deploy.
- **Rollback:** a Worker rollback leaves the added field in place; older code ignores it.

### Staging EmDash Turso secrets: scope, expiry and rotation

`TURSO_STAGING_EMDASH_DB_URL` and `TURSO_STAGING_EMDASH_DB_TOKEN` let **Deploy Worker to Staging** run without HCP Terraform Cloud (added in #209 while app.terraform.io was down). The rules:

- **Scope:** both are `staging` **environment** secrets (`gh secret set NAME --env staging`). Only the staging job declares `environment: staging`, so no other workflow or job can read them. Never set them at repo level. An environment secret shadows a repo secret with the same name, so set the environment one first, then delete any repo-level copy.
- **Expiry:** the token is a database JWT for `freedomtimes-emdash-staging` minted with `--expiration 90d`. Record the mint date and the expiry in the PR or issue that rotates it, and rotate before it lapses.
- **Never printed:** pipe `turso` straight into `gh secret set` (stdin). Do not echo, paste or commit the value.

Rotate (operator, Turso CLI authenticated with the platform API token, AGENTS.md §7; on Windows prefix the `turso` part with `wsl bash -lic "..."`):

```bash
turso db show freedomtimes-emdash-staging --url | gh secret set TURSO_STAGING_EMDASH_DB_URL --env staging --repo cultpodcasts/freedomtimes
turso db tokens create freedomtimes-emdash-staging --expiration 90d | gh secret set TURSO_STAGING_EMDASH_DB_TOKEN --env staging --repo cultpodcasts/freedomtimes
gh secret delete TURSO_STAGING_EMDASH_DB_TOKEN --repo cultpodcasts/freedomtimes   # only a leftover repo-level copy
```

**Revoking an old token:** Turso cannot revoke one JWT. `turso db tokens invalidate freedomtimes-emdash-staging` invalidates **every** token for the staging database: the staging Worker's runtime `TURSO_AUTH_TOKEN`, the Terraform-minted `turso_database_auth_token` and the `.env.dev` token as well as this secret. This doc's standing rule is not to do that casually (see the #140 row in the [Quick symptom index](#quick-symptom-index)). Do it only as a planned staging window: invalidate, mint a new expiring token into the secret (above), the `.env.dev` `TURSO_AUTH_TOKEN` and the Terraform token (a reviewed staging apply with `-replace=turso_database_token.emdash`), then redeploy staging so the Worker gets the new token. If the old token was never exposed, moving the secret to the environment and deleting the repo copy is enough: the old token then stays valid only until the next planned invalidate.

**When the token expires or is rejected:** the job takes the secrets path (both set) and the #140 token check (`Confirm-DeployStagingEmdashTursoToken`) stops the deploy before migrate. There is no `.env.dev` on the runner, so nothing falls back. Fix: rotate as above and re-run the job. Or, to go back to the Terraform path while HCP Terraform is healthy, delete **both** staging secrets (`gh secret delete NAME --env staging`): with either missing the job runs `Setup Terraform` and `terraform init` and reads the Terraform outputs.

`scripts/test-deploy-cloud-agent-guards.ps1` (CI Guards and the deploy job's no-secrets step) pins this path: with no Terraform outputs and no `.env.dev` the staging resolver uses the process `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` that the deploy step maps from these secrets, a process URL equal to `TURSO_PRODUCTION_EMDASH_DB_URL` still throws, and the workflow keeps the Terraform steps and the HCP Terraform token behind `use_secrets != 'true'`.

### Backups are never public

**Hard rule (P0).** This repository, its Actions logs, job summaries, artifacts and caches are public. Database backups must never be public in any form: no `.db` file, SQL dump, row data (post slugs, content, statuses, subscriber rows) or other backup content may be uploaded as an artifact, put in `actions/cache`, printed to a log or job summary, or committed. In CI the backup is always a Turso branch (`prod-rollback-*`, `staging-rollback-*`; older ones are `prod-backup-*`, `staging-backup-*`, `ci-rollback-*` / `ci-staging-backup-*`); only names, counts and hashes appear in public output. `turso db export` runs only on a workstation, into the git-ignored `.release/backups/`. `scripts/ci-check-no-public-backups.mjs` (in `ci-guards.yml` and before the first secret in `deploy-worker.yml`) fails CI when a workflow uploads or caches a `.db`/`.sql`/dump/backup-like or overly broad path, runs `turso db export` or a dump, writes `.release/backups/` to a job summary, or when git tracks a database or dump file. It is a cheap backstop, not a proof: review any new workflow step, and any script CI calls, against this rule.

### If the production job fails

Look at which step failed in the run:

- **Before or in the backup step** (install, `npm ci`, backup/verify): nothing was migrated or deployed. Production is unchanged. Fix the cause and re-run the job. `Refusing to back up (live Worker provenance, #148)` means the resolved source host is not the live Worker's DB (or the endpoint could not prove it); no branch was created. Treat a mismatch like the pre-deploy mismatch below (fix `TURSO_PRODUCTION_EMDASH_DB_*`, then re-run). If a `prod-backup-*` branch was created but not verified, it is not used; leave it for the retention script, which exports it to a local `.db` and removes it once it is past the production keep window ([§ Backup branch retention](#backup-branch-retention-143)).
- **In the deploy step, before `emdash migrate`** (the live Worker provenance check, build, the backup check, or the host check): nothing was migrated or deployed. A provenance **mismatch** means the live Worker uses a different DB from the one just backed up (typically a DR retarget without updating `TURSO_PRODUCTION_EMDASH_DB_*`): fix the secrets, then re-run. `Not a provenance bootstrap (#144)` means the live Worker answered 404 without proof that it predates the endpoint: find out why the live Worker has no endpoint (or why its commit can't be checked) before re-running; do not work around it. Otherwise fix the cause and re-run.
- **Post-deploy provenance check failed** (`Production deploy FAILED its post-deploy provenance check (#142)`): the new Worker is live and EmDash was migrated, but the new version did not report the backed-up DB host (or never answered). Treat it as the case below: roll back the Worker first, then investigate.
- **In the deploy step, after `emdash migrate`** (wrangler deploy, `--check`, secret verify): the schema may be migrated while the old or new Worker is live.
  1. Check the site and the step log. If the new Worker deployed but misbehaves, roll the Worker back to the previous version id from the job summary's deployments list: `npx --prefix web wrangler rollback <previous-version-id> --config web/wrangler.jsonc --env production` (run from a workstation with the production Cloudflare token). If that rolls back past the first deploy that shipped `/api/deploy-provenance.json`, the next production run's pre-deploy check sees a 404 from a pre-endpoint Worker and passes as a **bootstrap** (loud warning, live commit in the summary); that is expected after such a rollback.
  2. If content or schema is damaged, restore from the run's `prod-rollback-YYYYMMDD-HHMMSS` branch (job summary) per sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md): `pwsh ./scripts/disaster-recover-production-emdash.ps1 -AllowProduction -FromBranch <prod-rollback-stamp>` (retarget the Worker; do not overwrite named production first). Its safety backup of the current Worker DB runs the pre-backup live check (#148). If the site is down, so the check cannot answer, add `-SkipLiveProvenanceCheck` (an explicit opt-in the script forwards to the backup). Never add it for a host **mismatch** (the site is up and reads another DB: fix the secrets), and do not reach for `-SkipSafetyBackup`, which takes no backup at all. Then update the `TURSO_PRODUCTION_EMDASH_DB_*` secrets (see the invariant above).
  3. Re-deploy with the local fallback (`deploy-production-local.ps1 -WorkerOnly -AllowProduction`) or by re-running the job once fixed.

**Fallback:** the local scripts below do the same steps from a workstation. Use them when CI is unavailable, for full (Terraform) deploys, `-WorkersOnly` (scheduler), or when the operator asks.

---

## For AI agents

Read **`AGENTS.md`** first, then [§ Standard path](#standard-path-github-actions-deploy-workeryml) (web Worker deploys go through a PR), then this section if you need a local script, then run **one** script from the decision table below.

**Cloud Agents (Linux VM):** a **full staging stack** (Terraform + workers) is `pwsh ./scripts/deploy-staging-local.ps1` with **no** `-WorkerOnly` / `-WorkersOnly`. A **full production stack** (operator must ask) is `pwsh ./scripts/deploy-production-local.ps1` with **no** `-WorkerOnly`. Do not take the WorkerOnly path because this table also lists those flags. Do not repeat remaps by hand. Full deploy inits Terraform when `.terraform` is missing, retries apply once on plugin/lockfile mismatch (or missing providers), remaps `TF_TOKEN_APP_TERRAFORM_IO` and a short `CLOUDFLARE_API_TOKEN` stub, skips a production process Turso URL/token (`IgnoredProcessProductionShadow` even when Terraform URL wins), and prepends nvm Node **22.23.5** (throws on this VM if missing while `/exec-daemon` is on PATH). Staging `/` 1–3s with `Server-Timing` is success; a hang is 0-byte pending. If GitHub Apply to Staging / Android / iOS fail in ~3s with empty steps, that is an Actions billing lock (CA-09), not empty YAML; tell the operator, because the standard deploy also needs Actions. If a helper still fails: **`AGENTS.md`** Cloud Agents — do not write production Turso into `.env.dev`.

**Script entry points (repo root, `pwsh`):**

| Script | When |
|--------|------|
| `.github/workflows/deploy-worker.yml` | **Standard** web Worker deploy: PR → staging, merge to `main` → production backup + deploy ([§ Standard path](#standard-path-github-actions-deploy-workeryml)) |
| `scripts/deploy-staging-local.ps1` | Fallback: staging infra + web, or flags below |
| `scripts/deploy-production-local.ps1` | Fallback: local full production deploy or `-WorkerOnly` hotfix |
| `scripts/production-release.ps1` | **Legacy Terraform dispatch** (superseded by `deploy-worker.yml` for Worker deploys) — dispatches `terraform-production.yml` (not a local wrangler deploy). `-TerraformMode apply` is refused at the Worker script upload guard while the `holding_page` drift exists ([NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift)) |

**Not entry points — do not invoke directly:**

- `scripts/Deploy-EnvironmentCommon.ps1` — dot-sourced helpers only
- `scripts/terraform-run.ps1` — Terraform only; local deploy scripts call this internally on full deploy (including auto-init / one retry). Invoke it yourself only if you are running Terraform **without** `deploy-*-local.ps1`, or if apply still fails after that retry (**`AGENTS.md`** § Local deploy → Cloud Agents).

**GitHub PRs from a new cloud agent:** if PR create fails with `must be a collaborator`, do not stop. Prefer Cursor environment secret **`CULTPODCASTS_GH_TOKEN`** (90-day PAT; rotate before ~2026-11-29), else device-login as **CultPodcasts** — **[docs/CLOUD_AGENT_GITHUB_PR.md](../../docs/CLOUD_AGENT_GITHUB_PR.md)** and **`AGENTS.md`** §9.

**Guardrails before you run anything:**

1. **Production deploy** — Do not run `deploy-production-local.ps1` or `production-release.ps1` unless the operator explicitly asked in this chat. Production infra deploy is operator-controlled; **EmDash `content_publish`** is a separate hard rule (push notifications).
2. **Turso CLI** — **Linux Cloud VM:** native `turso` (`PATH` or `$HOME/.turso/turso`). Do not use `wsl`. Deploy runs `turso config set token` from `TURSO_PLATFORM_API_TOKEN` (else `TURSO_API_TOKEN` / `TF_VAR_turso_api_token` / non-JWT `TURSO_TOKEN`), then `turso auth whoami`. Never use `TURSO_AUTH_TOKEN` (database JWT). **Windows:** `wsl bash -lic "turso auth whoami"`. If no platform token and whoami fails: **STOP**; Linux `turso auth login`, Windows `wsl bash -lic "turso auth login"`.
3. **Turso rollback checkpoint** — every web-Worker deploy (full or `-WorkerOnly`) backs up EmDash Turso **before** `emdash migrate`. Production: a Turso branch (`prod-rollback-*`; local runs also export a `.db` to `.release/backups/`). Staging: in CI (`deploy-worker.yml`, `-TursoBranchBackup`) a `staging-backup-YYYYMMDD-HHMMSS` Turso branch, no file ([§ Standard path](#standard-path-github-actions-deploy-workeryml)); local `deploy-staging-local.ps1` without that switch uses `turso db export` to `.release/backups/` (database name = `TF_VAR_TURSO_DATABASE_NAME_STAGING` if set, otherwise the Terraform staging `turso_database_name` default; that env key is optional). Do not abort because process `TURSO_DATABASE_URL` equals production. `Select-StagingEmdashTursoUrl` skips that process URL (hint match or `*-emdash-production-*`) and still flags `IgnoredProcessProductionShadow` when Terraform URL wins so process JWT is not used. **Never** copy the process production pair into `.env.dev`. Resolve **throws** if the selected Terraform or `.env.dev` URL is production. Cloud Agents: **`AGENTS.md`**. Pass `-SkipTursoBackup` only when the operator **explicitly** orders skip (no 24h-file requirement; `-WorkerOnly`/`-WorkersOnly` also skip emdash migrate).
4. **EmDash content/schema** — Deploy scripts do not promote CMS content. Use EmDash MCP for stored PT JSON; see `AGENTS.md` § EmDash MCP.
5. **CLI auth** — On wrangler, gh, terraform, or turso auth failure: **STOP**, name the CLI and auth command, wait for operator.

### Promote backup gate without production wrangler

Promote used to need only a fresh (24h) verified backup record (`verification.pass` and age; no provenance check). Agents couldn't make one without production wrangler, because the backup resolved its source through the production Worker proxy (wrangler `getPlatformProxy`), so on 14 Dec 2026 promote ran with `--skip-backup-verify`. The gate is now **stricter**: a fresh, verified backup also needs a **proven** source ([`web/scripts/lib/backup-metadata-gate.mjs`](../scripts/lib/backup-metadata-gate.mjs)), by one of:

- `resolveSource` `wrangler-getPlatformProxy-production` (Jon's machine), or
- `liveProvenanceCheck: match`: the backed-up host hash equals `tursoHostSha256` from the public `/api/deploy-provenance.json` ([#148](https://github.com/cultpodcasts/freedomtimes/issues/148)), and the branch source is the database that host names.

**Behaviour change:** an env-fallback backup (wrangler resolve failed and fell back to `TURSO_PRODUCTION_EMDASH_DB_URL`) whose live check was `skipped` or `bootstrap` **no longer counts**, even when verified. Records dated more than 5 minutes in the future are refused too. If promote refuses on Jon's machine after a wrangler fallback, re-run the backup without `-SkipLiveProvenanceCheck` (or with `-NoWorkerProxy`).

The agent path is `pwsh ./scripts/backup-production-emdash.ps1 -AllowProduction -NoWorkerProxy -UseNativeTurso -SkipFileExport`. `promote-post-with-backup-gate.ps1` takes it **by default** on Linux/macOS and whenever `CI` or `CURSOR_AGENT` is set; on Windows (Jon's MSI) it keeps the Worker proxy path (`-NoWorkerProxy` / `-UseWorkerProxy` force either). `-NoWorkerProxy` resolves from `TURSO_PRODUCTION_EMDASH_DB_URL`/`TOKEN` (see [Local backup credentials](#local-backup-credentials-envdev)); refuses `-SkipLiveProvenanceCheck`, a `bootstrap` outcome, `-DatabaseNameOverride` (and a `TURSO_PRODUCTION_EMDASH_DB_NAME` that isn't the host's database), and a D1 production backend (that backup is `wrangler d1 export --remote`); implies `-SkipFileExport`, so it exports nothing: the Turso branch is the backup ([§ Backups are never public](#backups-are-never-public)); and records `resolveMode: env-no-worker-proxy`. No Cloudflare token, no new secret.

The wrapper runs the weekly slug guard (`promote-post-staging-to-production.mjs --slug-guard-only`, read-only) **before** any backup. `--skip-backup-verify="<reason>"` (or `FT_SKIP_BACKUP_REASON`) stays for emergencies only: refused without a reason and on GitHub Actions, prints a boxed banner before and after the write, and writes `.release/rollback-branches/<stamp>-SKIPPED-<collection>-<slug>.json`, which later gate output lists (`recentBackupSkips`). Runbook: [`CONTENT_PROMOTION_RUNBOOK.md` § Production backup verify](../CONTENT_PROMOTION_RUNBOOK.md#production-backup-verify-promote-gate).

### Which script for which goal

```
Need to deploy?
├── Web Worker app code (standard) → PR to main (deploy-worker.yml deploys staging);
│   operator merges → deploy-worker.yml backs up + deploys production
├── Staging (local fallback)
│   ├── Infra changed (Terraform, Auth0, Turnstile, routes) → deploy-staging-local.ps1 (full)
│   ├── App code only, web Worker → deploy-staging-local.ps1 -WorkerOnly
│   └── App code, web + scheduler (no Terraform) → deploy-staging-local.ps1 -WorkersOnly
├── Production (local fallback, operator asked)
│   ├── Infra + web, local → deploy-production-local.ps1 (auto Turso checkpoint)
│   └── Web Worker hotfix only → deploy-production-local.ps1 -WorkerOnly -AllowProduction
└── Legacy Terraform dispatch → production-release.ps1 -AllowProduction
    (refused while the holding_page drift exists; see PRODUCTION_RELEASE_RUNBOOK)
```

| Goal | Command |
|------|---------|
| **Standard:** staging then production web Worker | PR to `main` → `deploy-worker.yml` staging job; operator merges → production job |
| Full staging (Terraform + web worker) | `pwsh ./scripts/deploy-staging-local.ps1` |
| Staging web worker only | `pwsh ./scripts/deploy-staging-local.ps1 -WorkerOnly` |
| Staging web + scheduler (no Terraform) | `pwsh ./scripts/deploy-staging-local.ps1 -WorkersOnly` |
| Full production local (Terraform + web; auto Turso checkpoint) | `pwsh ./scripts/deploy-production-local.ps1` |
| Production web worker only | `pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction` |
| Dry-run production worker deploy (live secret names, no build) | `pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction -DryRun` |
| Legacy Terraform dispatch (not the standard path; refused while the `holding_page` drift exists) | `pwsh ./scripts/production-release.ps1 -TerraformMode apply -Watch -AllowProduction` |

When a deploy **fails**, use the [Quick symptom index](#quick-symptom-index) and sections below — do not switch scripts unless the decision table says a different entry point fits the goal.

---

## Local deploy scripts

Entry points live under `scripts/`. Shared helpers are in `Deploy-EnvironmentCommon.ps1` (dot-sourced only — **not** an entry point). The step matrix is also in that file's header comment.

### Quick reference

| Script | Use when | Terraform | Workers deployed | Build version |
|--------|----------|-----------|------------------|---------------|
| `deploy-staging-local.ps1` | Full staging (infra + web) | Yes | Web (`freedomtimes-staging`) | `<base>-local.<sha7>` |
| `deploy-staging-local.ps1 -WorkerOnly` | Web worker only; infra already applied | No | Web | `<base>-local.<sha7>` |
| `deploy-staging-local.ps1 -WorkersOnly` | App code; web + scheduler | No | Web + scheduler | `<base>-local.<sha7>` |
| `deploy-production-local.ps1` | Full production (infra + web) | Yes | Web (`freedomtimes`) | `<base>-local.<sha7>` |
| `deploy-production-local.ps1 -WorkerOnly` | Production web only | No | Web | `<base>-local.<sha7>` |

**EmDash 0.38 → 1.0.1:** required code changes, release notes that need an operator action, and the staging-first migrate order are in **[EMDASH_1_0_UPGRADE.md](EMDASH_1_0_UPGRADE.md)**. Web Worker deploys go through [`deploy-worker.yml`](#standard-path-github-actions-deploy-workeryml), with the local scripts as fallback. Do not connect Cloudflare Workers Builds to GitHub for `freedomtimes` or `freedomtimes-staging`.

**EmDash core schema (not `pt:migrate`, not tips/subscriptions SQL):** after Turso backup and `npm run build`, local deploy applies `npx emdash migrate` (non-interactive, `--expected-target-fingerprint`), then wrangler of **that same build**, then `npx emdash migrate --check`. The legacy Terraform dispatch (`terraform-*.yml` apply with `*_worker_deploy=true`) still requires a pre-reviewed GitHub secret (`EMDASH_TARGET_FINGERPRINT_STAGING` / `EMDASH_TARGET_FINGERPRINT_PRODUCTION`) mapped to `EMDASH_TARGET_FINGERPRINT`. The standard `deploy-worker.yml` path and local `deploy-*-local.ps1` both pin process `EMDASH_TARGET_FINGERPRINT` from same-run `--status` after build; do not invent those names as Cursor secrets. Staging/production runtime is `migrations: { runtime: "check", dev: "auto" }` in `web/astro.config.ts` — first-request auto-migrate is off. `astro dev` stays `dev: "auto"` and refuses production-looking `TURSO_*` hosts.

**Production Turso rollback:** full deploy **and** `-WorkerOnly` create a **verified Worker-resolved** backup **before** migrate (except `-UseFreshTursoCheckpoint`, used only by `deploy-worker.yml` after its own verified backup step) (`scripts/backup-production-emdash.ps1` — WSL Turso on Windows; native `turso` on Linux). Do **not** assume named `freedomtimes-emdash-production`. Skipped for `-DryRun`. `-SkipTursoBackup` is allowed only when `.release/rollback-branches/` has metadata newer than 24h from a matching or **verified** Worker-resolved backup. Backup log: a local backup writes `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` and a CI backup does not; committing or adding that log is a manual follow-up on both paths ([§ Standard path](#standard-path-github-actions-deploy-workeryml)). Disaster recovery (canonical): sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md).

**Legacy Terraform dispatch path (not the standard Worker deploy; that is [`deploy-worker.yml`](#standard-path-github-actions-deploy-workeryml)):** `production-release.ps1 -TerraformMode apply` dispatches `terraform-production.yml` with `production_worker_deploy=true` — see [PRODUCTION_RELEASE_RUNBOOK.md](../../PRODUCTION_RELEASE_RUNBOOK.md). When it is allowed to run, that apply dispatch creates a recoverable Turso rollback branch (metadata uploaded as a workflow artifact + job summary), applies tips/subscriptions/scheduler SQL, applies core migrate, deploys, then `--check`; it is refused while the `holding_page` drift exists (see the end of this paragraph). Push to `main` and `-TerraformMode plan` are **plan-only** (Terraform plan + plan guards; no SQL, no EmDash migrate apply/check, no wrangler). EmDash migrate + `--check` stay on [`deploy-worker.yml`](#standard-path-github-actions-deploy-workeryml) (or on this workflow only when `*_worker_deploy=true`). CI never applies a plan that re-uploads the Worker script: while the `holding_page` drift exists (after every local deploy), the apply dispatch stops at `Guard Worker Script Upload Plan` before anything changes ([NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift), #116), so Worker deploys use `deploy-worker.yml` (or the local fallback `pwsh ./scripts/deploy-production-local.ps1`, [PRODUCTION_RELEASE_RUNBOOK.md §2b](../../PRODUCTION_RELEASE_RUNBOOK.md#2b-local-production-deploy-fallback)) instead. Section 1 remains the operator-facing record for content promotion and for local schema work that is not going through this dispatch.

### Prerequisites (all local deploy scripts)

- Repo-root `.env.dev` populated (see [`.env.dev.example`](../../.env.dev.example), [ENVIRONMENT_SETUP.md](../../ENVIRONMENT_SETUP.md))
- `pwsh` (PowerShell 7+), Node **>=22.23.5** / npm in `web/` (EmDash 0.35 needs `registerHooks`; 22.14.0 is not enough), wrangler auth (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`)
- Push secret preflight runs first on staging and production deploy scripts (VAPID + FCM — see [FCM keys (deploy preflight)](#fcm-keys-deploy-preflight))

### `deploy-staging-local.ps1`

**Flags:** `-WorkerOnly`, `-WorkersOnly`, `-SyncCloudflareWorkerSecrets`, `-SkipTursoBackup`, `-TursoBranchBackup`

**Full deploy (default) — step order:**

1. Push secrets preflight (`Assert-StagingPushSecretsReady`)
2. Turso EmDash export (`turso db export` via WSL on Windows / native `turso` on Linux → `.release/backups/`)
3. Build (`npm run build` in `web/`; stamps the [build version](#build-version-stamped-at-deploy-time), never edits `web/package.json`; writes `.emdash/migrations.json`; Turso creds from Terraform / `.env.dev`). It runs **before** the apply ([#116](https://github.com/cultpodcasts/freedomtimes/issues/116)): a build failure stops the deploy before anything is applied
4. Terraform apply (`terraform-run.ps1 -Environment staging -Operation apply -LoadEnvFiles -AutoApprove`). From here until step 9 the live Worker may be Terraform's single-module re-upload ([NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift))
5. Resolve the Turso build credentials again; stop (nothing migrated or deployed) if the apply changed the EmDash DB URL the build used
6. Verify Auth0 staging credentials in `.env.dev` match Terraform output
7. Enforce publish-only collection `supports` for `posts` / `pages` (EmDash SQL)
8. Sync Cloudflare Worker secrets (`set-github-secrets.ps1 -Target Staging -SyncCloudflareWorkerSecrets`)
9. `npx emdash migrate` (core schema; fingerprint from `--status --json`), then add [schema fields](#schema-fields-from-source-392)
10. Deploy web worker (`npx wrangler deploy --config .\web\wrangler.jsonc --env staging` from repo root)
11. `npx emdash migrate --check`
12. Post-deploy secret verify (required Auth0 + EmDash secrets on worker)

**`-WorkerOnly`:** skips Terraform and infra steps unless `-SyncCloudflareWorkerSecrets`. Default still runs Turso export, then build → migrate → wrangler → `--check`. `-SkipTursoBackup` skips the export with no 24h-file requirement and also skips emdash migrate apply/check (Worker hotfix). Runtime still uses Cloudflare `TURSO_*` secrets. Does **not** deploy the scheduler worker or Azure Function App.

**`-WorkersOnly`:** skips Terraform unless `-SyncCloudflareWorkerSecrets`. Same backup → build → migrate → web deploy → `--check`, then scheduler deploy. No post-deploy secret verify.

`-WorkerOnly` and `-WorkersOnly` are mutually exclusive.

```powershell
pwsh ./scripts/deploy-staging-local.ps1
pwsh ./scripts/deploy-staging-local.ps1 -WorkerOnly
pwsh ./scripts/deploy-staging-local.ps1 -WorkerOnly -SkipTursoBackup
pwsh ./scripts/deploy-staging-local.ps1 -WorkerOnly -SyncCloudflareWorkerSecrets
pwsh ./scripts/deploy-staging-local.ps1 -WorkersOnly
pwsh ./scripts/deploy-staging-local.ps1 -WorkersOnly -SyncCloudflareWorkerSecrets
```

### `deploy-production-local.ps1`

**Flags:** `-WorkerOnly`, `-AllowProduction` (required with `-WorkerOnly`), `-SyncCloudflareWorkerSecrets`, `-SkipTursoBackup`, `-DryRun`

**Full deploy (default) — step order:**

1. Push secrets preflight (`Assert-ProductionPushSecretsReady`)
2. Turso production rollback checkpoint (`backup-production-emdash.ps1` — Worker-resolved; WSL Turso on Windows / native `turso` on Linux; skipped entirely when `-SkipTursoBackup`)
3. Build (stamps the [build version](#build-version-stamped-at-deploy-time), never edits `web/package.json`; writes `.emdash/migrations.json`). It runs **before** the apply ([#116](https://github.com/cultpodcasts/freedomtimes/issues/116)): a build failure stops the deploy before anything is applied
4. Terraform apply. From here until step 9 the live Worker may be Terraform's single-module re-upload ([NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift))
5. Resolve the Turso build credentials again; stop (nothing migrated or deployed) if the apply changed the EmDash DB URL the build used
6. Write Auth0 production credentials from Terraform output into `.env.dev`, then verify
7. Sync Cloudflare Worker secrets (`set-github-secrets.ps1 -Target Production -SyncCloudflareWorkerSecrets -AllowProduction`)
8. `npx emdash migrate` (core schema), then add [schema fields](#schema-fields-from-source-392)
9. Deploy web worker (`--env production`)
10. `npx emdash migrate --check`
11. Post-deploy secret verify

**`-WorkerOnly`:** requires `-AllowProduction`. Default still runs the Turso rollback checkpoint. `-SkipTursoBackup` skips the checkpoint with no 24h-file requirement and also skips emdash migrate apply/check (Worker hotfix). Resolves Turso creds for build; the worker keeps existing Cloudflare `TURSO_*` secrets at runtime. `-DryRun` skips backup, migrate, build, and deploy after listing live Worker secret **names**.

```powershell
pwsh ./scripts/deploy-production-local.ps1
pwsh ./scripts/deploy-production-local.ps1 -SkipTursoBackup
pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction
pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction -SkipTursoBackup
pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction -DryRun
pwsh ./scripts/deploy-production-local.ps1 -WorkerOnly -AllowProduction -SyncCloudflareWorkerSecrets
```

`-SyncCloudflareWorkerSecrets` needs `.env.production` (CA-25). On Cloud VMs that file is usually missing; skip the flag. Scripts now skip sync when the overlay file is absent.

### `Deploy-EnvironmentCommon.ps1`

Dot-sourced by `deploy-staging-local.ps1` and `deploy-production-local.ps1` only. Contains shared step functions and the step matrix table in the file header. **Do not invoke directly.**

### When NOT to use these scripts

| Situation | Use instead |
|-----------|-------------|
| EmDash content promotion staging → production | [CONTENT_PROMOTION_RUNBOOK.md](../CONTENT_PROMOTION_RUNBOOK.md) + EmDash MCP |
| Production EmDash outage / rollback | Sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md) |
| Schema-only changes without Worker deploy | EmDash CLI / MCP; optional `terraform-run.ps1` if infra changed |
| Terraform plan/validate only (no deploy) | `scripts/terraform-run.ps1 -Operation plan\|validate` |
| Official production release on `main` | `production-release.ps1` — [PRODUCTION_RELEASE_RUNBOOK.md](../../PRODUCTION_RELEASE_RUNBOOK.md) |
| Staging destroyed / recovery checklist | [STAGING_RECOVERY.md](../../STAGING_RECOVERY.md) (calls `deploy-staging-local.ps1`) |
| Secret sync only (no build/deploy) | `set-github-secrets.ps1 -SyncCloudflareWorkerSecrets` |

---

## Table of contents

- [EmDash 1.5.0 upgrade (migrations 092–097)](#emdash-150-upgrade-migrations-092097)
- [EmDash 1.6.0 upgrade (migration 098 + media repair-usage)](#emdash-160-upgrade-migration-098--media-repair-usage)
- [EmDash 1.7.0 upgrade (migration 099 editorial comments)](#emdash-170-upgrade-migration-099-editorial-comments)
- [EmDash 1.7.1 upgrade (migration 100 options prefix index)](#emdash-171-upgrade-migration-100-options-prefix-index)
- [EmDash 1.8.0 upgrade (migrations 101, 102)](#emdash-180-upgrade-migrations-101-102)
- [For AI agents](#for-ai-agents)
- [Local deploy scripts](#local-deploy-scripts)
- [When NOT to use these scripts](#when-not-to-use-these-scripts) *(in Local deploy scripts section)*
- [EmDash MCP failure (AI agents)](#emdash-mcp-failure-ai-agents)
- [FCM keys (deploy preflight)](#fcm-keys-deploy-preflight)
- [Auth0 env sync skipped](#auth0-env-sync-skipped)
- [Turso EmDash secrets after worker rename](#turso-emdash-secrets-after-worker-rename)
- [Production deploy without Terraform apply](#production-deploy-without-terraform-apply)
- [Wrangler deploy working directory](#wrangler-deploy-working-directory)
- [Terraform worker script lifecycle](#terraform-worker-script-lifecycle)
- [Cloudflare API token vs Wrangler OAuth](#cloudflare-api-token-vs-wrangler-oauth)
- [Build version (stamped at deploy time)](#build-version-stamped-at-deploy-time)
- [Turso rollback checkpoint (production deploy)](#turso-rollback-checkpoint-production-deploy)
- [Quick symptom index](#quick-symptom-index)

---

## EmDash 1.5.0 upgrade (migrations 092–097)

EmDash 1.5.0 ([PR #194](https://github.com/cultpodcasts/freedomtimes/pull/194)) adds core migrations `092_plugin_kv_options`, `093_menu_item_orphans`, `094_media_usage_file_url_reindex`, `095_plugin_storage_unique_scope`, `096_revision_kind_and_editors` and `097_room_storage`. The 1.5.0 notes say 092 must not run while older builds still serve traffic (no rolling deploy), and that 095 needs a maintenance window. The standard path ([§ Standard path](#standard-path-github-actions-deploy-workeryml)) does not take a window: it runs backup, then `emdash migrate`, then `wrangler deploy`, while the old Worker (and its crons) keeps serving until the deploy. That order is safe for Freedom Times **only if both migrations have nothing to move**, which the read-only queries below check.

**What the two migrations touch** (from `node_modules/emdash/dist/runner-*.mjs`, 1.5.0):

- **092** copies `_plugin_storage` rows where `collection = '__kv'` and `substr(id, 1, 9) <> 'settings:'` (sandboxed plugin KV) into `options`. It touches nothing else.
- **095** rewrites only the `_plugin_indexes` rows where `index_name LIKE 'uidx_plugin_%'` (plugin storage unique indexes), and the matching indexes on `_plugin_storage`.

All three Freedom Times plugins are `format: 'native'` (no `sandboxed: []`), and none declares `storage` indexes. So both counts should be 0.

**Read-only check (SELECT only, no writes).** Save as a `.sql` file and run `turso db shell <db> < file.sql` (on Windows: `wsl bash -lic 'turso db shell <db> < /mnt/c/.../file.sql'`):

```sql
SELECT 'q092_kv_rows' AS k, COUNT(*) AS n FROM _plugin_storage WHERE collection = '__kv' AND substr(id, 1, 9) <> 'settings:'
UNION ALL SELECT 'q095_uidx_rows', COUNT(*) FROM _plugin_indexes WHERE index_name LIKE 'uidx_plugin_%'
UNION ALL SELECT 'plugin_storage_total', COUNT(*) FROM _plugin_storage
UNION ALL SELECT 'plugin_indexes_total', COUNT(*) FROM _plugin_indexes;
SELECT name FROM _emdash_migrations WHERE name >= '090' ORDER BY name;
```

| Database | Checked | `q092_kv_rows` | `q095_uidx_rows` | `_plugin_storage` total | `_plugin_indexes` total | Applied up to |
|---|---|---|---|---|---|---|
| `freedomtimes-emdash-staging` | 15 Nov 2026, about 22:25 GMT (agent, read-only) | 0 | 0 | 0 | 0 | `091_redirect_artifacts` (092–097 pending; applied by the PR #194 staging deploy at 23:52 GMT, `Pending: none`) |
| `freedomtimes-emdash-production` | 15 Nov 2026, 23:58 GMT (agent, read-only SELECT via `turso db shell`, at Jon's request on PR #194) | 0 | 0 | 0 | 0 | `091_redirect_artifacts` (092–097 pending) |

Against production this is SELECT-only and runs only when Jon asks for it; he checks the result before he approves the **Review deployments** gate of the production job ([§ Production gating](#standard-path-github-actions-deploy-workeryml)). Agents never approve the production Review deployments gate; only Jon does.

**If both production counts are 0**, 092 and 095 are no-ops (they find no rows and create no indexes). The standard backup → migrate → deploy order is then safe for this upgrade, and the merge can go through the normal production job.

**If either production count is non-zero**, do not approve the production job. Use a maintenance window instead:

1. Agree the window with Jon. Keep the PR unmerged until then (or merge, and leave the production run waiting at **Review deployments** until the window starts).
2. At the start of the window, stop writes through the old Worker: no editor or agent publishes, edits or changes plugin settings until step 5 (publishing is what fires the auto-post and social-share hooks). The job takes the verified backup as usual.
3. Approve the production job (or run `deploy-production-local.ps1 -WorkerOnly -AllowProduction`). It backs up, runs `emdash migrate` (092–097), then deploys 1.5.0.
4. Check the migration log for `[plugin-kv-migration] Conflicting KV values` warnings (092) and any `Failed to scope plugin storage unique index` error (095). On an error, follow [§ If the production job fails](#if-the-production-job-fails): restore from the run's `prod-rollback-*` branch rather than re-running migrate by hand.
5. Smoke-test the site and the editor, then end the window.

Staging follows the same rule: its counts are 0, so its normal PR deploy (backup branch, migrate, deploy) is fine.

---

## EmDash 1.6.0 upgrade (migration 098 + media repair-usage)

EmDash 1.6.0 ([PR #201](https://github.com/cultpodcasts/freedomtimes/pull/201)) adds core migration `098_user_last_login` and a one-time media usage repair step. Keep `emdash`, `@emdash-cms/cloudflare`, and the `@cloudflare/kumo` peer on the versions pinned in `web/package.json` (lockstep tests in `web/scripts/test-cloudflare-bundle-patches.mts`).

### Migration 098 (`users.last_login_at`)

Source: `node_modules/emdash/src/database/migrations/098_user_last_login.ts`.

- Adds nullable text column `users.last_login_at` when it is missing (`columnExists` guard → idempotent `ADD COLUMN`).
- No data rewrite, no index rebuild, no plugin storage moves.
- Safe for the standard backup → `emdash migrate` → `wrangler deploy` order ([§ Standard path](#standard-path-github-actions-deploy-workeryml)). No maintenance window.

### Staging evidence (PR #201)

Staging Deploy Worker run on `94ff9b7` (30 Nov 2026, job [46403966437](https://github.com/cultpodcasts/freedomtimes/actions/runs/46403966437)):

- `FT_CONTENT_BACKEND (staging): turso; Turso steps enabled`
- Migrate applied `098_user_last_login`, then `Pending: none` / `Unknown applied: none`
- Post-deploy `emdash migrate --check` also reported `Pending: none` through `098_user_last_login`

Production will run the same migrate on merge after Jon approves **Review deployments**.

### One-time post-production: media usage repair

After production is on 1.6.0, run **once**:

```bash
cd web
npx emdash media repair-usage --all
```

Or MCP `media_usage_repair` with scope all (same EmDash path). CLI source: `node_modules/emdash/src/cli/commands/media.ts` (`repair-usage`).

**Quiet-writes caveat:** the CLI treats `partial` / `stale` as exit 0 and warns when another writer, repair, or stale marker won the race. Prefer a quiet editorial window; automation should pass `--json` and parse `status`. Rerun when writes are quiet if the summary reports `stale` or `partial`.

Do not skip this after the first production 1.6.0 deploy — the checklist lives here so it survives after the PR description is archived.

---

## EmDash 1.7.0 upgrade (migration 099 editorial comments)

EmDash 1.7.0 adds core migration `099_editorial_comments` (editorial comment threads for staff). `emdash`, `@emdash-cms/cloudflare` (1.7.0, peer-pinned to `emdash`) and `@emdash-cms/plugin-embeds` (0.1.61) move together; `@cloudflare/kumo` stays on 2.19.0 because the adapter peer pin is still 2.19.0.

### Migration 099

Source: `node_modules/emdash/src/database/migrations/099_editorial_comments.ts`.

- Creates two new tables with `ifNotExists`: `_emdash_editorial_threads` and `_emdash_editorial_comments` (cascade on thread delete; `users` references `ON DELETE SET NULL`), plus five indexes. Idempotent.
- No change to existing tables, no data rewrite, no plugin storage moves. The site never renders the threads (staff-only), so public pages are unaffected.
- Safe for the standard backup, `emdash migrate`, `wrangler deploy` order ([§ Standard path](#standard-path-github-actions-deploy-workeryml)). No maintenance window. Rollback: restore the pre-migrate backup, or drop the two tables (the 1.6.0 code never reads them).
- New permissions `editorial:comment` (Contributor and up) and `editorial:manage` (Editor and up) ship in `@emdash-cms/auth`. Nothing to configure.

### Site code re-verified for 1.7.0

- `web/src/lib/content/homepage-entries.ts` mirrors the collection loader query. `loader.ts` 1.6.0 to 1.7.0 differs only by a `__proto__` key guard in the draft-copy helper and a locale-first ORDER BY on the translation-group id lookup. The plain collection query (deleted_at IS NULL, status, locale, ORDER BY) is unchanged, so the verified range is widened to `>=1.4.0 <1.8.0`.
- `scripts/patch-emdash-turso-search-sql.mjs` still matches the 1.7.0 FTS SQL (build fails if not).
- Bundle patch registry: the required publish-error patch still matches once; the obsolete entries' regression needles are absent from 1.7.0 and their verified range is widened to `<1.8`.

---

## EmDash 1.7.1 upgrade (migration 100 options prefix index)

EmDash 1.7.1 is a patch release. `emdash` and `@emdash-cms/cloudflare` (1.7.1, peer-pinned to `emdash` 1.7.1) and `@emdash-cms/plugin-embeds` (0.1.62) move together; `@cloudflare/kumo` stays on 2.19.0 because the adapter peer pin is still 2.19.0. Release notes: https://github.com/emdash-cms/emdash/releases/tag/emdash%401.7.1

### Migration 100

Source: `node_modules/emdash/src/database/migrations/100_options_prefix_index.ts`.

- Creates one index, `idx_options_name_nocase`, on `options(name COLLATE NOCASE)` with `ifNotExists` (SQLite/libSQL/D1 only). Idempotent.
- No table or data change. It lets prefix lookups of plugin settings and other options avoid a full-table scan.
- The site runs EmDash migrations in `runtime: 'check'` mode. In that mode the upgraded Worker refuses to initialise while a migration is pending, so the deploy must apply 100 (backup, `emdash migrate`, `wrangler deploy`, the standard order) before the new Worker serves traffic. No maintenance window.
- Rollback: restore the pre-migrate backup, or drop the index (1.7.0 code does not use it).

### Behaviour changes worth knowing

- The EmDash CLI and `EmDashClient` now follow redirects only when they stay on the same origin, and no longer forward the stored token across a redirect to another scheme, host or port. If a site URL redirects (for example `http` to `https` or bare host to `www`), pass the final URL with `--url` / `EMDASH_URL` and log in again for it.
- CLI logins for `localhost` / `127.0.0.1` are now stored per exact scheme, host and port.
- Media uploads (`POST /_emdash/api/media`, `PUT /_emdash/api/media/{id}/replace`) now count the whole multipart body against `maxUploadSize` (50 MB default) plus 64 KB, and return 413 above it. Official OG cards (200–600 KB) are far below this.
- On Cloudflare, client IP for rate limits now comes from `CF-Connecting-IP` (or `trustedProxyHeaders`), not implicitly from `X-Forwarded-For`. Requests through Cloudflare's edge always carry `CF-Connecting-IP`.
- Cloudflare image renditions now honour Astro `fit` and single-keyword `position`; cached renditions refresh by ETag.

### Two wrangler copies after the 1.7.1 refresh

- Build: `@cloudflare/vite-plugin` 1.72.2 pins its own `wrangler` 4.171.0 (with `miniflare` 5.20261201.0-beta and `workerd` 1.20261201.1).
- Deploy: `npx wrangler` (including `wrangler deployments list`) resolves to the hoisted `wrangler` 4.173.1 (`miniflare` 5.20261208.1, `workerd` 1.20261208.1). Both `workerd` versions are in the `allowScripts` list in `web/package.json`; add the new one whenever a bump nests another.
- wrangler 4.173 needs Node >= 22.19 (Undici 8). `engines.node` (>=22.23.5) and the CI workflows already meet this; an older Node 22 on a developer machine would fail at deploy time, not at build time.
- Do not assume a single wrangler version in the next bump; check both with `npm ls wrangler`.

### Site code re-verified for 1.7.1

- `node_modules/emdash/src/loader.ts` is byte-identical between 1.7.0 and 1.7.1, so the homepage mirror (`web/src/lib/content/homepage-entries.ts`) needs no change; 1.7.1 is inside the verified range `>=1.4.0 <1.8.0`.
- `scripts/patch-emdash-turso-search-sql.mjs` still matches the 1.7.1 FTS SQL.
- Bundle patch registry: the required publish-error patch still matches once; the obsolete entries are still obsolete on 1.7.1.

---

## EmDash 1.8.0 upgrade (migrations 101, 102)

EmDash 1.8.0 is a minor release. `emdash` and `@emdash-cms/cloudflare` (1.8.0, peer-pinned to `emdash` 1.8.0) and `@emdash-cms/plugin-embeds` (0.1.63, which now requires `emdash` >= 1.8.0) move together; `@cloudflare/kumo` stays on 2.19.0 because the adapter peer pin is still 2.19.0. `astro` lockfile is 7.5.2 within `^7.4.12`. `@astrojs/cloudflare` stays on 14.x: 15.0.0 replaces Wrangler with the `cf` CLI and `cloudflare.config.ts`, which would clash with the current Wrangler/Terraform deploy path. Release notes: https://github.com/emdash-cms/emdash/releases/tag/emdash%401.8.0

### Migrations 101 and 102

Sources: `node_modules/emdash/src/database/migrations/101_verify_setup_owner_email.ts` and `102_comments_content_order_index.ts`.

- **101** marks the site owner verified when that first user is still an admin, has a passkey, has no linked provider account, and is not an AT Protocol placeholder address. No schema change. At most one row. Safe to rerun. Rollback does not unverify the owner.
- **102** creates `idx_comments_content_order` on `_emdash_comments(collection, content_id, status, created_at, id)` with `ifNotExists`, then drops the older `idx_comments_content` index. Public comment listing on SQLite/D1 uses the new index. Rollback recreates the old index and drops the new one.
- The site runs EmDash migrations in `runtime: 'check'` mode. In that mode the upgraded Worker refuses to initialise while a migration is pending, so the deploy must apply 101 and 102 (Turso backup, `emdash migrate`, `wrangler deploy`, the standard order) before the new Worker serves traffic. No maintenance window.
- Staging and production both need that backup → migrate → deploy sequence. This PR's staging job is the first place 101/102 run; production waits for merge and Jon's Review deployments approval.

### Behaviour changes worth knowing

- Session cookie: this site sets `session.cookie.name` to `astro-session` in `web/astro.config.ts`, so EmDash 1.8.0 keeps that name rather than switching to `__Host-astro-session`.
- LiveSearch / MCP search: upstream PR #5434 replaced `json_group_array(name ORDER BY cid)` with an ordered subquery. `scripts/patch-emdash-turso-search-sql.mjs` is now a no-op guard: it succeeds on the 1.8.0 SQL and fails the build if the old ordered aggregate returns.
- Plugin hook contracts, `__Host-` cookies for OAuth/setup/preview when `siteUrl` is https, request body limits, and outbound HTTP checks are upstream 1.8.0 changes. Freedom Times plugins are native and do not read hook `byline` fields.

### Two wrangler copies after the 1.8.0 refresh

- Build: `@cloudflare/vite-plugin` 1.72.2 still pins its own `wrangler` 4.171.0 (with `miniflare` 5.20261201.0-beta and `workerd` 1.20261201.1).
- Deploy: hoisted `wrangler` 4.173.1 (`miniflare` 5.20261208.1, `workerd` 1.20261208.1). Both `workerd` versions remain in the `allowScripts` list in `web/package.json`.
- Check both with `npm ls wrangler` on the next bump.

### Site code re-verified for 1.8.0

- `web/src/lib/content/homepage-entries.ts` mirrors the collection loader query. `loader.ts` 1.7.1 to 1.8.0 changes taxonomy hydration, staged-slug reads, and the taxonomy-pivot path. The plain collection query (deleted_at IS NULL, status, locale, ORDER BY) is unchanged, so the verified range is widened to `>=1.4.0 <1.9.0`.
- `scripts/patch-emdash-turso-search-sql.mjs` recognises the 1.8.0 FTS SQL and no-ops; the build fails if the old ordered-aggregate SQL returns.
- Bundle patch registry: the required publish-error patch still matches once (`message: "Failed to publish content"` is unchanged); the obsolete entries' regression needles are absent from 1.8.0 and their verified range is widened to `<1.9`. The Windows `createRequire` patch was removed after EmDash 1.8.0 because the 0.37 needle no longer exists. The request-scoped libsql shim stays. The `@astrojs/cloudflare` 14 `optimizeDeps` build fix was removed after a clean `astro build` on Astro 7.5.2 + adapter 14.4.11 without it.

## Held dependency test-drive (after EmDash 1.8.0)

Follow-up to the 1.8.0 bump. Pins that still cannot move:

- `@astrojs/cloudflare` stays `^14.4.8` (lockfile 14.4.11). Adapter 15.0.0 builds only after `cloudflare.config.ts` exists, writes `.cloudflare/output/v1/` instead of `dist/server` + `dist/client`, and `cf migrate` of `web/wrangler.jsonc` fails because Wrangler env `production` clashes with Vite's default `production` mode. Deploy, bundle patches, and Terraform still use Wrangler.
- `@cloudflare/kumo` stays exact `2.19.0` because `@emdash-cms/cloudflare` 1.8.0 peer-pins that version (`web/scripts/test-cloudflare-bundle-patches.mts`).
- Capacitor stays on 8.x (already 8.7.1). Capacitor 9.2.0 is released and bumps Android `minSdk` 24→26, `compileSdk` 36→37, Java 21, and the iOS deployment target 15→16.
- TypeScript stays `^6.0.3` (latest 6.x). TypeScript 7.1.2 is released and blocked because `@astrojs/check` 0.9.12 only accepts `typescript ^5 || ^6`, and TS 7 dropped `lib/typescript.js` used by the Astro language server.
- `emdash` / `@emdash-cms/cloudflare` stay exact 1.8.0.

Moved in this follow-up: `satori` 0.64.3 → 0.67.1, `mcp-remote` 0.15.2 → 0.19.0, unused `pdf-parse` removed.

---
## EmDash MCP failure (AI agents)

### Symptom

Cursor agent cannot call EmDash MCP (`content_get`, `content_update`, …): servers missing from **Tools & MCP**, red/error status in MCP Logs, `INVALID_TOKEN` / 401, or `call_mcp_tool` not registered (only built-in servers like `cursor-ide-browser`).

### Fix MCP — do not use shell as agent workaround

| Who | Action |
|-----|--------|
| **AI agent** | **STOP.** Tell operator: *"EmDash MCP is not available in this session. Enable freedomtimes-staging / freedomtimes-production under Tools & MCP, restart Cursor if needed, refresh tokens (`emdash login` / PAT), check Output → MCP Logs. Tell me when ready."* **Never** fall back to `emdash-mcp-tools-call.mjs`, `npx emdash content`, REST curl, or CLI. |
| **Operator** | **Ctrl+Shift+J → Tools & MCP** — enable EmDash servers; restart Cursor; **Output → MCP Logs**; `cd web && npx emdash login` for staging/production; or set PAT via `scripts/set-emdash-mcp-tokens.ps1`. **Full Windows/Cursor setup:** **`docs/CURSOR_EMDASH_MCP.md`** and personal skill **`~/.cursor/skills/freedomtimes-emdash-mcp/SKILL.md`**. Optionally run `node web/scripts/emdash-mcp-tools-call.mjs …` manually from a terminal — operator choice only. |

Canonical policy: **`AGENTS.md`** § *Primary guardrails* §1; **`web/docs/PLAN_EMDASH_CONTENT_FORMAT_AND_MCP_HANDOFF.md`** § *CLI vs MCP*.

---

## FCM keys (deploy preflight)

### What happened (Jul 2026 production deploy)

`deploy-production-local.ps1` failed immediately at preflight:

```text
Missing required production push secret values in .env.dev:
PUSH_PRODUCTION_ANDROID_FCM_PROJECT_ID,
PUSH_PRODUCTION_ANDROID_FCM_CLIENT_EMAIL,
PUSH_PRODUCTION_ANDROID_FCM_PRIVATE_KEY
```

`.env.dev` had **`PUSH_STAGING_ANDROID_FCM_*`** populated (same Firebase project) but not the **production-prefixed** trio. VAPID keys were present; only FCM blocked the run.

Production preflight now accepts `PUSH_STAGING_ANDROID_FCM_*` when production-prefixed FCM keys are absent (aligned with `set-github-secrets.ps1`).

### Required env vars by stage

| Stage | Script / step | Required `.env.dev` keys | FCM required? |
|-------|---------------|--------------------------|---------------|
| **Staging deploy preflight** | `Assert-StagingPushSecretsReady` (via `scripts/assert-push-secrets-ready.ps1`) | Staging VAPID keys **plus** same FCM resolution as production (`PUSH_PRODUCTION_ANDROID_FCM_*` or `PUSH_STAGING_ANDROID_FCM_*`) | **Yes** (preflight only; staging worker sync still does not push FCM) |
| **Production deploy preflight** | `Assert-ProductionPushSecretsReady` (via `scripts/assert-push-secrets-ready.ps1`) | Production VAPID keys **plus** `PUSH_PRODUCTION_ANDROID_FCM_*` **or** `PUSH_STAGING_ANDROID_FCM_*` (same fallback as secret sync) | **Yes** |
| **Production secret sync** | `set-github-secrets.ps1 -Target Production -SyncCloudflareWorkerSecrets` | Prefer `PUSH_PRODUCTION_ANDROID_FCM_*`; **accepts** `PUSH_STAGING_ANDROID_FCM_*` as fallback | Yes — mapped to scheduler worker `PUSH_ANDROID_FCM_*` |
| **Runtime Android push** | `freedomtimes-scheduler-production` queue consumer | Worker secrets `PUSH_ANDROID_FCM_PROJECT_ID`, `PUSH_ANDROID_FCM_CLIENT_EMAIL`, `PUSH_ANDROID_FCM_PRIVATE_KEY` | Yes — missing → `Android push delivery is not configured` on publish/send-test |

**Preflight alignment:** `deploy-staging-local.ps1` and `deploy-production-local.ps1` dot-source `scripts/assert-push-secrets-ready.ps1`. Both run the same FCM key resolution (production-prefixed first, then staging fallback). Staging deploy preflight surfaces missing FCM credentials before production deploy. `Assert-ProductionPushSecretsReady` accepts `PUSH_STAGING_ANDROID_FCM_*` when production-prefixed FCM keys are absent (same order as `set-github-secrets.ps1`). Preflight emits a warning recommending `populate-android-fcm-env.ps1` or `PUSH_PRODUCTION_ANDROID_FCM_*` for clarity; VAPID key prefixes remain environment-specific (staging vs production).

Production preflight also requires production VAPID delivery keys:

- `PUSH_PRODUCTION_SUBSCRIBE_PUBLIC_KEY`
- `PUSH_PRODUCTION_VAPID_PRIVATE_KEY`
- `PUSH_PRODUCTION_VAPID_SUBJECT`

### Placeholder detection

All three layers reject unresolved template values matching `<...>` (regex `^<[^>]+>$`):

| Layer | When it throws |
|-------|----------------|
| `deploy-production-local.ps1` / `deploy-staging-local.ps1` preflight | Missing key or placeholder value |
| `set-github-secrets.ps1` (`Set-WorkerSecret`, `Set-GhSecret`, `Set-GhVariable`) | Placeholder value at sync time |
| Deploy itself | Does not re-check — bad values would land on the worker if preflight/sync guards were bypassed |

Example placeholders from `.env.dev.example`: `<firebase-project-id>`, `<firebase-service-account-email>`.

### Where to get FCM credentials

1. **Firebase Console** → Project settings → Service accounts → generate/download JSON key for the Firebase Admin SDK service account used by the Android app.
2. **Or** run from repo root (writes **`PUSH_PRODUCTION_ANDROID_FCM_*`** only):

   ```powershell
   .\scripts\populate-android-fcm-env.ps1 `
     -ProjectId <firebase-project-id> `
     -ServiceAccountEmail <firebase-adminsdk-...@....iam.gserviceaccount.com>

   # Or from an existing JSON key file:
   .\scripts\populate-android-fcm-env.ps1 -JsonKeyPath C:\path\to\service-account.json
   ```

3. If you already have `PUSH_STAGING_ANDROID_FCM_*` for the same Firebase project, **copy** the three values to the `PUSH_PRODUCTION_ANDROID_FCM_*` names (or re-run `populate-android-fcm-env.ps1`).

Private key format in `.env.dev`: PEM with newlines escaped as `\n` (see `.env.dev.example`).

Full key mapping (`.env.dev` → worker secret names): [PUSH_NOTIFICATIONS_OPERATOR.md § Android FCM](./PUSH_NOTIFICATIONS_OPERATOR.md#android-fcm).

### Fix and retry

```powershell
# 1. Populate production-prefixed FCM keys (see above)

# 2. Re-run production deploy
pwsh scripts/deploy-production-local.ps1
```

If preflight passes but Android push still fails after deploy:

```powershell
cd web
npm run subscriptions:send-test -- --target production --subscription-id <uuid> --slug <slug>
# Expect FCM errors if scheduler worker secrets missing — re-sync:
pwsh scripts/set-github-secrets.ps1 -Target Production -SyncCloudflareWorkerSecrets -AllowProduction
```

---

## Turso EmDash secrets after worker rename

### What happened

When renaming web Workers (`freedomtimes-holding-staging` → `freedomtimes-staging`, `freedomtimes-holding` → `freedomtimes`), Wrangler `deploy` with a new script **name** creates a **new** Worker. Secrets on the old script are **not** copied automatically.

Two secret sources apply to the **web** Worker:

| Secret names | Set by | Purpose |
|--------------|--------|---------|
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | **Terraform** (`cloudflare_workers_secret`; Turnstile widget in each environment) | Story tips Turnstile |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | **Wrangler / deploy CI / `switch-production-turso-secrets.ps1`** — **not Terraform** | EmDash CMS Turso connection |
| `AUTH0_*`, `EMDASH_*`, `TURSO_SUBSCRIPTIONS_*`, `TURSO_TIPS_*`, `PUSH_*`, … | **`set-github-secrets.ps1`** / CI | Auth, tips DB, subscriptions, web push |

**Production outage (July 2026):** Terraform apply overwrote `TURSO_*` on the live Worker with credentials from a drifted plan (wrong libsql host → HTTP 404 on every CMS query → blank homepage). Canonical recovery: sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md) (`disaster-recover-production-emdash.ps1` retargets the Worker; do not overwrite named production). See `infra/terraform/README.md` § Worker Turso secrets.

After rename, verify EmDash Turso secrets exist on the **new** script name:

```powershell
cd web
npx wrangler secret list --config wrangler.jsonc --env staging   # or production
```

Expect `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. If missing:

1. Production: `pwsh scripts/switch-production-turso-secrets.ps1 -AllowProduction` with verified `.env.dev` URLs/tokens, **or**
2. Staging/production sync: `pwsh scripts/set-github-secrets.ps1 -Target Staging|Production -SyncCloudflareWorkerSecrets`, **or**
3. Upload manually from Terraform **outputs** (build only — do not re-add TURSO to Terraform `worker_secrets`). Staging only for the token: Terraform no longer mints the production EmDash token, so for production take `TURSO_PRODUCTION_EMDASH_DB_TOKEN` from `.env.dev` instead (#137, AGENTS.md CA-21):

   ```powershell
   cd infra/terraform/environments/staging
   $url = terraform output -raw turso_database_url
   $token = terraform output -raw turso_database_auth_token
   cd ../../../web
   npx wrangler secret put TURSO_DATABASE_URL --config wrangler.jsonc --env staging
   npx wrangler secret put TURSO_AUTH_TOKEN --config wrangler.jsonc --env staging
   ```

   For production CMS cutover, `scripts/switch-production-turso-secrets.ps1` wraps the same upload with guardrails.

3. Run `set-github-secrets.ps1 -SyncCloudflareWorkerSecrets` for Auth0 and other wrangler-managed secrets (see [STAGING_RECOVERY.md § Renaming web Workers](../../STAGING_RECOVERY.md#renaming-web-workers-remove--holding)).

**Symptom if missing:** site builds/deploys but EmDash returns DB errors; empty or broken CMS reads.

---

## Production deploy without Terraform apply

### What happened

`deploy-production-local.ps1 -WorkerOnly` now **does** resolve Turso URL/token (URL from Terraform outputs or `.env.dev`, token from `TURSO_PRODUCTION_EMDASH_DB_TOKEN` in `.env.dev`, via `resolve-turso-build-credentials.ps1`) so `.emdash/migrations.json` and `npx emdash migrate` target the real EmDash database. The libsql Worker shim still prefers Cloudflare `TURSO_*` secrets at runtime.

Keep `.env.dev` Turso values for full deploys, `-WorkerOnly`, `astro dev`, `-WorkersOnly`, secret sync, and core migrate. Refresh the production keys (`TURSO_PRODUCTION_EMDASH_DB_URL`, `TURSO_PRODUCTION_EMDASH_DB_TOKEN`, and the scheduler, subscriptions and tips keys) with the command below. It mints the EmDash token when it is missing, and never writes `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`, which stay staging ([AGENTS.md](../../AGENTS.md) CA-14):

```powershell
pwsh ./scripts/sync-production-turso-env-dev.ps1
```

`-DryRun` on the production script skips build and deploy. It lists live Worker secret **names** (including `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`) and fails if any required name is missing. It does **not** read Terraform / `.env.dev` Turso keys and cannot print secret values. Confirm the libsql host is production in the Cloudflare dashboard if that matters.

---

## Wrangler deploy working directory

### What happened

`deploy-production-local.ps1` and `deploy-staging-local.ps1` deploy from **repo root**:

```powershell
npx wrangler deploy --config .\web\wrangler.jsonc --env production
```

Build runs from `web/` (`npm run build` → `web/dist/server/entry.mjs`). Deploy resolves `main: "dist/server/entry.mjs"` relative to the config file location (`web/wrangler.jsonc`), so repo-root deploy is correct **when** `--config .\web\wrangler.jsonc` is used.

If deploy fails with a missing bundle / wrong `dist` path (e.g. running wrangler from repo root **without** `--config`, or using the build-only config):

```powershell
cd web
npm run build
npx wrangler deploy --config wrangler.jsonc --env production
```

Rules from [web/README.md](../README.md):

- Use **`wrangler.jsonc`** for deploy (has `main` and full `env` blocks).
- Never add `main` to `wrangler.build.jsonc` (build-only).
- Always pass `--config` and `--env staging|production`.

---

## Terraform worker script lifecycle

### What happened

Before `lifecycle { ignore_changes = [...] }` was added to `cloudflare_workers_script.holding_page`, staging Terraform apply tried to **push inline holding-page script content** and failed:

```text
Error: error updating worker script: Uncaught Error: No such module "node:module".
  imported from "worker.mjs"
```

That conflicted with the real Astro bundle deployed by Wrangler (`nodejs_compat`, bundled `entry.mjs`).

### Current model

Ownership of the Worker script (bundle, vars, KV / R2, assets, placement → Wrangler; `PAGE_VIEWS`, `EMAIL`,
`secret_text` such as Turnstile → Terraform; Turso secrets → deploy scripts, **not** Terraform) is listed once in
[NON_TERRAFORM_RESOURCES.md § Wrangler-owned Worker settings](../../NON_TERRAFORM_RESOURCES.md#wrangler-owned-worker-settings)
and [infra/terraform/README.md](../../infra/terraform/README.md#worker-turso-secrets-emdash--not-terraform-managed).

**Operator rule:** `ignore_changes` stops Terraform from planning its own `content`, but any apply that updates
`cloudflare_workers_script.holding_page` still re-uploads the refreshed first module as `worker.js`, and
Cloudflare has accepted that upload. Only apply it through the full `deploy-*-local.ps1`, which runs
`wrangler deploy` later in the same run; a standalone `terraform-run.ps1` apply blocks it. Details, break-glass
and recovery: [NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift).

---

## Cloudflare API token vs Wrangler OAuth

### What happened

Interactive Wrangler OAuth can fail or prompt in non-interactive/agent sessions. Terraform and CI require a scoped API token.

### Local / agent sessions

```powershell
# From .env.dev — used by terraform-run.ps1 as TF_VAR_CLOUDFLARE_API_TOKEN
$env:CLOUDFLARE_API_TOKEN = "<token-from-env-dev>"

# Wrangler also accepts this env var instead of OAuth login
$env:CLOUDFLARE_ACCOUNT_ID = "<TF_VAR_CLOUDFLARE_ACCOUNT_ID from .env.dev>"
```

`deploy-staging-local.ps1` sets `CLOUDFLARE_ACCOUNT_ID` from `.env.dev` when unset so `set-github-secrets.ps1` / wrangler secret put can run non-interactively.

Verify auth:

```powershell
npx wrangler whoami
```

### CI / GitHub Actions

`TF_VAR_CLOUDFLARE_API_TOKEN` must cover **both** Terraform and Wrangler. Terraform minimum: see [infra/terraform/CLOUDFLARE_API_TOKEN.md](../../infra/terraform/CLOUDFLARE_API_TOKEN.md). Wrangler deploy additionally needs:

- `Workers Scripts:Edit`
- `Workers KV Storage:Edit` (staging binds `SESSION` KV — without this, deploy fails with API error `10023`)

Details: [scripts/set-github-secrets.md § Cloudflare Token Permissions](../../scripts/set-github-secrets.md#cloudflare-token-permissions-ci).

---

## Post-deploy Worker secret verify (local deploy scripts)

`Deploy-EnvironmentCommon.ps1` (via `deploy-staging-local.ps1`, `deploy-production-local.ps1`, `-WorkerOnly` after deploy, and production `-DryRun`) lists secrets on the web Worker and fails if any of these **names** are missing: `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `EMDASH_AUTH_SECRET`, `EMDASH_PREVIEW_SECRET`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`. Values are not returned. Skipped for `-WorkersOnly`.

If verify fails after a successful deploy, re-run `pwsh ./scripts/set-github-secrets.ps1 -Target Staging|Production -SyncCloudflareWorkerSecrets` (production requires `-AllowProduction`), then deploy again or put secrets manually with `npx wrangler secret put` from `web/`.

---

## Build version (stamped at deploy time)

[#168](https://github.com/cultpodcasts/freedomtimes/issues/168): **PRs never edit the version, and nothing commits a version back to `main`.** Each deploy build stamps its own version in `scripts/build-provenance-env.ps1` (`Get-BuildVersion`, called by `Set-BuildProvenanceEnv` before `npm run build`) and bakes it in as `FT_BUILD_VERSION`, next to `FT_BUILD_COMMIT_SHA`:

| Build | `version` | Example |
|---|---|---|
| `deploy-worker.yml` production job | `<major>.<minor>.<base patch + github.run_number>` | base `0.0.57`, run 60 → `0.0.117` |
| `deploy-worker.yml` staging job (PR) | same number + `-staging.pr.<PR>` | `0.0.117-staging.pr.168` |
| Local `deploy-staging-local.ps1` / `deploy-production-local.ps1` | `<base>-local.<sha7>` (`.dirty` when the tree is dirty) | `0.0.57-local.1a2b3c4` |
| Anything that skips that script (`npm run build` by hand, the legacy `terraform-*.yml` dispatch) | `unknown` | |

- **Base:** the `version` in `web/package.json` (+ `web/package-lock.json`). Change it only to start a new minor/major line, and never lower it. Ordinary PRs leave it alone.
- **Monotonic:** `github.run_number` only goes up (re-running a run keeps its number, so a re-run ships the same version). Staging PR runs and production runs share the one deploy-worker.yml counter, so production numbers skip the values used by staging runs. That is expected. The counter belongs to the workflow **file**: renaming `deploy-worker.yml`, or deleting and recreating it, restarts it at 1, so raise the base **minor** in `web/package.json` + `web/package-lock.json` in that same PR (e.g. `0.0.57` → `0.1.0`), or production versions would go backwards.
- **Where to read it:** `GET /api/version.json` returns `{ repository, version, commitSha, shortSha, commitUrl }` (`web/src/lib/build-provenance.ts`), and each CI deploy job summary has a **Build version** section. The production provenance checks (#142, #144, #148) read only `commitSha` from that endpoint, so the extra field changes nothing for them.
- **No tokens, no secrets, no commits:** the stamp uses only the default `GITHUB_RUN_NUMBER` / `GITHUB_ACTIONS` variables and the PR number from the event (`FT_DEPLOY_PR_NUMBER` in the staging step).

The deploy scripts no longer take `-SkipVersionBump` or `-BumpVersion` (removed with `scripts/bump-web-version.ps1`); passing either is a parameter error. `scripts/test-deploy-cloud-agent-guards.ps1` checks the stamping rules and that no deploy script bumps or commits the version.

---

## Auth0 env sync skipped

### Symptom

After `terraform apply` via `scripts/terraform-run.ps1` (staging or production), output included:

```text
WARNING: Auth0 env sync skipped: The property 'module' cannot be found on this object.
```

(or a similar exception message). `.env.dev` may still lack updated `AUTH0_LOGIN_APP_CLIENT_ID_*` / `AUTH0_LOGIN_APP_CLIENT_SECRET_*` values.

### Cause (fixed Jul 2026)

`Sync-Auth0LoginAppEnvFromState` parsed `terraform state pull` JSON and accessed `.module` on every state resource. Under `Set-StrictMode -Version Latest`, resources without a `module` property threw; a catch block logged **Auth0 env sync skipped** instead of writing `.env.dev`.

### What to do

| Path | Behavior |
|------|----------|
| **`deploy-production-local.ps1`** | Reads `terraform output -raw auth0_app_client_id` / `auth0_app_client_secret` and updates `.env.dev` after apply, then runs `Assert-Auth0SyncToEnv`. Full production deploy can succeed even when terraform-run sync was skipped. |
| **`deploy-staging-local.ps1`** | Relied on terraform-run sync only; a skipped sync could leave stale Auth0 keys until fixed. |
| **After fix** | terraform-run uses the same `terraform output -raw` outputs as the deploy scripts. Successful apply should log `Synced AUTH0_LOGIN_APP_CLIENT_ID_* ... from terraform outputs` with no skip warning. |

If sync still warns about missing outputs, run `terraform output` in `infra/terraform/environments/<staging|production>` and confirm `auth0_app_client_id` / `auth0_app_client_secret` exist after apply.

---

## Turso rollback checkpoint (production deploy)

### When it runs

`deploy-production-local.ps1` (full **and** `-WorkerOnly`) calls `scripts/backup-production-emdash.ps1` **before** `emdash migrate`. The standard CI path (`deploy-worker.yml`) runs that same backup script as its own step (branch only, verified against the branch; no `.db`, no artifact, no agents log), then runs `deploy-production-local.ps1 -UseFreshTursoCheckpoint` ([§ Standard path](#standard-path-github-actions-deploy-workeryml)). That resolves the **Worker** Turso DB (never assumes named `freedomtimes-emdash-production`), checks that host against the live Worker's `/api/deploy-provenance.json` before anything else (#148; [§ Standard path](#standard-path-github-actions-deploy-workeryml); `-SkipLiveProvenanceCheck` only for a local backup while the site is down, e.g. DR, and refused on GitHub Actions; `disaster-recover-production-emdash.ps1 -SkipLiveProvenanceCheck` forwards it to its safety backup), creates `prod-rollback-YYYYMMDD-HHMMSS` (older restore sources may be `prod-backup-*`), exports `.release/backups/emdash-production-YYYYMMDD-HHMMSS.db` (local runs; CI passes `-SkipFileExport` and verifies the branch), verifies inventory, writes `.release/rollback-branches/` metadata, and (local runs) writes the log in sibling `freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json` for you to commit (manual follow-up). Staging local deploy exports the EmDash staging DB to `.release/backups/`; the CI staging job (`-TursoBranchBackup`) creates a `staging-rollback-*` Turso branch instead. Production outage: sibling [freedomtimes-agents/docs/DISASTER_RECOVERY.md](../../../freedomtimes-agents/docs/DISASTER_RECOVERY.md) (retarget Worker; do not overwrite named production).

| Mode | Turso backup |
|------|----------------|
| Full production deploy (default) | **Yes** — rollback branch before migrate |
| Production `-WorkerOnly` | **Yes** — same checkpoint |
| `-SkipTursoBackup` | Skips export/rollback (no 24h-file requirement). With `-WorkerOnly` / `-WorkersOnly` also skips emdash migrate |
| `-UseFreshTursoCheckpoint` (production; used by `deploy-worker.yml`) | No new backup; requires `.release/rollback-branches/` metadata newer than 24h with `verificationPass` true and a `prod-rollback-*` (or older `prod-backup-*`) branch (from `backup-production-emdash.ps1` earlier in the run; a name match alone is refused), and refuses to migrate unless the migrate target host equals the backed-up `workerTursoHost`. Cannot combine with `-SkipTursoBackup` |
| `deploy-worker.yml` production job | **Yes** — verified `prod-rollback-*` Turso branch in its own step before any deploy (no `.db`, no artifact) |
| `-DryRun` | Skipped |
| Staging (`deploy-staging-local.ps1`, including `-WorkerOnly` / `-WorkersOnly`) | **Yes** — `turso db export` (local); with `-TursoBranchBackup` (`deploy-worker.yml`) a `staging-rollback-*` Turso branch, no file |

Database name: **Worker-resolved** via `web/scripts/resolve-production-worker-turso.mjs` (do not default to `freedomtimes-emdash-production`). Group: `TF_VAR_TURSO_DATABASE_GROUP_PRODUCTION` (default `freedomtimes-production`).

### Local backup credentials (`.env.dev`)

A local `backup-production-emdash.ps1` run (a manual backup, the `promote-post-with-backup-gate.ps1` gate, the disaster-recovery safety backup) fills these keys from repo-root `.env.dev`, only where the process value is empty (a variable already set in the environment, including a Windows user variable, wins). Values are never printed. Jon's rule (31 Oct 2026): a machine that holds the production keys holds the staging token too, so the full verify, including the staging compare, runs locally.

| `.env.dev` key | Used for |
|---|---|
| `TURSO_PRODUCTION_EMDASH_DB_URL`, `TURSO_PRODUCTION_EMDASH_DB_TOKEN` (`TURSO_PRODUCTION_EMDASH_DB_NAME` optional) | Resolving and reading the production Worker's EmDash DB |
| `TF_VAR_TURSO_ORGANIZATION` or `TURSO_ORGANIZATION` | Turso organisation (database name from the libsql host) |
| `TF_VAR_TURSO_DATABASE_GROUP_PRODUCTION` | Group for the `prod-rollback-*` branch (default `freedomtimes-production`) |
| `EMDASH_STAGING_PAT` (or `EMDASH_STAGING_TOKEN`) | The staging compare, on by default ([#161](https://github.com/cultpodcasts/freedomtimes/issues/161)): a staging EmDash API token (create it in the staging EmDash admin under API tokens) for a read-only GET of staging's published posts. Failing both, `~/.config/emdash/auth.json` from `npx emdash login`, which expires |

The script also needs a Turso CLI login (WSL `~/.turso` on Windows) and reads `DEPLOY_PROVENANCE_TOKEN` for the live provenance check from the process environment only. It never loads the generic `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` from the file (see the comment on `$script:ProductionBackupEnvDevKeys`).

**Staging token check (#161).** Before any Turso branch or export, and before the `-DryRun` return, the script checks the staging token (`node web/scripts/verify-production-emdash-backup.mjs --check-staging-auth`). A missing token stops it with `staging_token_missing`; a 401/403 from staging stops it with `staging_token_rejected`. Either message names the variable and says whether it came from `.env.dev` or the environment, and nothing is backed up. Fix: put a current token in `EMDASH_STAGING_PAT` in `.env.dev`, and also update or remove a user-level `EMDASH_STAGING_PAT` (set by `scripts/set-emdash-mcp-tokens.ps1`), because it overrides the file. `-SkipStagingCompare` skips the check and the compare. `deploy-worker.yml` and `deploy-production-local.ps1` always pass it, so CI and local deploys need no staging token.

**Verification record.** The metadata's `verification` field is never empty: it holds the verify report, or, when verify fails before writing one, `{ pass: false, error, message, exitCode }`. A failed verify throws `PRODUCTION BACKUP VERIFY FAILED (<error kind>)`, followed locally by the message or failures. In GitHub Actions only the kind and a count are printed (public logs never carry slugs).

Staging export uses `TF_VAR_TURSO_DATABASE_NAME_STAGING` when set; otherwise the Terraform staging `turso_database_name` default. Do not require `TF_VAR_TURSO_DATABASE_NAME_STAGING` as a Cursor secret. Staging migrate skips a production process URL (hint match or `*-emdash-production-*`) and still flags `IgnoredProcessProductionShadow` when Terraform URL wins. It **throws** if the selected Terraform or `.env.dev` URL is production. Never write the process production pair into `.env.dev` (Cloud Agents: **`AGENTS.md`**).

**Legacy Terraform dispatch mutate path** (`production-release.ps1 -TerraformMode apply` / `workflow_dispatch` with `production_worker_deploy=true`; not the standard Worker deploy) **does** create a recoverable checkpoint when it runs: a Turso rollback branch plus metadata JSON uploaded as artifact `emdash-production-rollback-metadata` and echoed on the job summary. While the `holding_page` drift exists (#116) that dispatch is refused at `Guard Worker Script Upload Plan` before the checkpoint or any other change ([NON_TERRAFORM_RESOURCES.md](../../NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift)); deploy with `deploy-worker.yml` or the local fallback `pwsh ./scripts/deploy-production-local.ps1` ([PRODUCTION_RELEASE_RUNBOOK.md §2b](../../PRODUCTION_RELEASE_RUNBOOK.md#2b-local-production-deploy-fallback)), both of which take a verified Turso backup first. In `terraform-*.yml`, push to `main`, pull requests, and `-TerraformMode plan` are plan-only (no EmDash migrate apply/check) and do **not** create a checkpoint. For content promotion or schema work outside that dispatch, still run Section 1 of [PRODUCTION_RELEASE_RUNBOOK.md](../../PRODUCTION_RELEASE_RUNBOOK.md). `staging-rollback-*` (both the `deploy-worker.yml` staging job and the legacy `terraform-staging.yml` dispatch, from 31 Oct 2026) and the older `staging-backup-*` / `ci-staging-backup-*` are CI staging backup branches; the only one deleted automatically is an old `staging-rollback-<stamp>` (the staging job's prune). See [§ Backup branch retention](#backup-branch-retention-143). The legacy `terraform-staging.yml` mutate dispatch creates a `staging-rollback-*` Turso branch (`ci-staging-backup-*` before 31 Oct 2026); it no longer exports or uploads a `.db` (it used to upload a plain export as artifact `emdash-staging-backup`, 14 days, which a public repo must not do).

### Backup branch retention (#143)

Every deploy leaves a Turso branch. **Naming (Jon, 31 Oct 2026):** all backups are `prod-rollback-YYYYMMDD-HHMMSS` (production job, local production deploys, `backup-production-emdash.ps1`, legacy terraform mutate dispatch) and `staging-rollback-YYYYMMDD-HHMMSS` (staging job, every PR push, and the legacy staging dispatch). Existing branches keep their names: `prod-backup-*` and `staging-backup-*` (Sept to 31 Oct 2026), `ci-rollback-*` / `ci-staging-backup-*` (legacy dispatch) and the older `prod-rollback-*` operator checkpoints. The old and new names of the same backup are counted together (`prod-rollback-*` with `prod-backup-*`, `staging-rollback-*` with `staging-backup-*`). The only automatic deletion is the staging job's prune of old `staging-rollback-*` branches (see below); production backups are never deleted automatically. All of them count against the Turso plan's database and storage limits; at the limit the fail-closed backup step, and so the deploy, fails. `scripts/turso-backup-retention.mjs` reports them and, only when the operator asks, exports old ones to git-ignored local `.db` files and then deletes them from Turso:

```powershell
node scripts/turso-backup-retention.mjs                         # dry-run (default): names, ages, keep/delete reasons
node scripts/turso-backup-retention.mjs --json                  # same plan as JSON
node scripts/turso-backup-retention.mjs --protect prod-rollback-YYYYMMDD-HHMMSS # e.g. a branch named in an incident or DR
node scripts/turso-backup-retention.mjs --delete --expect-count N              # operator only, after reading the dry-run
```

- **Scope.** Only names that are one of the seven prefixes (`prod-rollback-`, `prod-backup-`, `ci-rollback-`, `staging-rollback-`, `staging-backup-`, `staging-prerollback-`, `ci-staging-backup-`) followed by a `YYYYMMDD-HHMMSS` stamp, optionally then `-pre-<what>`. Older `prod-rollback-<stamp>` operator checkpoints are backups too (export, then delete when past the maximum age, with the same protections). Named DBs (`freedomtimes-emdash-production`, `freedomtimes-emdash-staging`), DR targets, `prod-work-*`, `prod-recovery-*`, a `prod-rollback-` name without a stamp and anything else are never candidates.
- **Policy (defaults).** Staging families: keep the newest 10 and anything younger than 7 days (`--staging-keep-newest`, `--staging-keep-days`). Production families: keep the newest 5 and anything younger than 30 days (`--prod-keep-newest`, `--prod-keep-days`; floors 3 and 14 days). **Maximum age (Jon's policy, 31 Oct 2026): one month.** A branch older than `--max-age-days` (default 30, minimum 14) goes even when a keep-newest rule would keep it, down to the count floors: the newest 3 per production family and the newest 1 per staging family always stay. The always-kept list below still applies. Age comes from Turso's `branched_at` when the API returns it, otherwise from the name stamp (UTC).
- **Always kept**, whatever the age: the newest `prod-rollback-*` / `prod-backup-*` (the rollback target of the last deploy); the newest verified backup and the branch named by the newest record in `.release/rollback-branches/*.json` and `../freedomtimes-agents/data/backups/*.json`; the DB the live production or staging Worker uses (host hash from `/api/deploy-provenance.json`, so a DR retarget to a backup branch is safe); any DB named by a `TURSO_*_URL` in the environment; branches with Turso delete protection; `--protect` names; anything whose age cannot be read.
- **Export before delete (Jon's policy, 31 Oct 2026).** Turso keeps about a month of backup branches; older copies live only as git-ignored local `.db` files on the operator's machine (the MSI: `.release/backups/` in the canonical checkout), never anywhere public (no GitHub, artifact, cache or log) and never only on a cloud agent's box. Before it deletes a branch, `--delete` exports it with the Turso CLI (WSL on Windows, as the backup scripts do) to `.release/backups/emdash-<production|staging>-<stamp>.db` (via `<file>.partial`, renamed only after it verifies), and checks: `git check-ignore` says the path is ignored, size > 0, `PRAGMA integrity_check` = `ok`, and the `ec_posts` counts (raw, active, published) equal the branch's (read with a read-only, 1-day CLI token; never printed). An existing local copy that passes the same checks is kept and not exported again. If the export or any check fails, that branch is **not** deleted (an existing copy that fails is left untouched), the run carries on with the others and exits 3. The dry-run marks each `DELETE` line with whether a local `.db` is already there. Run it from the MSI canonical checkout with `web/node_modules` installed.
- **Deleting** needs `--delete` **and** `--expect-count N` equal to the number the plan deletes (so a changed plan stops the run). It is refused on GitHub Actions, refused while a `--protect` name is not a database in the organisation (typo guard; the dry-run warns), and refused unless the live production Worker's DB was found among the organisation's databases. The same applies to the staging Worker's DB when staging branches would go, but staging is behind the Auth0 lock, so its provenance usually returns 401; then add `--allow-unverified-staging` to accept that (all other protections still apply; production has no such switch). The one exception is the staging job in `deploy-worker.yml`, which before each staging backup runs `--ci-staging-only --delete --max-delete 20`: delete-only (no export), only `staging-rollback-<stamp>`, keeping three of them: the first and the last of the current UTC day, and the latest from before today ([#377](https://github.com/cultpodcasts/freedomtimes/issues/377)). The rest go, however recent. It runs before that deploy takes its own backup, so a fourth exists until the next run. The operator mode keeps the defaults above. It deletes at most 20 per run, oldest first, leaving the rest for later runs; a failed delete does not stop the others. It never deletes `freedomtimes-emdash-staging` or the database named by the `TURSO_STAGING_EMDASH_DB_URL` secret (it deletes nothing if a set `TURSO_*_URL` matches no database, for example one with a port or path), times out after 5 minutes, is skipped when `FT_SKIP_TURSO=1` or the content backend is d1, and never fails the deploy. All other retention is an operator decision.
- **Credentials.** A Turso Platform API token (`TURSO_PLATFORM_API_TOKEN`, `TURSO_API_TOKEN` or `TF_VAR_turso_api_token`) and the organisation (`TURSO_ORGANIZATION` / `TF_VAR_TURSO_ORGANIZATION`), from the environment or repo-root `.env.dev`. `DEPLOY_PROVENANCE_TOKEN` is sent to the provenance endpoint when set. Output is branch names, prefixes, ages and reasons only: no hostnames, URLs, organisation slug or tokens. Backups stay private: the only copies it writes are the git-ignored local `.db` files above, and it prints only file names and post counts.
- **Tests:** `node --test scripts/turso-backup-retention.test.mjs` (run by `ci-guards.yml`).

### Turso auth failure

If deploy stops with *Turso CLI is not authenticated*:

```powershell
# Windows
wsl bash -lic "turso auth login"
wsl bash -lic "turso auth whoami"

# Linux
turso auth login
turso auth whoami
```

Then retry deploy. Per **AGENTS.md**, do not bypass with Platform API or other workarounds unless the operator explicitly approves an alternate path.

### Fix and retry

```powershell
pwsh ./scripts/deploy-production-local.ps1
# Or if checkpoint already exists for this release:
pwsh ./scripts/deploy-production-local.ps1 -SkipTursoBackup
```

---

## Quick symptom index

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `Turso CLI is not authenticated` during deploy | Turso CLI not logged in | Windows: `wsl bash -lic "turso auth login"`. Linux: `turso auth login`. See [Turso rollback checkpoint](#turso-rollback-checkpoint-production-deploy) |
| `Auth0 env sync skipped` / missing `AUTH0_LOGIN_APP_CLIENT_*` after terraform-run apply | State-pull JSON parse failed under StrictMode | Fixed in terraform-run (terraform output); `deploy-production-local.ps1` has redundant output sync; see [Auth0 env sync skipped](#auth0-env-sync-skipped) |
| `Failed to read terraform output 'turso_database_url'` | Turso URL missing from Terraform and `.env.dev` | Populate `.env.dev` or apply Terraform so outputs exist (needed for core migrate, including `-WorkerOnly`) |
| `No migration manifest` / EmDash core migrate failed | `npm run build` did not write `web/.emdash/migrations.json`, or Turso creds are the build placeholder | Rebuild in `web/` with real `TURSO_*`; do not apply migrate without backup |
| `Refusing -SkipTursoBackup` | Legacy: scripts required a <24h checkpoint. Current scripts skip export/rollback when the flag is set | Pass `-SkipTursoBackup` only when the operator explicitly orders skip. Default deploy still creates a checkpoint |
| `Missing required production push secret values` (FCM labels mention production **or** staging) | No FCM keys at all in `.env.dev` | Run `populate-android-fcm-env.ps1` or set `PUSH_STAGING_ANDROID_FCM_*` / `PUSH_PRODUCTION_ANDROID_FCM_*` |
| `Unresolved placeholder production push secret values` | `.env.dev` still has `<firebase-project-id>` etc. | Replace with real values; see [ENVIRONMENT_SETUP.md](../../ENVIRONMENT_SETUP.md) |
| `Refusing to sync placeholder value for Worker secret` | Secret sync hit a template value | Same as above |
| `Missing PUSH_PRODUCTION_ANDROID_FCM_* or PUSH_STAGING_ANDROID_FCM_*` (secret sync) | No FCM keys at all | `populate-android-fcm-env.ps1` |
| Site up, EmDash DB errors after worker rename | `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` not on new script | Terraform apply or manual wrangler secret put; see above |
| Wrangler deploy: bundle / dist not found | Wrong cwd or missing `--config .\web\wrangler.jsonc` | Build in `web/`, deploy with correct config |
| Terraform: `No such module "node:module"` on worker script | Terraform trying to push holding template over Wrangler bundle | Ensure `lifecycle.ignore_changes` on `cloudflare_workers_script`; deploy via Wrangler |
| Wrangler auth / non-interactive failure | OAuth not available | Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` |
| Wrangler `6111` / `9106` (invalid Authorization header) during `secret put` or deploy | Process `CLOUDFLARE_API_TOKEN` is a short Cursor stub shadowing `TF_VAR_CLOUDFLARE_API_TOKEN` | Deploy scripts replace tokens shorter than 40 characters with `TF_VAR_CLOUDFLARE_API_TOKEN`. If a session still has the stub, export the TF_VAR value over `CLOUDFLARE_API_TOKEN` (never print it). |
| Terraform apply succeeded then `You cannot call a method on a null-valued expression` / plugin checksum on `terraform output` | Lockfile reverted before Auth0/`terraform output` | Leave lockfile dirty until the last terraform CLI read. See [CLOUD_AGENT_DEPLOY_ISSUES.md](./CLOUD_AGENT_DEPLOY_ISSUES.md) CA-23. Do not re-apply blindly; finish `-WorkerOnly` **without** `-SyncCloudflareWorkerSecrets` unless `.env.production` exists |
| `Missing EMDASH_AUTH_SECRET_PRODUCTION` during Worker secret sync | Sync reads `.env.production`, not process Cursor secrets | Skip sync when that file is missing (CA-25). Finish `-WorkerOnly -AllowProduction`. Do not invent `.env.production` |
| Refusing EmDash apply without `EMDASH_TARGET_FINGERPRINT` / pin unset on Cloud VM | CI GitHub secrets are not Cursor secrets; `emdash-core-migrate.mjs` still requires a pin on production-looking URLs | Local `deploy-*-local.ps1` pins process `EMDASH_TARGET_FINGERPRINT` from same-run `--status` after build (`print-fingerprint`). Do not invent Cursor secrets. See [CLOUD_AGENT_DEPLOY_ISSUES.md](./CLOUD_AGENT_DEPLOY_ISSUES.md) CA-08 / CA-15 |
| `-SkipTursoBackup` refuses despite `.release/rollback-branches/*.json` | Snapshot file mtime is Unix epoch (1970); JSON `createdAtUtc` is old | Skip check uses `createdAtUtc` and ignores 1970 mtimes. Omit `-SkipTursoBackup` and let the script create a new rollback branch (CA-16) |
| Staging migrate would hit production EmDash / process `TURSO_DATABASE_URL` is production | Cursor Cloud injects production EmDash as process `TURSO_*` while `.env.dev` is staging | `Select-StagingEmdashTursoUrl` skips the process URL (even when Terraform URL is set) and `Select-StagingEmdashTursoToken` skips process JWT when `IgnoredProcessProductionShadow` is set. Do **not** copy production into `.env.dev`. If resolve throws, fix `.env.dev` / Terraform staging URL and mint a staging JWT |
| Warning: `Turso rejected the Terraform output turso_database_auth_token (<class>)` on a staging deploy | The staging Terraform JWT in state is stale or revoked; the `.env.dev` `TURSO_AUTH_TOKEN` still works | The deploy already used the `.env.dev` token for migrate (#140). Re-mint the Terraform token with a reviewed staging Terraform apply using `-replace=turso_database_token.emdash`; never `turso db tokens invalidate` (database-wide). A bare 404 (wrong `TURSO_DATABASE_URL` or deleted database) never falls back. If both tokens are rejected the deploy stops before migrate: mint a staging token (AGENTS.md CA-21) |
| **Deploy Worker to Staging** stops at the staging token check (#140) and the job used the staging secrets (`Staging EmDash Turso credentials: from GitHub secrets`) | `TURSO_STAGING_EMDASH_DB_TOKEN` expired or was invalidated; the secrets path has no fallback | Rotate it ([Staging EmDash Turso secrets](#staging-emdash-turso-secrets-scope-expiry-and-rotation)) and re-run, or delete both staging secrets to go back to the Terraform path |
| `HCP Terraform unreachable` in **Preflight Unlock Stale TFC Lock** (`terraform-*.yml`) | app.terraform.io did not answer within the bounded retries (an HCP outage) | Nothing ran. Check https://status.hashicorp.com/ and re-run once healthy. `HCP Terraform API error` instead means an HTTP error or bad workspace JSON: check `TF_TOKEN_APP_TERRAFORM_IO` and the workspace name |
| `HCP Terraform workspace locked` in **Preflight Unlock Stale TFC Lock** (error) or **Cleanup Unlock TFC Workspace** (warning) | The unlock answered 409 and a re-read shows the workspace still locked: another user or an active run holds the lock (a 409 followed by an unlocked re-read just means a retried unlock had already landed, and passes) | Preflight stops before `terraform init` rather than waiting out the plan's 5-minute lock timeout. Wait for that run to finish, or unlock the workspace in HCP Terraform if it is truly stale, then re-run. Cleanup leaves the other lock alone |
| Terraform `Required plugins are not installed` / lockfile checksum mismatch on Linux | Fresh VM has no `.terraform`, or Linux `terraform init` added extra platform hashes | Full `deploy-*-local.ps1` inits when `.terraform` is missing and retries apply **once**. **Leave the lockfile dirty through apply**; scripts revert hash-only after success. Do **not** `git checkout` the lockfile before retry |
| Terraform Cloud auth missing on Cloud Agent | Cursor secret is `TF_TOKEN_APP_TERRAFORM_IO`; CLI wants `TF_TOKEN_app_terraform_io` | `terraform-preflight.ps1` remaps the Cursor name. If it still fails, copy that secret into `TF_TOKEN_app_terraform_io` in process env (never print it) |
| `EBADENGINE` / `npm ci` on Node 22.14 during Cloud VM deploy | `/exec-daemon/node` stays first on `PATH` after `nvm use` | Deploy prepends nvm **v22.23.5** and throws if that binary is missing while `/exec-daemon` is on PATH. `nvm install 22.23.5` and re-run `deploy-*-local.ps1` — do not rely on `nvm use` |
| GitHub `Apply to Staging` / Android / iOS fail in ~3s with empty steps | Actions billing lock: `The job was not started because your account is locked due to a billing issue`. Empty `steps` is not empty YAML and is not this VM deploy | Not a code failure: do not patch those workflows. Tell the operator, who unlocks Actions billing; until then the standard `deploy-worker.yml` deploy cannot run either, so use the local fallback only if the operator asks (CA-09) |
| Staging `/` takes 1–3s with `Server-Timing` | Cold isolate / first HTML after deploy | Success, not a hang. A hang is **0-byte pending** with no timing headers |
| `punycode` deprecation | Node / wrangler noise | Ignore. A `[patch-cloudflare-bundle] ERROR` (build exit 1) is not noise: see [PATCH_CLOUDFLARE_BUNDLE.md](./PATCH_CLOUDFLARE_BUNDLE.md) |
| Staging login works but reader routes 403 / expected `staging-reader` | Deploy does not assign Auth0 users; Terraform may only create the role | Operator assigns `staging-reader` in Auth0. Do not invite those users as EmDash CMS users. Locked `/homepage` without cookies stays 302 `/` |
| Published post has no `<video>` but the EmDash editor still shows the embed | PT `embed` has the MP4 on `id` and no `url`; or Cursor `content_update` truncated the body to markdown | [SELF_HOSTED_VIDEO_EMBEDS.md](./SELF_HOSTED_VIDEO_EMBEDS.md) — do not paste the full PT array into MCP |
| Terraform `Authentication error (10000)` on Turnstile or Workers | Cloudflare API token missing permission | Add permission per [infra/terraform/CLOUDFLARE_API_TOKEN.md](../../infra/terraform/CLOUDFLARE_API_TOKEN.md); update `.env.dev` and TFC `TF_VAR_cloudflare_api_token`; re-apply |
| `Android push delivery is not configured` at runtime | Scheduler worker missing `PUSH_ANDROID_FCM_*` | `set-github-secrets.ps1 -Target Production -SyncCloudflareWorkerSecrets -AllowProduction` |
| `/submit-a-tip` shows “Human verification is not configured” | Production Worker missing `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Run `terraform apply` in `infra/terraform/environments/production` (Turnstile widget + Worker secrets); ensure Cloudflare API token has **Turnstile → Edit** ([token guide](../../infra/terraform/CLOUDFLARE_API_TOKEN.md); no redeploy) |
| EmDash MCP unavailable / auth error in Cursor agent session | Servers disabled, stale token, MCP not registered | **Agents: STOP** — fix MCP (Tools & MCP, restart Cursor, MCP Logs, `emdash login`). **Do not** shell-fallback to `emdash-mcp-tools-call.mjs` or `npx emdash content`. Operators may run shell helper manually. See [EmDash MCP failure (AI agents)](#emdash-mcp-failure-ai-agents) |
| Any URL no page matches (e.g. `/2026/10/11/`, `/a/b/c`) is HTTP 500; Workers logs `Cannot read properties of undefined (reading 'fetch')` | `env.ASSETS` unbound. The `@astrojs/cloudflare` entry calls `env.ASSETS.fetch()` for unmatched routes; the adapter adds the binding only to its generated `dist/server/wrangler.json`, but deploys use `--config web/wrangler.jsonc` | Keep `"binding": "ASSETS"` under `assets` in `web/wrangler.jsonc` and redeploy. Unmatched URLs then no longer 5xx; they render the standard 404 page (`src/pages/404.astro`, next row). `verify-worker-placement.mjs` (run after every deploy) fails on a missing binding or an unmatched route that, after retries, is not HTTP 404 on production (or not a redirect to sign-in on locked staging). `npm test` (`test-wrangler-binding-drift.mts`) fails if any binding the adapter expects is missing from `wrangler.jsonc` and not allow-listed |
| Any URL no page matches (e.g. `/2026/10/11/`, `/a/b/c`, `/posts/a/b`) is HTTP 400 `Missing slug` (plain text), a missing page is a plain-text 404, or `/500` is a 404 ([#120](https://github.com/cultpodcasts/freedomtimes/issues/120)) | Astro renders its error routes by matching `/404` and `/500` against the route table; with no `src/pages/404.astro` / `500.astro` they fell through to `[slug].astro` without a `slug`. Only visible once `ASSETS` is bound (row above, [#118](https://github.com/cultpodcasts/freedomtimes/pull/118)); without it the same URLs are 500 | `src/pages/404.astro` renders the standard not-found page (404, noindex, no canonical; locked staging still 302s to sign-in) and `src/pages/500.astro` the server-error page (500, `no-store`, noindex, no DB calls; its content-store variant is a 503, see below). `[slug]` / `posts/[slug]` misses render the same not-found view (retired `/archives*` URLs answer **410 Gone** on the public site, `src/lib/removed-routes.ts`); a lookup *failure* stays 5xx (`src/lib/not-found.ts`). Only a typed miss is a 404: EmDash's `getEmDashEntry` returning `entry: null` with no error, or Astro's `LiveEntryNotFoundError`; any other error is a 5xx whatever its message says ("not found", "missing"…), so an outage never de-indexes a live article ([#121](https://github.com/cultpodcasts/freedomtimes/issues/121)). EmDash itself treats a missing `ec_*` table as a miss, so before a miss becomes a 404 (and before the homepage renders an empty list or a sitemap is generated) the route checks the content store once per isolate (`src/lib/content-store-guard.ts`: the `ec_posts` / `ec_pages` tables exist and `ec_posts` has a published post). An unmigrated, empty, wrong or unreachable database answers **503 + `Retry-After: 300`**, `no-store`, no robots meta, never 404 + noindex, and logs `[ft-content-store] UNAVAILABLE` ([#128](https://github.com/cultpodcasts/freedomtimes/issues/128)); a lookup error on a store that probes healthy stays the 500 page. Astro pins `500.astro` to 500, so the page flags that variant on the request locals and `src/middleware.ts` (`promoteContentStoreUnavailable`) sends it as the 503 (if the middleware itself failed, it stays a 500 with `Retry-After`). Pending EmDash migrations are already a 503 from EmDash's middleware. The page cache never stores non-200s. Never redirect unknown URLs to the homepage (soft 404). Tests: `npm test` (`scripts/test-not-found-routes.mts`, `scripts/test-content-store-guard.mts`) and, after a build, `npm run test:worker-routes` (set `FT_TEST_EMPTY_LIBSQL_URL` / `FT_TEST_UNMIGRATED_LIBSQL_URL` to local libsql URLs for the #128 scenarios; `FT_TEST_LIBSQL_URL` needs at least one published post). Confirm after deploy: `curl -s https://freedomtimes.news/2026/10/11/ -o /tmp/nf.html -w '%{http_code}\n'` → `404` and `grep -c 'noindex,nofollow' /tmp/nf.html` → `1`; `curl -s -o /dev/null -w '%{http_code}\n' https://freedomtimes.news/` → `200` (a `503` means the Worker sees an unmigrated, empty or wrong database: check the `[ft-content-store]` log line) |
| `/_image?href=<non-media>` logs `TypeError: Cannot read properties of undefined (reading 'input')` | The Cloudflare Images binding `IMAGES` is not bound (deliberately: Images transforms are billed, binding it is Jon's decision), and the adapter's transform endpoint calls `env.IMAGES` for every href EmDash does not serve from R2 | `src/lib/image-endpoint-guard.ts` (wired in `src/middleware.ts`) serves the original via the adapter's passthrough endpoint for those hrefs while `IMAGES` is unbound. EmDash media hrefs (`/_emdash/api/media/file/…`) keep EmDash's R2 path (original bytes). Do not switch `imageService` to `passthrough`: EmDash then stops handling `/_image` and media thumbnails 404 |
| Cursor HTTP MCP dies; `GET /_emdash/.well-known/oauth-authorization-server` is Worker 1101 | Middleware 302'd EmDash’s RFC 8414 path to a non-route; the unmatched route then threw because `env.ASSETS` was unbound (see the unmatched-URL row above, fixed by `assets.binding` in `web/wrangler.jsonc`) | Do not 302 `/.well-known/oauth-authorization-server/_emdash`. Legacy URL 302s *to* that RFC path; origin-root well-known is 404. Confirm on staging after deploy: `docs/CURSOR_EMDASH_MCP.md` § OAuth discovery 500 |
