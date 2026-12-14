<#
.SYNOPSIS
  Mandatory Step 0 wrapper: verified Worker-resolved production backup, then promote.

.DESCRIPTION
  If no .release/rollback-branches metadata with verification.pass=true (24h) exists,
  creates one via backup-production-emdash.ps1. On Linux this no longer needs an
  explicit -UseNativeTurso (the backup script defaults to native turso). The backup
  follows wrangler FT_CONTENT_BACKEND (default turso): a Turso prod-rollback branch +
  local .db, or a wrangler d1 export --remote .sql when production is on D1.
  Then runs promote-post-staging-to-production.mjs.

  Weekly slug guard first: before any backup, runs promote-post-staging-to-production.mjs
  --slug-guard-only (read-only on production), so a refused slug costs no backup.

  Backup path (no production wrangler for agents):
  - Default on Linux/macOS (the agent box, Cloud Agents, CI) and whenever $env:CI or
    $env:CURSOR_AGENT is set: -NoWorkerProxy -SkipFileExport. The source is proven by the live
    provenance hash (/api/deploy-provenance.json, #148) instead of wrangler, and no .db is exported.
  - Default on Windows (Jon's MSI): unchanged, the production Worker proxy (wrangler).
  - -NoWorkerProxy forces the no-wrangler path anywhere; -UseWorkerProxy forces the wrangler
    path (Jon only). The gate accepts a fresh verified backup proven either way
    (web/scripts/lib/backup-metadata-gate.mjs).

.EXAMPLE
  pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug weekly-summary-6-september-2026 -AllowProduction
  pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug sham-aberdeen-ambush-james-taylor-jr-1970 -AllowProduction -DraftOnly
  pwsh ./scripts/promote-post-with-backup-gate.ps1 -Collection posts -Slug <public-slug> -AllowProduction -DraftOnly -NoWorkerProxy
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Slug,
    [string]$Collection = "posts",
    [switch]$AllowProduction,
    [switch]$SkipBackupRefresh,
    [switch]$DraftOnly,
    [switch]$NoWorkerProxy,
    [switch]$UseWorkerProxy
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not $AllowProduction) {
    throw "Refusing production promote without -AllowProduction."
}

if ($NoWorkerProxy -and $UseWorkerProxy) {
    throw "Pass -NoWorkerProxy or -UseWorkerProxy, not both."
}
$agentShaped = (-not $IsWindows) -or ($env:CI -eq "true") -or (-not [string]::IsNullOrWhiteSpace($env:CURSOR_AGENT))
$useNoWorkerProxy = $NoWorkerProxy -or ($agentShaped -and -not $UseWorkerProxy)

$repoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $repoRoot
try {
    # Slug guard before any backup (read-only on production).
    & node (Join-Path $repoRoot "web/scripts/promote-post-staging-to-production.mjs") $Collection $Slug "--slug-guard-only"
    $guardExit = $LASTEXITCODE
    if ($guardExit -eq 3) {
        throw "Weekly slug guard REFUSED $Collection/$Slug (see the reason above). No backup was made and nothing was promoted."
    }
    if ($guardExit -ne 0) {
        throw "Weekly slug guard could not run (exit $guardExit; see above: e.g. missing production PAT, network or 5xx). The slug was not judged. No backup was made and nothing was promoted."
    }

    $verifyScript = Join-Path $repoRoot "web/scripts/verify-production-emdash-backup.mjs"
    $gate = & node $verifyScript --check-metadata auto --max-age-hours 24
    $gateExit = $LASTEXITCODE
    if ($gate) { $gate | ForEach-Object { $_ } }

    if ($gateExit -ne 0) {
        if ($SkipBackupRefresh) {
            throw "No fresh verified production backup, and -SkipBackupRefresh was set. Run backup-production-emdash.ps1 first."
        }
        Write-Host "No fresh verified backup — creating a provenance-proven production checkpoint…" -ForegroundColor Cyan
        # Linux: backup-production-emdash.ps1 now defaults to native turso; still pass
        # -UseNativeTurso when WSL is not the Turso CLI (same rule as deploy).
        $backupArgs = @("-AllowProduction", "-Notes", "pre-promote backup gate")
        if (-not $IsWindows) {
            $backupArgs += "-UseNativeTurso"
        }
        if ($useNoWorkerProxy) {
            # No production wrangler; proven by the live provenance hash; no .db export.
            Write-Host "Backup path: -NoWorkerProxy (no production wrangler; live provenance hash must match)." -ForegroundColor Cyan
            $backupArgs += @("-NoWorkerProxy", "-SkipFileExport")
        }
        else {
            Write-Warning "Backup path: production Worker proxy (wrangler). Agents must not use this; they get -NoWorkerProxy by default (or pass it)."
        }
        & (Join-Path $PSScriptRoot "backup-production-emdash.ps1") @backupArgs
        if ($LASTEXITCODE -ne 0) {
            throw "backup-production-emdash.ps1 failed (exit $LASTEXITCODE). Promote refused."
        }
    }
    else {
        Write-Host "Using existing verified production backup metadata (<24h)." -ForegroundColor Green
    }

    $promoteArgs = @(
        (Join-Path $repoRoot "web/scripts/promote-post-staging-to-production.mjs"),
        $Collection,
        $Slug,
        "--i-understand-production"
    )
    if ($DraftOnly) {
        Write-Host "Promoting $Collection/$Slug as DRAFT ONLY (no content_publish)…" -ForegroundColor Yellow
        $promoteArgs += "--draft-only"
    }
    else {
        Write-Host "Promoting $Collection/$Slug (push notifications may fire)…" -ForegroundColor Yellow
    }
    & node @promoteArgs
    if ($LASTEXITCODE -ne 0) {
        throw "promote-post-staging-to-production.mjs failed (exit $LASTEXITCODE)"
    }
}
finally {
    Pop-Location
}
