variable "cloudflare_api_token" {
  description = "Cloudflare token with Account > D1 > Edit and Zone > Email Routing Rules > Edit."
  type        = string
  sensitive   = true
}

variable "cloudflare_account_id" {
  description = "Cloudflare account id."
  type        = string
}

variable "cloudflare_zone_id" {
  description = "freedomtimes.news zone id."
  type        = string
}

variable "forward_to" {
  description = "Where alerts@ forwards at first: the verified destination newsroom@ uses. Set in terraform.tfvars (git-ignored); never commit it."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+$", var.forward_to))
    error_message = "forward_to must be one email address."
  }
}
