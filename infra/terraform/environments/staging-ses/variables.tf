variable "aws_region" {
  description = "SES region. Identities and the sandbox are per region."
  type        = string
  default     = "eu-west-1"
}

variable "sending_domain" {
  description = "Preview sending domain. Never the live domain, so testing cannot touch its reputation."
  type        = string
  default     = "preview.freedomtimes.news"

  validation {
    condition     = endswith(var.sending_domain, ".freedomtimes.news")
    error_message = "Use a subdomain of freedomtimes.news, not the live domain itself."
  }
}

variable "from_address" {
  description = "The only From address the IAM user may send as."
  type        = string
  default     = "news@preview.freedomtimes.news"
}

variable "test_recipients" {
  description = "Addresses to verify for sandbox sending. Set in terraform.tfvars (git-ignored); never commit real ones."
  type        = list(string)
  default     = []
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
