# Runs terraform for this directory, with the Cloudflare and Terraform Cloud values from .env.dev.
# Usage: ./run.ps1 init | ./run.ps1 plan -out=tfplan | ./run.ps1 apply tfplan | ./run.ps1 output
# The process environment is put back afterwards.
# It lives here, not in scripts/, so that changing it does not deploy a Worker (deploy-worker.yml).
$ErrorActionPreference = "Stop"

# The repo root's .env.dev. A git worktree has none, so fall back to the main checkout's.
$envFile = Join-Path $PSScriptRoot "../../../../.env.dev"
if (-not (Test-Path $envFile)) {
    $gitDir = git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir 2>$null
    if ($gitDir) { $envFile = Join-Path (Split-Path $gitDir -Parent) ".env.dev" }
}

# name in .env.dev -> name terraform sees
$map = [ordered]@{
    TF_VAR_CLOUDFLARE_API_TOKEN  = "TF_VAR_cloudflare_api_token"
    TF_VAR_CLOUDFLARE_ACCOUNT_ID = "TF_VAR_cloudflare_account_id"
    TF_VAR_CLOUDFLARE_ZONE_ID    = "TF_VAR_cloudflare_zone_id"
    TF_TOKEN_APP_TERRAFORM_IO    = "TF_TOKEN_app_terraform_io"
}

$values = @{}
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
}

$saved = @{}
foreach ($name in $map.Values) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

try {
    foreach ($source in $map.Keys) {
        if ($values[$source]) {
            # Remove first: Windows keeps the old casing of a name, and terraform matches TF_VAR_ names exactly.
            Remove-Item "Env:$($map[$source])" -ErrorAction SilentlyContinue
            [Environment]::SetEnvironmentVariable($map[$source], $values[$source])
        }
    }

    # init and output need no Cloudflare credentials.
    if ($args.Count -gt 0 -and $args[0] -in @("plan", "apply", "destroy", "import", "refresh")) {
        foreach ($key in @("TF_VAR_CLOUDFLARE_API_TOKEN", "TF_VAR_CLOUDFLARE_ACCOUNT_ID", "TF_VAR_CLOUDFLARE_ZONE_ID")) {
            if (-not [Environment]::GetEnvironmentVariable($map[$key])) { throw "Set $key in $envFile." }
        }
    }

    & terraform "-chdir=$PSScriptRoot" @args
    $code = $LASTEXITCODE
}
finally {
    foreach ($name in $map.Values) {
        # Remove-Item, not a null value: PowerShell turns $null into "", which .NET keeps as an empty variable.
        if ($null -eq $saved[$name]) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    }
}
exit $code
