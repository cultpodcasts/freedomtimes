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

  -NoWorkerProxy (agents: no production wrangler): the backup runs with
  -NoWorkerProxy -SkipFileExport, so the source is proven by the live provenance hash
  (/api/deploy-provenance.json, #148) instead of wrangler, and no .db is exported. The gate
  accepts a fresh verified backup proven either way (web/scripts/lib/backup-metadata-gate.mjs).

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
    [switch]$NoWorkerProxy
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not $AllowProduction) {
    throw "Refusing production promote without -AllowProduction."
}

$repoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $repoRoot
try {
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
        if ($NoWorkerProxy) {
            # No production wrangler; proven by the live provenance hash; no .db export.
            $backupArgs += @("-NoWorkerProxy", "-SkipFileExport")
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
