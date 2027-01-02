provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

provider "azurerm" {
  features {}
}

provider "auth0" {
  # Management client credentials: used only for Terraform to manage Auth0 resources
  domain        = var.auth0_domain
  client_id     = var.auth0_management_client_id
  client_secret = var.auth0_management_client_secret
}

provider "turso" {
  api_token = var.turso_api_token
}

locals {
  turso_database_group = trimspace(var.turso_database_group) != "" ? trimspace(var.turso_database_group) : null
  turso_database_token_expiration = trimspace(var.turso_database_token_expiration) != "" ? trimspace(var.turso_database_token_expiration) : null
  turso_database_size_limit = trimspace(var.turso_database_size_limit) != "" ? trimspace(var.turso_database_size_limit) : null
  scheduler_turso_database_group = trimspace(var.scheduler_turso_database_group) != "" ? trimspace(var.scheduler_turso_database_group) : local.turso_database_group
  scheduler_turso_database_token_expiration = trimspace(var.scheduler_turso_database_token_expiration) != "" ? trimspace(var.scheduler_turso_database_token_expiration) : local.turso_database_token_expiration
  scheduler_turso_database_size_limit = trimspace(var.scheduler_turso_database_size_limit) != "" ? trimspace(var.scheduler_turso_database_size_limit) : local.turso_database_size_limit
  subscriptions_turso_database_group = trimspace(var.subscriptions_turso_database_group) != "" ? trimspace(var.subscriptions_turso_database_group) : local.turso_database_group
  subscriptions_turso_database_token_expiration = trimspace(var.subscriptions_turso_database_token_expiration) != "" ? trimspace(var.subscriptions_turso_database_token_expiration) : local.turso_database_token_expiration
  subscriptions_turso_database_size_limit = trimspace(var.subscriptions_turso_database_size_limit) != "" ? trimspace(var.subscriptions_turso_database_size_limit) : local.turso_database_size_limit
  tips_turso_database_group = trimspace(var.tips_turso_database_group) != "" ? trimspace(var.tips_turso_database_group) : local.turso_database_group
  tips_turso_database_token_expiration = trimspace(var.tips_turso_database_token_expiration) != "" ? trimspace(var.tips_turso_database_token_expiration) : local.turso_database_token_expiration
  tips_turso_database_size_limit = trimspace(var.tips_turso_database_size_limit) != "" ? trimspace(var.tips_turso_database_size_limit) : local.turso_database_size_limit
  turso_database_url = format("libsql://%s", turso_database.emdash.hostname)
  scheduler_turso_database_url = format("libsql://%s", turso_database.scheduler.hostname)
  subscriptions_turso_database_url = format("libsql://%s", turso_database.subscriptions.hostname)
  tips_turso_database_url = format("libsql://%s", turso_database.tips.hostname)
  # Operator-provided Account Analytics Read token only (ANALYTICS_CF_TOKEN via -LoadEnvFiles).
  # Terraform never mints analytics tokens and never falls back to var.cloudflare_api_token.
  page_views_analytics_api_token = var.cloudflare_analytics_api_token
}

resource "turso_database" "emdash" {
  organization_name = var.turso_organization
  name              = var.turso_database_name
  group             = local.turso_database_group

  lifecycle {
    prevent_destroy = true
    ignore_changes = [
      group,
      name,
    ]
  }
}

resource "turso_database_configuration" "emdash" {
  count = var.turso_database_delete_protection || local.turso_database_size_limit != null ? 1 : 0

  organization_slug = var.turso_organization
  database_name     = turso_database.emdash.name
  delete_protection = var.turso_database_delete_protection
  size_limit        = local.turso_database_size_limit
}

# The production EmDash database token is no longer minted by Terraform (#137). Turso rejected the
# Terraform-minted JWT ("auth role not found", Oct 2026). TURSO_PRODUCTION_EMDASH_DB_TOKEN (.env.dev
# locally, repo secret in CI) is the single source (AGENTS.md CA-21). destroy = false: Terraform only
# forgets the resource, so there is no Turso API call, and the database and the live Worker's own
# TURSO_AUTH_TOKEN secret are untouched. Plans show "1 to forget" until a local apply (for example a full
# scripts/deploy-production-local.ps1 run, not -WorkerOnly) records it.
removed {
  from = turso_database_token.emdash

  lifecycle {
    destroy = false
  }
}

