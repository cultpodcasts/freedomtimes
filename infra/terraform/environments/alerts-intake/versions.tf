terraform {
  required_version = ">= 1.7.0"

  # Its own workspace, like staging-ses. No workflow plans or applies this directory.
  cloud {
    organization = "freedomtimes"

    workspaces {
      name = "freedomtimes-alerts-intake"
    }
  }

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.22"
    }
  }
}
