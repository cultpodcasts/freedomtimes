# Amazon SES for the newsletter on STAGING only (#266, #256). Applied by hand by the owner: see
# README.md in this directory.

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      project     = "freedomtimes"
      environment = "staging"
    }
  }
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

data "aws_caller_identity" "current" {}

locals {
  mail_from_domain = "${var.mail_from_subdomain}.${var.domain}"
  account_id       = data.aws_caller_identity.current.account_id
  from_address     = "news@${var.domain}"
  dkim_tokens      = aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens

  # Keyed by a hash so that plans do not print addresses as instance keys, and removing one address
  # leaves the others alone.
  test_recipients = { for address in nonsensitive(var.test_recipients) : substr(sha256(address), 0, 12) => address }
}

resource "aws_sesv2_configuration_set" "main" {
  configuration_set_name = "default"

  delivery_options {
    tls_policy = "REQUIRE"
  }

  reputation_options {
    reputation_metrics_enabled = true
  }

  sending_options {
    sending_enabled = true
  }

  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }
}

resource "aws_sesv2_email_identity" "domain" {
  email_identity         = var.domain
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_sesv2_email_identity_mail_from_attributes" "domain" {
  email_identity         = aws_sesv2_email_identity.domain.email_identity
  mail_from_domain       = local.mail_from_domain
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}

# A new SES account is in the sandbox and sends only to verified addresses.
resource "aws_sesv2_email_identity" "test" {
  for_each       = local.test_recipients
  email_identity = sensitive(each.value)
}

# DNS records, all DNS-only, all at names under the domain: the staging site's own record at the domain
# itself (Workers custom domain) is not managed or touched here. Easy DKIM always issues three tokens.
resource "cloudflare_dns_record" "dkim" {
  count = 3

  zone_id = var.cloudflare_zone_id
  name    = "${local.dkim_tokens[count.index]}._domainkey.${var.domain}"
  type    = "CNAME"
  content = "${local.dkim_tokens[count.index]}.dkim.amazonses.com"
  proxied = false
  ttl     = 300
}

resource "cloudflare_dns_record" "mail_from_mx" {
  zone_id  = var.cloudflare_zone_id
  name     = local.mail_from_domain
  type     = "MX"
  content  = "feedback-smtp.${var.aws_region}.amazonses.com"
  priority = 10
  proxied  = false
  ttl      = 300
}

resource "cloudflare_dns_record" "mail_from_spf" {
  zone_id = var.cloudflare_zone_id
  name    = local.mail_from_domain
  type    = "TXT"
  content = "\"v=spf1 include:amazonses.com ~all\""
  proxied = false
  ttl     = 300
}

# p=reject, matching the policy the subdomain already inherits from the apex. A p=none record here
# would loosen it.
resource "cloudflare_dns_record" "dmarc" {
  zone_id = var.cloudflare_zone_id
  name    = "_dmarc.${var.domain}"
  type    = "TXT"
  content = var.dmarc_rua == "" ? "\"v=DMARC1; p=reject;\"" : "\"v=DMARC1; p=reject; rua=mailto:${var.dmarc_rua}\""
  proxied = false
  ttl     = 300
}

# Bounce and complaint notifications. Do not encrypt the topic with alias/aws/sns: SES cannot publish
# to it then.
resource "aws_sns_topic" "ses_events" {
  name = "ses-events"

  # Sign messages with SHA-256. The default, 1, is SHA-1.
  signature_version = 2
}

data "aws_iam_policy_document" "ses_events_topic" {
  statement {
    sid       = "AllowSESPublish"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.ses_events.arn]

    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceAccount"
      values   = [local.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "AWS:SourceArn"
      values   = [aws_sesv2_configuration_set.main.arn]
    }
  }
}

resource "aws_sns_topic_policy" "ses_events" {
  arn    = aws_sns_topic.ses_events.arn
  policy = data.aws_iam_policy_document.ses_events_topic.json
}

resource "aws_sns_topic_subscription" "email" {
  count = nonsensitive(var.notification_email == "") ? 0 : 1

  topic_arn = aws_sns_topic.ses_events.arn
  protocol  = "email"
  endpoint  = var.notification_email
}

# Bounce and complaint reports to the site (#292). Separate switch: the site refuses every message,
# the confirmation request included, until the topic ARN is in the newsletter's settings. See README.md.
resource "aws_sns_topic_subscription" "site" {
  count = var.subscribe_site ? 1 : 0

  topic_arn = aws_sns_topic.ses_events.arn
  protocol  = "https"
  endpoint  = "https://${var.domain}/_emdash/api/plugins/emdash-newsletter/email-events?transport=ses"

  # Raw delivery would strip the signature the site checks.
  raw_message_delivery = false

  # The site confirms the subscription itself. Terraform waits for that, so an apply that the site
  # did not answer fails instead of leaving it pending.
  endpoint_auto_confirms          = true
  confirmation_timeout_in_minutes = 5

  # The default is 3 retries 20 seconds apart, after which the report is discarded. These 8 take about
  # 40 minutes (SNS allows up to an hour), to ride out a deploy or a short outage. SNS does not retry a
  # 4xx answer other than 429.
  delivery_policy = jsonencode({
    healthyRetryPolicy = {
      numRetries         = 8
      numNoDelayRetries  = 0
      numMinDelayRetries = 3
      numMaxDelayRetries = 3
      minDelayTarget     = 20
      maxDelayTarget     = 600
      backoffFunction    = "exponential"
    }
  })
}

# SES's own suppression list, so an address stays protected if a report is lost. This is a setting of
# the whole AWS account in this region, not of the staging identity alone: production would share it if
# it used the same account and region. Destroy leaves it on. See README.md.
resource "aws_sesv2_account_suppression_attributes" "main" {
  suppressed_reasons = ["BOUNCE", "COMPLAINT"]
}

resource "aws_sesv2_configuration_set_event_destination" "sns" {
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name
  event_destination_name = "bounces-complaints"

  event_destination {
    enabled              = true
    matching_event_types = ["BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE"]

    sns_destination {
      topic_arn = aws_sns_topic.ses_events.arn
    }
  }

  depends_on = [aws_sns_topic_policy.ses_events]
}

# Send policy. The recipients are listed because the sandbox can check the permission against their
# identities too. The From address condition limits the sender either way.
data "aws_iam_policy_document" "send" {
  statement {
    actions = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = concat(
      [aws_sesv2_email_identity.domain.arn, aws_sesv2_configuration_set.main.arn],
      # sensitive(): a recipient ARN contains the address.
      [for identity in aws_sesv2_email_identity.test : sensitive(identity.arn)],
    )

    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [local.from_address]
    }
  }

  # The newsletter turns click and open tracking off on every send (a rewritten confirmation link would
  # pass its token through a tracking server). SES requires this permission for that, and it takes no
  # resource.
  statement {
    actions   = ["ses:ApplyTrackingConfigurationOverrides"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "send" {
  name   = "ses-send-${replace(var.domain, ".", "-")}"
  policy = data.aws_iam_policy_document.send.json
}

# The sender is a Cloudflare Worker, which cannot assume an IAM role, so it needs a user. Its access
# key is created by hand, never here, so it is never in Terraform state.
resource "aws_iam_user" "newsletter" {
  name = "freedomtimes-staging-ses-newsletter"
  path = "/freedomtimes/staging/"
}

resource "aws_iam_user_policy_attachment" "send" {
  user       = aws_iam_user.newsletter.name
  policy_arn = aws_iam_policy.send.arn
}
