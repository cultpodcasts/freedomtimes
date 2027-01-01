# Not a secret: it is committed in alerts-worker/wrangler.jsonc.
output "database_id" {
  description = "Paste over the zeros in alerts-worker/wrangler.jsonc (database_id)."
  value       = cloudflare_d1_database.alerts.id
}
