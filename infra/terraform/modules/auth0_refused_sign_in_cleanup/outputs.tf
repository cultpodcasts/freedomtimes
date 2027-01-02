output "worker_secrets" {
  description = "Worker secrets for web/src/lib/staff-invites-server.ts"
  sensitive   = true
  value = {
    AUTH0_MGMT_CLIENT_ID     = auth0_client.cleanup.client_id
    AUTH0_MGMT_CLIENT_SECRET = data.auth0_client.cleanup.client_secret
    AUTH0_MGMT_DOMAIN        = var.auth0_domain
  }
}
