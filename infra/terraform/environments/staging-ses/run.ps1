# Runs terraform for this directory with credentials read from the repo root's .env.dev (git-ignored).
# Usage: ./run.ps1 init | ./run.ps1 plan -out=tfplan | ./run.ps1 apply tfplan | ./run.ps1 output -raw <name>
# Only the keys below are read, and the process environment is put back afterwards.
# It lives here, not in scripts/, so that changing it does not deploy a Worker (deploy-worker.yml).
$ErrorActionPreference = "Stop"

$envFile = Join-Path $PSScriptRoot "../../../../.env.dev"
if (-not (Test-Path $envFile)) { throw "Not found: .env.dev in the repo root (run this from your main checkout, not a worktree)." }

# name in .env.dev -> name terraform sees. The AWS names are prefixed so no other tool picks them up.
$map = [ordered]@{
    NEWSLETTER_TF_AWS_ACCESS_KEY_ID     = "AWS_ACCESS_KEY_ID"
    NEWSLETTER_TF_AWS_SECRET_ACCESS_KEY = "AWS_SECRET_ACCESS_KEY"
    TF_VAR_CLOUDFLARE_API_TOKEN         = "TF_VAR_cloudflare_api_token"
    TF_VAR_CLOUDFLARE_ZONE_ID           = "TF_VAR_cloudflare_zone_id"
    TF_TOKEN_APP_TERRAFORM_IO           = "TF_TOKEN_app_terraform_io"
}

$values = @{}
foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
}

# init and output need no AWS or Cloudflare credentials.
if ($args.Count -gt 0 -and $args[0] -in @("plan", "apply", "destroy", "import", "refresh")) {
    $missing = @($map.Keys | Where-Object { $_ -ne "TF_TOKEN_APP_TERRAFORM_IO" -and -not $values[$_] })
    if ($missing) { throw "Missing from .env.dev: $($missing -join ', ')" }
}

# AWS_SESSION_TOKEN and AWS_PROFILE are cleared so a key from elsewhere cannot be mixed in.
$touched = @($map.Values) + @("AWS_SESSION_TOKEN", "AWS_PROFILE")
$saved = @{}
foreach ($name in $touched) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

try {
    Remove-Item Env:AWS_SESSION_TOKEN, Env:AWS_PROFILE -ErrorAction SilentlyContinue
    foreach ($source in $map.Keys) {
        if ($values[$source]) {
            # Remove first: Windows keeps the old casing of a name, and terraform matches TF_VAR_ names exactly.
            Remove-Item "Env:$($map[$source])" -ErrorAction SilentlyContinue
            [Environment]::SetEnvironmentVariable($map[$source], $values[$source])
        }
    }
    & terraform "-chdir=$PSScriptRoot" @args
    $code = $LASTEXITCODE
}
finally {
    foreach ($name in $touched) {
        # Remove-Item, not a null value: PowerShell turns $null into "", which .NET keeps as an empty variable.
        if ($null -eq $saved[$name]) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    }
}
exit $code
