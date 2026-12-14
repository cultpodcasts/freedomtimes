# Environment Setup & Configuration Guide

This guide documents how to manage Freedom Times environments locally and in CI/CD, including teardown, setup, secret synchronization, and multi-backend local development.

**Table of Contents:**
- [Environment Architecture](#environment-architecture)
- [Local Setup: Complete Teardown & Redeploy](#local-setup-complete-teardown--redeploy)
- [Deploy troubleshooting](#deploy-troubleshooting)
- [Syncing Secrets & Variables](#syncing-secrets--variables)
- [GitHub Actions Deployment Workflow](#github-actions-deployment-workflow)
- [Sync Script Reference](#sync-script-reference)
- [Adding a New Environment](#adding-a-new-environment)
- [Local Development](#local-development)

---

## Environment Architecture

### Current Environments

- **Staging**: `staging.freedomtimes.news`
  - Auth0 API: `https://api-staging.freedomtimes.news`
  - Cloudflare Worker: `freedomtimes-staging`
  - Deployed from pull requests to `main` (`deploy-worker.yml`)

- **Production**: `freedomtimes.news`
  - Auth0 API: `https://api.freedomtimes.news`
  - Cloudflare Worker: `freedomtimes`
  - Main branch deployment

### Infrastructure Components

Each environment includes:
- **Terraform Cloud**: Remote state (`freedomtimes-staging`, `freedomtimes-production`)
- **Azure Resources**: Function App, API Management (APIM), CosmosDB, Application Insights
- **Cloudflare**: DNS, Workers, custom domain for APIM gateway
- **Auth0**: Login app, API resource server, roles, scopes

---

## Local Setup: Complete Teardown & Redeploy

### Prerequisites

1. **Tools installed locally:**
   ```bash
   terraform >= 1.14.8
   azure-cli (az)
   pwsh (PowerShell 7+)
   github-cli (gh) - optional for GitHub manipulation
   ```

   **Windows CLI paths:** **[docs/CLI_PATHS_WINDOWS.md](docs/CLI_PATHS_WINDOWS.md)** is the primary reference for Terraform on Windows vs Turso in WSL (PATH verification, WSL invoke patterns).

2. **Environment files ready:**
   - `.env.dev` (credentials and variables used by local scripts)

   See [.env.dev.example section below](#env-dev-example) for what to include.

3. **Terraform Cloud token:**
   ```bash
   export TF_TOKEN_app_terraform_io=<your-terraform-cloud-token>
   ```

### 1. Destroy an Environment (Local)

**WARNING:** This deletes all infrastructure. Use with caution.

#### Before Destroy: Manual Cleanup

Auth0 automatically creates an "Application Insights Smart Detection" Action Group that blocks Terraform destroy. Delete it first:

```bash
# Get environment-specific resource group name
$rg = "freedomtimes-staging-rg"  # or "freedomtimes-production-rg"

# Delete the action group
az monitor action-group delete --resource-group $rg --name "Application Insights Smart Detection"
```

#### Destroy via Terraform

```bash
# Staging
.\scripts\terraform-run.ps1 `
  -Environment staging `
  -Operation destroy `
  -LoadEnvFiles `
  -AutoApprove

# Production (requires explicit approval flag)
.\scripts\terraform-run.ps1 `
  -Environment production `
  -Operation destroy `
  -LoadEnvFiles `
  -AutoApprove `
  -AllowProduction
```

**What gets destroyed:**
- All Azure resources (Function App, APIM, CosmosDB, etc.)
- Cloudflare DNS records and Workers
- Auth0 API resource server and credentials
- Terraform state becomes empty

#### Verify Complete Destruction

```bash
# Azure resource group should not exist
az group exists --name freedomtimes-staging-rg  # Should return 'false'

# Terraform state should be empty
terraform -chdir=infra/terraform/environments/staging state list  # No output
```

---

### 2. Deploy/Setup an Environment (Local)

**Preferred:** one-command deploy scripts — [web/docs/DEPLOY.md](web/docs/DEPLOY.md#local-deploy-scripts) (`deploy-staging-local.ps1`, `deploy-production-local.ps1`). The manual Terraform steps below are for debugging or partial infra work only.

#### Step 1: Load Environment Variables

```bash
# Load .env.dev into process environment
Get-Content .env.dev | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' -and $_ -notmatch '^#' } | ForEach-Object { $p = $_ -split '=',2; [System.Environment]::SetEnvironmentVariable($p[0].Trim(), $p[1].Trim(), 'Process') }
```

#### Step 2: Initialize Terraform

```bash
# Staging
terraform -chdir=infra/terraform/environments/staging init -input=false

# Production
terraform -chdir=infra/terraform/environments/production init -input=false
```

#### Step 3: Plan & Apply

```bash
# Staging - Plan only (no apply)
.\scripts\terraform-run.ps1 `
  -Environment staging `
  -Operation plan `
  -LoadEnvFiles

# Staging - Plan and Apply
.\scripts\terraform-run.ps1 `
  -Environment staging `
  -Operation apply `
  -LoadEnvFiles

# Production - Plan only
.\scripts\terraform-run.ps1 `
  -Environment production `
  -Operation plan `
  -LoadEnvFiles `
  -AllowProduction

# Production - Plan and Apply
.\scripts\terraform-run.ps1 `
  -Environment production `
  -Operation apply `
  -LoadEnvFiles `
  -AllowProduction
```

#### Step 4: Deploy Cloudflare Worker Secrets

After Terraform apply completes, sync Auth0 credentials to the Cloudflare Worker:

```bash
# Staging
.\scripts\set-github-secrets.ps1 `
  -Target Staging `
  -SyncCloudflareWorkerSecrets

# Production
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncCloudflareWorkerSecrets `
  -AllowProduction
```

This script:
1. Reads Auth0 login app credentials from `.env.dev`
2. Uploads them to Cloudflare Worker via `npx wrangler secret put`

#### Step 5: Deploy the Function App

```bash
# Get the function app name from Terraform output
$appName = (terraform -chdir=..\..\infra\terraform\environments\staging output -json | ConvertFrom-Json).azure_function_app_name.value

# Deploy
func azure functionapp publish $appName --build remote --javascript
```

#### Step 6: Deploy the Cloudflare Worker

```bash
npm install
npm run build

# Staging
npx wrangler deploy --config wrangler.jsonc --env staging

# Production
npx wrangler deploy --config wrangler.jsonc --env production
```

---

## Deploy troubleshooting

When `deploy-staging-local.ps1` or `deploy-production-local.ps1` fails, see **[web/docs/DEPLOY.md](web/docs/DEPLOY.md)** — canonical deploy reference with [decision table](web/docs/DEPLOY.md#for-ai-agents), [script matrix](web/docs/DEPLOY.md#local-deploy-scripts), and [symptom index](web/docs/DEPLOY.md#quick-symptom-index). Common failures: FCM preflight, Turso secrets after worker rename, wrangler cwd, Terraform worker lifecycle.

Production deploy preflight requires production VAPID keys plus FCM credentials — details in [DEPLOY.md § FCM keys](web/docs/DEPLOY.md#fcm-keys-deploy-preflight).

---

## Syncing Secrets & Variables

### Two Sync Paths

1. **Local → GitHub**: Prepare new credentials locally, sync to GitHub for CI/CD
2. **GitHub → Cloudflare**: the Terraform workflows set Worker secrets only on a manual dispatch with the worker-deploy input (`staging_worker_deploy` / `production_worker_deploy`). Plan-only runs never touch Worker secrets. Local deploys (`deploy-*-local.ps1`) sync Worker secrets themselves.

---

### Local → GitHub Sync

Use `scripts/set-github-secrets.ps1` to push secrets and variables to GitHub Actions.

`set-github-secrets.ps1` reads sync inputs from `.env.dev`.

For Android push credentials, do not generate service-account keys during deploy/apply. Prepare them locally in `.env.dev`, then use the existing secret-sync flow.

#### Preparing Android FCM credentials locally

Use `scripts/populate-android-fcm-env.ps1` to populate the Android FCM entries in `.env.dev` from a Google service-account JSON key. The script can either read an existing JSON key file or ask `gcloud` to generate a temporary key for an existing service account.

Examples:

```powershell
# Populate PUSH_PRODUCTION_ANDROID_FCM_* in .env.dev (production scheduler owns Android FCM; staging does not).

# Generate a temporary key via gcloud for an existing service account:
.\scripts\populate-android-fcm-env.ps1 `
  -ProjectId <firebase-project-id> `
  -ServiceAccountEmail <service-account-email>

# Or reuse an existing downloaded JSON key file:
.\scripts\populate-android-fcm-env.ps1 `
  -JsonKeyPath C:\path\to\firebase-service-account.json
```

After that, push the values outward using the normal sync commands:

```powershell
.\scripts\set-github-secrets.ps1 -Target Staging -SyncCloudflareWorkerSecrets

.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncCloudflareWorkerSecrets `
  -AllowProduction
```

If you also need GitHub Actions to hold the same values, run:

```powershell
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncGitHubSecretsAndVars `
  -AllowProduction
```

`set-github-secrets.ps1` now refuses to sync unresolved placeholder values like `<firebase-project-id>` so bad values do not get pushed to Cloudflare or GitHub.

#### Prerequisites

1. **GitHub CLI authenticated:**
   ```bash
   gh auth login  # Interactive login
   ```

2. **.env.dev up-to-date** with all secrets and vars

#### Syncing Secrets to GitHub

```bash
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncGitHubSecretsAndVars `
  -AllowProduction
```

**Secrets synced (from `.env.dev`):**
- `TF_VAR_CLOUDFLARE_API_TOKEN`
- `TF_VAR_CLOUDFLARE_ANALYTICS_API_TOKEN` (also accepts house name `ANALYTICS_CF_TOKEN`)
- `TF_VAR_CLOUDFLARE_ACCOUNT_ID`
- `TF_VAR_CLOUDFLARE_ZONE_ID`
- `TF_VAR_AUTH0_DOMAIN`
- `TF_VAR_AUTH0_MANAGEMENT_CLIENT_ID`
- `TF_VAR_AUTH0_MANAGEMENT_CLIENT_SECRET`
- `AUTH0_LOGIN_APP_CLIENT_ID_STAGING`
- `AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING`
- `AUTH0_LOGIN_APP_CLIENT_ID_PRODUCTION`
- `AUTH0_LOGIN_APP_CLIENT_SECRET_PRODUCTION`
- `TURSO_TOKEN` (production Turso Platform API token, mapped to `TF_VAR_turso_api_token`; first non-empty of `TURSO_PLATFORM_API_TOKEN`, `TF_VAR_turso_api_token`, `TURSO_TOKEN`)
- `TURSO_TOKEN_STAGING` (staging Turso Platform API token, mapped to `TF_VAR_turso_api_token`; first non-empty of `TURSO_TOKEN_STAGING`, `TURSO_PLATFORM_API_TOKEN`, `TF_VAR_turso_api_token`, `TURSO_TOKEN`)
- `TURSO_STAGING_EMDASH_DB_URL` and `TURSO_STAGING_EMDASH_DB_TOKEN`: the staging EmDash DB URL and token, mirroring `TURSO_PRODUCTION_EMDASH_DB_URL` / `TURSO_PRODUCTION_EMDASH_DB_TOKEN`. When both are set, **Deploy Worker to Staging** (`deploy-worker.yml`) skips its Terraform setup and init and uses them, so staging deploys do not depend on HCP Terraform Cloud; otherwise it reads the Terraform outputs as before. **Both are `staging` environment secrets** (`gh secret set NAME --env staging`), never repo secrets: only the staging job (`environment: staging`) needs them. The token is minted **with an expiry** and rotated before it lapses; see [Staging EmDash Turso secrets: scope, expiry and rotation](web/docs/DEPLOY.md#staging-emdash-turso-secrets-scope-expiry-and-rotation). (When these were added on 14 Dec 2026, in #209, the token was a repo secret minted without expiry; PR #212's post-merge checklist moves it.)
  - Both lists come from `Get-TursoPlatformApiTokenCandidateNames` in `scripts/terraform-turso-env.ps1`, the order Terraform uses locally. Before uploading either one, the script probes it against the Turso Platform API and warns on a 401 (it still uploads, and never prints the value).
- `TURSO_PRODUCTION_EMDASH_DB_TOKEN` (production EmDash DB JWT). This is the single source of the production EmDash token: `terraform-production.yml` fails with a clear error when the secret is missing, and `Resolve-ProductionEmdashTursoToken` in `resolve-turso-build-credentials.ps1` reads the same key from `.env.dev` locally (Cloud Agents may instead pair the process `TURSO_AUTH_TOKEN`, AGENTS.md CA-14 and CA-21). Terraform no longer mints this token: `turso_database_token.emdash` and its `turso_database_auth_token` output were retired after Turso rejected the minted JWT ([#137](https://github.com/cultpodcasts/freedomtimes/issues/137)).
- `PUSH_PRODUCTION_ANDROID_FCM_PROJECT_ID`, `PUSH_PRODUCTION_ANDROID_FCM_CLIENT_EMAIL`, `PUSH_PRODUCTION_ANDROID_FCM_PRIVATE_KEY` (required by the production workflow's scheduler secret check, even on plan-only runs)
- `EMDASH_AUTH_SECRET_STAGING`
- `EMDASH_PREVIEW_SECRET_STAGING`
- `EMDASH_AUTH_SECRET_PRODUCTION`
- `EMDASH_PREVIEW_SECRET_PRODUCTION`

**Variables synced (from `.env.dev`):**
- `API_UPSTREAM_MODE`
- `AUTH0_API_AUDIENCE`
- `AUTH0_API_AUDIENCE_STAGING`
- `COOKIE_BASE_DOMAIN`
- `AUTH0_ROLES_CLAIM_NAMESPACE`
- `TF_VAR_TURSO_ORGANIZATION`
- `TF_VAR_ROUTE_PATTERN_STAGING`
- `TF_VAR_ROUTE_PATTERN_PRODUCTION`
- `TF_VAR_WORKER_NAME_STAGING`
- `TF_VAR_WORKER_NAME_PRODUCTION`
- `TF_VAR_MANAGE_APEX_DNS_RECORD_STAGING`
- `TF_VAR_MANAGE_APEX_DNS_RECORD_PRODUCTION`
- `TF_VAR_APEX_DNS_RECORD_CONTENT_STAGING`
- `TF_VAR_APEX_DNS_RECORD_CONTENT_PRODUCTION`
- `TF_VAR_WORKSPACE_URL_STAGING`
- `TF_VAR_WORKSPACE_URL_PRODUCTION`
- `TF_VAR_API_MANAGEMENT_ALLOWED_ORIGINS_STAGING`
- `TF_VAR_API_MANAGEMENT_ALLOWED_ORIGINS_PRODUCTION`
- `TF_VAR_PAGE_VIEWS_DATASET_STAGING` (Analytics Engine dataset id; prefers `terraform output page_views_dataset`)
- `TF_VAR_PAGE_VIEWS_DATASET_PRODUCTION`

---

### Obtain a Staging Auth0 M2M Token (client_credentials)

Use this when you need a non-interactive API token for `https://api-staging.freedomtimes.news`.

#### Prerequisites

1. Staging Terraform has been applied after Auth0 changes.
2. `.env.dev` contains the current Terraform-managed staging app credentials:
   - `AUTH0_LOGIN_APP_CLIENT_ID_STAGING`
   - `AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING`
   - `TF_VAR_AUTH0_DOMAIN`

#### Sync local staging Auth0 app credentials from Terraform outputs

```powershell
$clientId = 'module.auth0_app.application_id' | terraform -chdir=infra/terraform/environments/staging console
$clientSecret = 'nonsensitive(module.auth0_app.client_secret)' | terraform -chdir=infra/terraform/environments/staging console

$clientId = $clientId.Trim('"')
$clientSecret = $clientSecret.Trim('"')

$path = '.env.dev'
$content = Get-Content $path -Raw
$content = [regex]::Replace($content, '(?m)^AUTH0_LOGIN_APP_CLIENT_ID_STAGING=.*$', "AUTH0_LOGIN_APP_CLIENT_ID_STAGING=$clientId")
$content = [regex]::Replace($content, '(?m)^AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING=.*$', "AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING=$clientSecret")
Set-Content -Path $path -Value $content -NoNewline
```

#### Request a token (without printing the token value)

```powershell
$pairs = @{}
Get-Content .env.dev |
  Where-Object { $_ -match '=' -and $_ -notmatch '^\s*#' } |
  ForEach-Object { $k,$v = $_ -split '=',2; $pairs[$k.Trim()] = $v.Trim() }

$domain = $pairs['TF_VAR_AUTH0_DOMAIN']
if ($domain -notmatch '^https?://') { $domain = "https://$domain" }
$domain = $domain.TrimEnd('/')

$body = @{
  grant_type = 'client_credentials'
  client_id = $pairs['AUTH0_LOGIN_APP_CLIENT_ID_STAGING']
  client_secret = $pairs['AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING']
  audience = 'https://api-staging.freedomtimes.news'
}

$resp = Invoke-RestMethod -Method Post -Uri "$domain/oauth/token" -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress)
"token_type=$($resp.token_type) expires_in=$($resp.expires_in)"
```

If this returns `401 Unauthorized`, local credentials are stale. Re-run the credential sync step above.

#### Dry Run (Preview)

```bash
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncGitHubSecretsAndVars `
  -DryRun `
  -AllowProduction
```

---

## GitHub Actions Deployment Workflow

### What these workflows are for

Freedom Times deploys from the operator machine with `scripts/deploy-staging-local.ps1` and `scripts/deploy-production-local.ps1` ([web/docs/DEPLOY.md](web/docs/DEPLOY.md#local-deploy-scripts)). `terraform-staging.yml` and `terraform-production.yml` are mainly a **plan check**. Pull requests (staging) and pushes run `terraform plan` and the plan guards, and change nothing. EmDash migrate + `--check` are owned by [`deploy-worker.yml`](web/docs/DEPLOY.md#standard-path-github-actions-deploy-workeryml) on the standard path (or by these workflows only when `*_worker_deploy=true`).

**A CI apply never re-uploads the Worker script.** Every plan after a local `wrangler deploy` shows the `holding_page` drift (`1 to change`, see [NON_TERRAFORM_RESOURCES.md](NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift)). Applying that in CI would leave the live Worker on Terraform's single-module upload until a later step deploys with wrangler, and the workflows have no recovery or placement check for that gap ([#116](https://github.com/cultpodcasts/freedomtimes/issues/116)). So `Guard Worker Script Upload Plan` refuses any apply dispatch whose plan touches `cloudflare_workers_script.holding_page`, even when the worker-deploy input is also set. The run stops at the guard, before anything is applied, migrated or deployed. While that drift exists, which is after every local deploy, **an apply dispatch is expected to fail by design**. Apply Terraform changes that touch the Worker with `deploy-*-local.ps1`.

### Triggering runs

#### Staging: pull requests (plan-only)

Pull requests to `main` that touch `infra/terraform/**` (which includes `*.tf`, `*.tfvars` and `.terraform.lock.hcl`) run `terraform-staging.yml` **plan-only**. Nothing else starts it: a change to `web/`, docs, other scripts (including the plan guard scripts and `scripts/ci-tfc-workspace-lock.sh`) or the workflow file itself does not, so an HCP Terraform outage cannot fail unrelated PRs. There is no push trigger (`deploy-worker.yml` does not depend on this workflow, and no required status check points at it). To test an edit to the workflow, a plan guard script or `scripts/ci-tfc-workspace-lock.sh`, run it with `workflow_dispatch`. When it runs it is Terraform plan and the plan guards. Nothing is applied or deployed (no EmDash migrate `--check`; that stays on `deploy-worker.yml`, or on this workflow when `staging_worker_deploy=true`). Pull requests also get the plan posted as a comment.

#### Staging: manual dispatch

```bash
# Plan-only (default)
gh workflow run terraform-staging.yml

# Apply, for non-Worker Terraform changes only. Refused at the guard while the holding_page drift exists.
gh workflow run terraform-staging.yml -f staging_terraform_apply=true
```

For a real staging deploy, including any Terraform change that touches the Worker, run `pwsh ./scripts/deploy-staging-local.ps1`.

#### Production: push to `main` (plan-only)

A push to `main` that touches `infra/terraform/**` runs `terraform-production.yml` **plan-only** (nothing else starts it: a push that changes only `web/`, docs, scripts, the plan guards or the workflow file does not; test those with `workflow_dispatch`): Terraform plan and the plan guards. Nothing is applied or deployed (no EmDash migrate `--check`; that stays on `deploy-worker.yml`).

#### Production: manual dispatch

```bash
# Plan-only (default)
gh workflow run terraform-production.yml

# Apply, for non-Worker Terraform changes only. Refused at the guard while the holding_page drift exists.
gh workflow run terraform-production.yml -f production_terraform_apply=true
```

For a real production deploy, including any Terraform change that touches the Worker, back up production and run `pwsh ./scripts/deploy-production-local.ps1` ([PRODUCTION_RELEASE_RUNBOOK.md §2b](PRODUCTION_RELEASE_RUNBOOK.md#2b-local-production-deploy-fallback)).

### Workflow Steps (Production Example)

1. **Checkout**: Pull repo code
2. **Resolve run mode**: Work out once whether this run applies Terraform (`apply`) and mutates the Worker (`deploy`), from the dispatch inputs. Every later step reads `steps.mode.outputs.*`.
3. **Setup Terraform**: Install TF 1.14.8 (`hashicorp/setup-terraform@v4`)
4. **Validate Environment**: Check all required secrets/vars present (including `TF_VAR_cloudflare_analytics_api_token`)
5. **Preflight Unlock** (`scripts/ci-tfc-workspace-lock.sh preflight`, step id `tfc_preflight`): read the HCP Terraform workspace and unlock a stale lock. Every call is bounded (10 s connect, 20 s per attempt, 3 attempts, 3-minute step cap). It fails the run with `HCP Terraform unreachable` (no HTTP response, e.g. app.terraform.io down) or `HCP Terraform API error` (401/403/404, or a workspace JSON without an `ws-` id or a true/false lock state), never silently. On `HCP Terraform unreachable`, check https://status.hashicorp.com/ and re-run once it is healthy.
6. **Terraform Init**: Initialize remote state
7. **Terraform Validate**: Check syntax
8. **Terraform Plan**: Generate execution plan. The workflows no longer run `terraform import` / `terraform state rm` steps; adopting or forgetting resources is done with config-level `import {}` / `removed {}` / `moved {}` blocks.
9. **Plan guards**: Turso database and Worker Turso-secret guards, then `Guard Worker Script Upload Plan` immediately before apply. That guard runs on every plan. On plan-only runs it only reports: a notice when the plan touches the Worker script (`BLOCKED:`, the expected `holding_page` drift), or a warning when it could not check the plan at all. On an apply run it refuses any plan that touches the Worker script, so an apply dispatch is blocked by design while that drift exists (see above and [NON_TERRAFORM_RESOURCES.md](NON_TERRAFORM_RESOURCES.md#terraform-holding-page-drift)).
10. **Terraform Apply**: Only on manual dispatch with `production_terraform_apply=true`, and only if the guard passed
11. **Capture Outputs**: Retrieve Terraform outputs (Auth0 client ID, Turso URLs/tokens). The production EmDash token comes only from the `TURSO_PRODUCTION_EMDASH_DB_TOKEN` secret (AGENTS.md CA-21); the step fails if that secret is missing. Terraform no longer mints it ([#137](https://github.com/cultpodcasts/freedomtimes/issues/137)).
12. **Fetch Auth0 App Secret**: Query Auth0 Management API for client secret
13. **Build Worker**: Always (read-only build; plan-only does not run EmDash migrate `--check`)
14. **Mutating steps** (Turso SQL, EmDash migrate, wrangler deploy, Worker secrets, then EmDash migrate `--check`): Only on manual dispatch with `production_worker_deploy=true`
15. **Cleanup** (`scripts/ci-tfc-workspace-lock.sh cleanup`): unlock the workspace if a lock is still held. Runs only when the preflight succeeded (an unreachable HCP Terraform leaves no lock of ours), with the same 3-minute cap. A failed unlock POST only warns; the next preflight clears a stale lock. In both steps an unlock answered with HTTP 409 triggers one re-read of the workspace: unlocked means a retried POST had already landed and counts as success; still locked means another user or run holds the lock, so the preflight fails with `HCP Terraform workspace locked` and cleanup warns and leaves that lock alone.

### Retired: 2-pass API CNAME proxying

The Azure APIM custom-domain two-pass flow (unproxied CNAME for the ownership check, then a re-proxy apply) is retired with Azure. No workflow re-proxies the API CNAME.

---

## Sync Script Reference

`scripts/set-github-secrets.ps1` is a lightweight wrapper for secret/variable management.

### Signature

```powershell
.\scripts\set-github-secrets.ps1 `
  [-Target <string>] `           # "Staging" or "Production"
  [-SyncCloudflareWorkerSecrets] # Push Auth0 creds to Cloudflare Worker
  [-SyncGitHubSecretsAndVars] `  # Push secrets/vars to GitHub Actions
  [-DryRun] `                    # Preview (no changes)
  [-AllowProduction]             # Safety flag required for production
```

### Examples

**Sync Cloudflare Worker secrets for staging:**
```bash
.\scripts\set-github-secrets.ps1 -Target Staging -SyncCloudflareWorkerSecrets
```

**Sync GitHub secrets/vars for production (requires explicit approval):**
```bash
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncGitHubSecretsAndVars `
  -AllowProduction
```

**Preview what would be synced (dry run):**
```bash
.\scripts\set-github-secrets.ps1 `
  -Target Production `
  -SyncGitHubSecretsAndVars `
  -DryRun `
  -AllowProduction
```

**Sync only staging secrets, keep GitHub out:**
```bash
.\scripts\set-github-secrets.ps1 -Target Staging -SyncCloudflareWorkerSecrets -SyncGitHubSecretsAndVars
```

### What It Does

#### Cloudflare Worker Secrets (`-SyncCloudflareWorkerSecrets`)

Reads from local env and pushes to via `npx wrangler`:
```powershell
npx wrangler secret put AUTH0_DOMAIN --config wrangler.jsonc --env staging
npx wrangler secret put AUTH0_CLIENT_ID --config wrangler.jsonc --env staging
npx wrangler secret put AUTH0_CLIENT_SECRET --config wrangler.jsonc --env staging
```

#### GitHub Secrets & Variables (`-SyncGitHubSecretsAndVars`)

Uses `gh` CLI to create/update repository secrets and variables. Requires `-AllowProduction` flag for production to avoid accidental updates.

---

## Adding a New Environment

To add a new environment (e.g., "qa"):

### 1. Create Terraform Environment Directory

```bash
mkdir -p infra/terraform/environments/qa
cp infra/terraform/environments/staging/{main.tf,variables.tf,outputs.tf,versions.tf} infra/terraform/environments/qa/
```

### 2. Update Variable Defaults

Edit `infra/terraform/environments/qa/variables.tf`:

```hcl
variable "auth0_api_identifier" {
  description = "Auth0 API identifier (audience) for QA"
  type        = string
  default     = "https://api-qa.freedomtimes.news"
}

variable "workspace_url" {
  type    = string
  default = "https://qa.freedomtimes.news"
}

variable "api_custom_hostname" {
  type    = string
  default = "api-qa.freedomtimes.news"
}

# ... update route_pattern, worker_name, etc.
```

### 3. Create Environment Overlay Files

```bash
# .env.qa (local-only, not committed)
AUTH0_LOGIN_APP_CLIENT_ID_QA=<qa-auth0-client-id>
AUTH0_LOGIN_APP_CLIENT_SECRET_QA=<qa-auth0-client-secret>
```

### 4. Update terraform-run.ps1

Edit `scripts/terraform-run.ps1` to recognize the new environment:

```powershell
if ($Environment -eq "qa") {
    $envFilePath = ".env.qa"
    $audience_var = "AUTH0_API_AUDIENCE_QA"
    # ... rest of suffix logic
}
```

### 5. Create GitHub Actions Workflow

Copy `.github/workflows/terraform-staging.yml` to `.github/workflows/terraform-qa.yml` and update:

```yaml
name: Terraform - QA

on:
  push:
    branches: [feat/qa-branch]  # or your QA branch name
    # ...
  
env:
  QA_TERRAFORM_APPLY: "false"

jobs:
  terraform:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: infra/terraform/environments/qa
    # ... update all TF_VAR references to QA-specific vars
```

### 6. Sync New Environment Secrets to GitHub

After creating `.env.qa` locally:

```bash
.\scripts\set-github-secrets.ps1 `
  -Target QA `
  -SyncGitHubSecretsAndVars
```

(Requires updating the script to handle the QA target first.)

---

## Local Development

### Setup: Pointing at Remote Backends

Local development typically uses staging or production backends:

#### Option 1: Staging Backend + Local Web App

Best for: Developing worker features without production impact

```bash
cd web

# Point to staging API
npx wrangler dev --config wrangler.jsonc --env staging
```

The worker will proxy to `https://api-staging.freedomtimes.news` (staging APIM).

Environment variables in `wrangler.jsonc` control routing:
```jsonc
{
  "env": {
    "staging": {
      "vars": {
        "API_BASE_URL": "https://api-staging.freedomtimes.news/editorial",
        "COOKIE_BASE_DOMAIN": "freedomtimes.news"
      }
    }
  }
}
```

#### Option 2: Production Backend + Local Web App

**Use with caution:** Modifies cookies/sessions in production!

```bash
cd web

# Point to production API
npx wrangler dev --config wrangler.jsonc --env production
```

### Setup: Local Backend

Development against a local editorial API (Function App running locally):

#### Prerequisites

1. **Azure Functions Core Tools:**
   ```bash
   brew tap azure/homebrew/azure-cli
   brew install azure-functions-core-tools@4
   ```

2. **Node.js 20+** and npm installed

#### Running Local Function App

```bash
cd functions/editorial-api

npm install
npm start  # Starts on http://localhost:7071/api/
```

Test locally:
```bash
curl http://localhost:7071/api/health
# {"ok":true,"stub":true,...}
```

#### Updating Worker Config for Local Backend

Edit `web/wrangler.jsonc` to add local environment:

```jsonc
{
  "env": {
    "local": {
      "vars": {
        "API_BASE_URL": "http://localhost:7071",
        "COOKIE_BASE_DOMAIN": "localhost",
        "AUTH0_API_AUDIENCE": "https://api-staging.freedomtimes.news"  // Still use staging Auth0
      }
    }
  }
}
```

Run worker pointing to local API:

```bash
cd web
npx wrangler dev --config wrangler.jsonc --env local
```

Worker runs on `http://localhost:8787`, proxies requests to `http://localhost:7071`.

#### Debugging Locally

Both worker and Function App should output logs to console:

**Function App logs:**
```
[7/6/2026 10:15:30 AM] Executing 'Functions.editorialHealth' (Reason='This function was programmatically called via the host APIs.', Id=...)
[7/6/2026 10:15:30 AM] editorialHealth ...
```

**Worker logs:**
```
[wrangler] Ready on http://localhost:8787
```

---

## `.env.dev` Example

### Complete Reference

Replace placeholder values with real secrets/credentials. **Never commit this file.**

See `.env.dev.example` in the repository for an up-to-date template.

**Template structure:**

```bash
# ============================================
# SHARED SECRETS (same for all environments)
# ============================================

# Azure
ARM_CLIENT_ID=<azure-sp-client-id>
ARM_CLIENT_SECRET=<azure-sp-secret>
ARM_SUBSCRIPTION_ID=<azure-subscription-id>
ARM_TENANT_ID=<azure-tenant-id>

# Cloudflare
TF_VAR_CLOUDFLARE_API_TOKEN=<cloudflare-api-token>
TF_VAR_CLOUDFLARE_ACCOUNT_ID=<cloudflare-account-id>
TF_VAR_CLOUDFLARE_ZONE_ID=<cloudflare-zone-id>

# Auth0 (Management API - same tenant for both environments)
TF_VAR_AUTH0_DOMAIN=freedomtimes.uk.auth0.com
TF_VAR_AUTH0_MANAGEMENT_CLIENT_ID=<auth0-mgmt-client-id>
TF_VAR_AUTH0_MANAGEMENT_CLIENT_SECRET=<auth0-mgmt-secret>

# ============================================
# ENVIRONMENT-SPECIFIC SECRETS
# ============================================

# STAGING
TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_STAGING=<base64-pfx-cert>
# Cloud Agent / secret-store size limits: split the PFX base64 instead of the full key.
# terraform-preflight.ps1 and terraform-run.ps1 join _1 + _2 in memory.
# TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_STAGING_1=<pfx-base64-part-1>
# TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_STAGING_2=<pfx-base64-part-2>
TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_PASSWORD_STAGING=<pfx-password>
AUTH0_LOGIN_APP_CLIENT_ID_STAGING=<auth0-client-id>
AUTH0_LOGIN_APP_CLIENT_SECRET_STAGING=<auth0-client-secret>

# PRODUCTION
TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_PRODUCTION=<base64-pfx-cert>
# Cloud Agent / secret-store size limits: split the PFX base64 instead of the full key.
# terraform-preflight.ps1 and terraform-run.ps1 join _1 + _2 in memory.
# TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_PRODUCTION_1=<pfx-base64-part-1>
# TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_BASE64_PRODUCTION_2=<pfx-base64-part-2>
TF_VAR_API_CUSTOM_HOSTNAME_CERTIFICATE_PASSWORD_PRODUCTION=<pfx-password>
AUTH0_LOGIN_APP_CLIENT_ID_PRODUCTION=<auth0-client-id>
AUTH0_LOGIN_APP_CLIENT_SECRET_PRODUCTION=<auth0-client-secret>

# ============================================
# SHARED VARIABLES (same for all environments)
# ============================================

TF_VAR_AZURE_LOCATION=uksouth
API_UPSTREAM_MODE=apim
AUTH0_API_AUDIENCE=https://api.freedomtimes.news
COOKIE_BASE_DOMAIN=freedomtimes.news
AUTH0_ROLES_CLAIM_NAMESPACE=https://freedomtimes.news/roles

# ============================================
# ENVIRONMENT-SPECIFIC VARIABLES
# ============================================

# STAGING
TF_VAR_ROUTE_PATTERN_STAGING=staging.freedomtimes.news/*
TF_VAR_WORKER_NAME_STAGING=freedomtimes-staging
TF_VAR_MANAGE_APEX_DNS_RECORD_STAGING=false
TF_VAR_APEX_DNS_RECORD_CONTENT_STAGING=192.0.2.1
TF_VAR_API_CUSTOM_HOSTNAME_STAGING=api-staging.freedomtimes.news
TF_VAR_WORKSPACE_URL_STAGING=https://staging.freedomtimes.news
TF_VAR_API_MANAGEMENT_ALLOWED_ORIGINS_STAGING="https://staging.freedomtimes.news,https://freedomtimes.news"

# PRODUCTION
TF_VAR_ROUTE_PATTERN_PRODUCTION=freedomtimes.news/*
TF_VAR_WORKER_NAME_PRODUCTION=freedomtimes
TF_VAR_MANAGE_APEX_DNS_RECORD_PRODUCTION=true
TF_VAR_APEX_DNS_RECORD_CONTENT_PRODUCTION=192.0.2.1
TF_VAR_API_CUSTOM_HOSTNAME_PRODUCTION=api.freedomtimes.news
TF_VAR_WORKSPACE_URL_PRODUCTION=https://freedomtimes.news
TF_VAR_API_MANAGEMENT_ALLOWED_ORIGINS_PRODUCTION="https://freedomtimes.news"
```

---

## Summary: Common Tasks

### I want to tear down staging and redeploy it locally

After teardown, prefer the one-command deploy (see [DEPLOY.md](web/docs/DEPLOY.md#local-deploy-scripts)):

```powershell
.\scripts\deploy-staging-local.ps1
```

Manual sequence (debugging only):

```bash
# 1. Delete Action Group
az monitor action-group delete --resource-group freedomtimes-staging-rg --name "Application Insights Smart Detection"

# 2. Destroy
.\scripts\terraform-run.ps1 -Environment staging -Operation destroy -LoadEnvFiles -AutoApprove

# 3. Re-init and apply (or use deploy-staging-local.ps1 for apply + worker deploy)
terraform -chdir=infra/terraform/environments/staging init
.\scripts\deploy-staging-local.ps1

# Alternative manual tail after terraform apply:
# .\scripts\set-github-secrets.ps1 -Target Staging -SyncCloudflareWorkerSecrets
# pwsh ./scripts/deploy-staging-local.ps1 -WorkersOnly
```

### I want to deploy production via GitHub Actions

Normally you don't: web Worker releases go through `deploy-worker.yml` on merge to `main` ([web/docs/DEPLOY.md § Standard path](web/docs/DEPLOY.md#standard-path-github-actions-deploy-workeryml)); the local fallback is `pwsh ./scripts/deploy-production-local.ps1` ([PRODUCTION_RELEASE_RUNBOOK.md §2b](PRODUCTION_RELEASE_RUNBOOK.md#2b-local-production-deploy-fallback)). The CI wrapper is:

```bash
.\scripts\production-release.ps1 -TerraformMode apply -Watch -AllowProduction
```

This dispatches and watches `.github/workflows/terraform-production.yml` with apply and worker deploy enabled. While the `holding_page` drift exists, which is after every local deploy, that run is **refused at `Guard Worker Script Upload Plan`** before anything is applied, migrated or deployed ([see above](#what-these-workflows-are-for)). `-TerraformMode plan` still works as a read-only check.

Recommended pre-apply checkpoint and rollback helpers:

> Turso CLI operations: see **[docs/CLI_PATHS_WINDOWS.md](docs/CLI_PATHS_WINDOWS.md)** (WSL-only in this workspace).

```bash
# GitHub Actions release path — Worker-resolved backup (do not assume named freedomtimes-emdash-production):
.\scripts\backup-production-emdash.ps1 -AllowProduction
# then commit freedomtimes-agents/data/backups/prod-emdash-YYYYMMDD-HHMMSS.json

# Local full deploy — automatic unless -SkipTursoBackup:
# pwsh ./scripts/deploy-production-local.ps1

# Emergency failback: retarget Worker to last verified branch (canonical DR):
# sibling freedomtimes-agents/docs/DISASTER_RECOVERY.md
.\scripts\disaster-recover-production-emdash.ps1 -AllowProduction -FromBranch <prod-rollback-YYYYMMDD-HHMMSS>
# Site down (its safety backup cannot prove the live DB, #148)? Add -SkipLiveProvenanceCheck.
# Never for a host mismatch; -SkipSafetyBackup takes no backup at all (web/docs/DEPLOY.md).
```

```bash
# 1. Ensure secrets synced to GitHub (one-time)
.\scripts\set-github-secrets.ps1 -Target Production -SyncGitHubSecretsAndVars -AllowProduction

# 2. Commit changes to main
git add .
git commit -m "Deploy production"
git push origin main

# 3. Back up production, then deploy from the operator machine (Terraform + build + migrate + wrangler + placement check)
pwsh ./scripts/deploy-production-local.ps1

# CI apply (production_terraform_apply=true) is for non-Worker Terraform changes only. While the
# holding_page drift exists (after every local deploy) the guard refuses it before anything changes.
# Plan-only check: gh workflow run terraform-production.yml
```

### I want to test with production backend locally

```bash
cd web
npx wrangler dev --config wrangler.jsonc --env production
# Opens http://localhost:8787
```

### I want to test with local Function App backend

```bash
# Terminal 1: Run Function App
cd functions/editorial-api
npm start  # http://localhost:7071

# Terminal 2: Run Worker pointing to local Function App
cd web
npx wrangler dev --config wrangler.jsonc --env local
# Opens http://localhost:8787, proxies to http://localhost:7071
```