resource "turso_database" "scheduler" {
  organization_name = var.turso_organization
  name              = var.scheduler_turso_database_name
  group             = local.scheduler_turso_database_group

  lifecycle {
    prevent_destroy = true
    ignore_changes = [
      group,
      name,
    ]
  }
}

resource "turso_database_configuration" "scheduler" {
  count = var.scheduler_turso_database_delete_protection || local.scheduler_turso_database_size_limit != null ? 1 : 0

  organization_slug = var.turso_organization
  database_name     = turso_database.scheduler.name
  delete_protection = var.scheduler_turso_database_delete_protection
  size_limit        = local.scheduler_turso_database_size_limit
}

resource "turso_database_token" "scheduler" {
  organization_name = var.turso_organization
  database_name     = turso_database.scheduler.name
  authorization     = var.scheduler_turso_database_token_authorization
  expiration        = local.scheduler_turso_database_token_expiration
}

resource "turso_database" "subscriptions" {
  organization_name = var.turso_organization
  name              = var.subscriptions_turso_database_name
  group             = local.subscriptions_turso_database_group

  lifecycle {
    prevent_destroy = true
    ignore_changes = [
      group,
      name,
    ]
  }
}

resource "turso_database_configuration" "subscriptions" {
  count = var.subscriptions_turso_database_delete_protection || local.subscriptions_turso_database_size_limit != null ? 1 : 0

  organization_slug = var.turso_organization
  database_name     = turso_database.subscriptions.name
  delete_protection = var.subscriptions_turso_database_delete_protection
  size_limit        = local.subscriptions_turso_database_size_limit
}

resource "turso_database_token" "subscriptions" {
  organization_name = var.turso_organization
  database_name     = turso_database.subscriptions.name
  authorization     = var.subscriptions_turso_database_token_authorization
  expiration        = local.subscriptions_turso_database_token_expiration
}

resource "turso_database" "tips" {
  organization_name = var.turso_organization
  name              = var.tips_turso_database_name
  group             = local.tips_turso_database_group

  lifecycle {
    prevent_destroy = true
    ignore_changes = [
      group,
      name,
    ]
  }
}

resource "turso_database_configuration" "tips" {
  count = var.tips_turso_database_delete_protection || local.tips_turso_database_size_limit != null ? 1 : 0

  organization_slug = var.turso_organization
  database_name     = turso_database.tips.name
  delete_protection = var.tips_turso_database_delete_protection
  size_limit        = local.tips_turso_database_size_limit
}

resource "turso_database_token" "tips" {
  organization_name = var.turso_organization
  database_name     = turso_database.tips.name
  authorization     = var.tips_turso_database_token_authorization
  expiration        = local.tips_turso_database_token_expiration
}

resource "cloudflare_turnstile_widget" "story_tips" {
  account_id = var.cloudflare_account_id
  name       = "Freedom Times story tips (production)"
  # Provider v5 requires a list (not set), alphabetical order to avoid drift.
  domains    = ["freedomtimes.news", "www.freedomtimes.news"]
  mode       = "managed"
  region     = "world"
}

module "cloudflare_holding_page" {
  source = "../../modules/cloudflare_holding_page"

  account_id = var.cloudflare_account_id
  zone_id    = var.cloudflare_zone_id

  worker_name   = var.worker_name
  route_pattern = var.route_pattern

  manage_apex_dns_record = var.manage_apex_dns_record
  apex_dns_record_content = var.apex_dns_record_content

  holding_title   = var.holding_title
  holding_heading = var.holding_heading
  holding_message = var.holding_message
  build_revision  = var.build_revision
  contact_email   = var.contact_email

  # EmDash Turso credentials are wrangler/deploy-managed - not Terraform.
  # Site analytics: Terraform owns PAGE_VIEWS dataset id (output page_views_dataset).
  # CLOUDFLARE_ACCOUNT_ID + PAGE_VIEWS_DATASET are wrangler env vars (must match TF output for dataset).
  # Worker secrets are secret_text bindings on cloudflare_workers_script (provider v5).
  # EMAIL send_email binding is Terraform-owned (keep wrangler.jsonc in sync).
  page_views_dataset = var.page_views_dataset
  worker_secrets = merge({
    TURNSTILE_SITE_KEY             = cloudflare_turnstile_widget.story_tips.sitekey
    TURNSTILE_SECRET_KEY           = cloudflare_turnstile_widget.story_tips.secret
    CLOUDFLARE_ANALYTICS_API_TOKEN = local.page_views_analytics_api_token
    # AUTH0_MGMT_* while deletion is on, nothing otherwise (#373).
  }, module.auth0_refused_sign_in_cleanup[*].worker_secrets...)
}

