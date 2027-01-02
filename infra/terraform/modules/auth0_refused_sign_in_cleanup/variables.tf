variable "app_name" {
  description = "Auth0 application name"
  type        = string
}

variable "auth0_domain" {
  description = "Auth0 tenant domain (*.auth0.com), which is also the Management API's"
  type        = string
  sensitive   = true
}
