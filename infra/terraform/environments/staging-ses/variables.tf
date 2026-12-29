variable "aws_region" {
  description = "SES region. The AWS project allows Regional resources only in its own Region."
  type        = string
  default     = "eu-west-2"
}

variable "domain" {
  description = "The staging site's own name. Never the live domain, so testing cannot touch its reputation."
  type        = string
  default     = "staging.freedomtimes.news"

  validation {
    condition     = endswith(var.domain, ".freedomtimes.news")
    error_message = "Use a subdomain of freedomtimes.news, not the live domain itself."
  }
}

variable "mail_from_subdomain" {
  description = "Custom MAIL FROM label: <label>.<domain>."
  type        = string
  default     = "mail"
}

variable "notification_email" {
  description = "Optional address subscribed to bounce and complaint notifications. Set in terraform.tfvars."
  type        = string
  default     = ""
  sensitive   = true
}

variable "subscribe_site" {
  description = "Subscribe the staging site to bounce and complaint reports. Turn on only when the site can confirm it: see README.md."
  type        = bool
  default     = false
}

variable "test_recipients" {
  description = "Addresses to verify for sandbox sending. Set in terraform.tfvars (git-ignored); never commit real ones."
  type        = list(string)
  default     = []
  sensitive   = true
}

variable "dmarc_rua" {
  description = "Optional address for DMARC aggregate reports. It is published in DNS, so anyone can read it."
  type        = string
  default     = ""
  sensitive   = true
}

variable "cloudflare_api_token" {
  description = "Cloudflare token with DNS edit on the zone."
  type        = string
  sensitive   = true
}

variable "cloudflare_zone_id" {
  description = "freedomtimes.news zone id."
  type        = string
}
