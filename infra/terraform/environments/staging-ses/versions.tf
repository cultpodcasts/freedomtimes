terraform {
  required_version = ">= 1.7.0"

  # Its own workspace, so staging's and production's state never hold SES, and their CI plans never
  # need AWS credentials. No workflow runs this directory.
  cloud {
    organization = "freedomtimes"

    workspaces {
      name = "freedomtimes-staging-ses"
    }
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.22"
    }
  }
}
