# Runs terraform for this directory. AWS credentials come from your `aws login` sign-in (profile
# "freedomtimes", or $env:FT_AWS_PROFILE); the Cloudflare and Terraform Cloud values from .env.dev.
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
    TF_VAR_CLOUDFLARE_API_TOKEN = "TF_VAR_cloudflare_api_token"
    TF_VAR_CLOUDFLARE_ZONE_ID   = "TF_VAR_cloudflare_zone_id"
    TF_TOKEN_APP_TERRAFORM_IO   = "TF_TOKEN_app_terraform_io"
}

$values = @{}
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
}

$awsNames = @("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE")
$touched = @($map.Values) + $awsNames
$saved = @{}
foreach ($name in $touched) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }

try {
    foreach ($source in $map.Keys) {
        if ($values[$source]) {
            # Remove first: Windows keeps the old casing of a name, and terraform matches TF_VAR_ names exactly.
            Remove-Item "Env:$($map[$source])" -ErrorAction SilentlyContinue
            [Environment]::SetEnvironmentVariable($map[$source], $values[$source])
        }
    }

    # init and output need no AWS or Cloudflare credentials.
    if ($args.Count -gt 0 -and $args[0] -in @("plan", "apply", "destroy", "import", "refresh")) {
        foreach ($key in @("TF_VAR_CLOUDFLARE_API_TOKEN", "TF_VAR_CLOUDFLARE_ZONE_ID")) {
            if (-not [Environment]::GetEnvironmentVariable($map[$key])) { throw "Set $key in $envFile." }
        }

        $aws = (Get-Command aws -ErrorAction SilentlyContinue).Source
        if (-not $aws) { $aws = Join-Path $env:LOCALAPPDATA "Programs/Amazon/AWSCLIV2/aws.exe" }
        $awsProfile = if ($env:FT_AWS_PROFILE) { $env:FT_AWS_PROFILE } else { "freedomtimes" }
        $json = & $aws configure export-credentials --profile $awsProfile --format process
        if ($LASTEXITCODE -ne 0) { throw "No AWS credentials. Run: aws login --profile $awsProfile" }
        $credentials = $json | ConvertFrom-Json

        Remove-Item Env:AWS_PROFILE -ErrorAction SilentlyContinue
        $env:AWS_ACCESS_KEY_ID = $credentials.AccessKeyId
        $env:AWS_SECRET_ACCESS_KEY = $credentials.SecretAccessKey
        $env:AWS_SESSION_TOKEN = $credentials.SessionToken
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
