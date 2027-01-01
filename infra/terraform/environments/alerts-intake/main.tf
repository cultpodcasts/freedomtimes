# Google Alerts intake (#235): the D1 database and the alerts@ Email Routing rule. Applied by hand: see
# README.md in this directory. The Worker, its tables and its secrets stay with wrangler. The manual
# steps in docs/GOOGLE_ALERTS_INTAKE.md do the same job without Terraform.

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

resource "cloudflare_d1_database" "alerts" {
  account_id            = var.cloudflare_account_id
  name                  = "freedomtimes-alerts-intake" # database_name in alerts-worker/wrangler.jsonc
  primary_location_hint = "weur"

  lifecycle {
    prevent_destroy = true
    # Location and replication are fixed at creation or managed in the dashboard; never replace.
    ignore_changes = [primary_location_hint, read_replication, jurisdiction]
  }
}

# Only this one rule. The zone's other routing rules, the catch-all and the Email Routing settings are
# not declared here, so Terraform leaves them alone.
resource "cloudflare_email_routing_rule" "alerts" {
  zone_id = var.cloudflare_zone_id
  name    = "Google Alerts intake"
  enabled = true

  matchers = [{
    type  = "literal"
    field = "to"
    value = "alerts@freedomtimes.news"
  }]

  # Where the rule starts: forwarding, so Google's verification code reaches a person.
  actions = [{
    type  = "forward"
    value = [var.forward_to]
  }]

  lifecycle {
    # The owner later switches the action to the Worker by hand (runbook step 5). Without this, the next
    # apply would switch it back.
    ignore_changes = [actions]
  }
}