module "auth0_refused_sign_in_cleanup" {
  source = "../../modules/auth0_refused_sign_in_cleanup"
  count  = var.enable_refused_sign_in_deletion ? 1 : 0

  app_name     = "freedomtimes-refused-sign-in-cleanup-production"
  auth0_domain = var.auth0_domain
}

module "auth0_app" {
  source = "../../modules/auth0_app"

  # This module creates the login application for the web app. Its client ID is output as auth0_app_client_id.
  app_name              = "freedomtimes-admin"
  api_identifier        = var.auth0_api_identifier
  api_name              = "freedomtimes-api"
  workspace_url         = var.workspace_url
  extra_workspace_urls  = var.extra_workspace_urls
  extra_callback_urls   = var.auth0_extra_callback_urls
  roles_claim_namespace = trimsuffix(replace(var.editorial_roles_claim, "/roles", ""), "/")
  auth0_domain          = var.auth0_domain
  create_shared_resources = false
  create_api_resource_server = true
  enable_machine_to_machine_grant = true
}

/*
module "azure_editorial_api" {
  source = "../../modules/azure_editorial_api"

  project_name = "freedomtimes"
  environment  = "production"
  location     = var.azure_location

  auth0_domain              = module.auth0_app.domain
  auth0_api_audience        = module.auth0_app.api_identifier
  apim_function_key         = var.apim_function_key
  roles_claim               = var.editorial_roles_claim
  allowed_roles             = var.editorial_allowed_roles

  enable_api_gateway_policy = var.enable_editorial_gateway_policy
  api_management_publisher_name  = var.api_management_publisher_name
  api_management_publisher_email = var.api_management_publisher_email
  api_management_sku_name        = var.api_management_sku_name
  api_management_api_path        = var.api_management_api_path
  api_management_gateway_custom_domain         = var.api_custom_hostname
  api_management_gateway_certificate_base64    = var.api_custom_hostname_certificate_base64
  api_management_gateway_certificate_password  = var.api_custom_hostname_certificate_password
  manage_api_management_gateway_custom_domain  = false
  api_management_allowed_origins               = var.api_management_allowed_origins

  tags = {
    project     = "freedomtimes"
    environment = "production"
    managed_by  = "terraform"
  }
}

resource "cloudflare_dns_record" "api_custom_hostname" {
  count = length(trimspace(var.api_custom_hostname)) > 0 && length(trimspace(var.api_custom_hostname_certificate_base64)) > 0 && length(trimspace(var.api_custom_hostname_certificate_password)) > 0 && module.azure_editorial_api.api_gateway_hostname != null ? 1 : 0

  zone_id = var.cloudflare_zone_id
  name    = var.api_custom_hostname
  type    = "CNAME"
  content = module.azure_editorial_api.api_gateway_hostname
  proxied = var.api_custom_hostname_proxied
  ttl     = 1
}

resource "time_sleep" "wait_for_api_custom_hostname_dns" {
  count = length(trimspace(var.api_custom_hostname)) > 0 && length(trimspace(var.api_custom_hostname_certificate_base64)) > 0 && length(trimspace(var.api_custom_hostname_certificate_password)) > 0 && module.azure_editorial_api.api_gateway_hostname != null ? 1 : 0

  create_duration = "90s"

  depends_on = [cloudflare_dns_record.api_custom_hostname]
}

resource "azurerm_api_management_custom_domain" "editorial" {
  count = length(trimspace(var.api_custom_hostname)) > 0 && length(trimspace(var.api_custom_hostname_certificate_base64)) > 0 && length(trimspace(var.api_custom_hostname_certificate_password)) > 0 && module.azure_editorial_api.api_gateway_hostname != null ? 1 : 0

  api_management_id = module.azure_editorial_api.api_management_id

  gateway {
    host_name            = trimspace(var.api_custom_hostname)
    certificate          = trimspace(var.api_custom_hostname_certificate_base64)
    certificate_password = trimspace(var.api_custom_hostname_certificate_password)
  }

  depends_on = [time_sleep.wait_for_api_custom_hostname_dns]
}
*/

