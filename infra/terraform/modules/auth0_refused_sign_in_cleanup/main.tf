# Auth0 machine-to-machine application the web Worker uses to delete the account record of a refused
# sign-in (#373, web/docs/AUTH.md). It may read users and their roles, and delete users: nothing else.
# One per environment, so each Worker has its own credential.

resource "auth0_client" "cleanup" {
  name            = var.app_name
  app_type        = "non_interactive"
  grant_types     = ["client_credentials"]
  is_first_party  = true
  oidc_conformant = true
}

resource "auth0_client_credentials" "cleanup" {
  client_id             = auth0_client.cleanup.id
  authentication_method = "client_secret_post"
}

resource "auth0_client_grant" "management_api" {
  client_id = auth0_client.cleanup.id
  audience  = "https://${var.auth0_domain}/api/v2/"
  scopes    = ["read:users", "read:roles", "delete:users"]
}

# The secret, for the Worker binding. Needs read:client_keys on the Terraform management app.
data "auth0_client" "cleanup" {
  client_id = auth0_client.cleanup.client_id

  depends_on = [auth0_client_credentials.cleanup]

  lifecycle {
    # Without read:client_keys the provider returns an empty secret rather than an error.
    postcondition {
      condition     = try(length(self.client_secret) > 0, false)
      error_message = "The Auth0 client secret came back empty. Give the Terraform management application read:client_keys and apply again."
    }
  }
}
