# Amazon SES for the newsletter on STAGING only (#266, #256). Applied by hand by the owner: see
# README.md in this directory. The sender's secret access key is in this workspace's state.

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

resource "aws_sesv2_email_identity" "preview" {
  email_identity = var.sending_domain

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

# Easy DKIM always issues three tokens. No SPF or DMARC record is added: SES's default MAIL FROM is
# amazonses.com, and aligned DKIM passes the p=reject policy this subdomain inherits from the apex.
resource "cloudflare_dns_record" "dkim" {
  count = 3

  zone_id = var.cloudflare_zone_id
  name    = "${aws_sesv2_email_identity.preview.dkim_signing_attributes[0].tokens[count.index]}._domainkey.${var.sending_domain}"
  type    = "CNAME"
  content = "${aws_sesv2_email_identity.preview.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"
  proxied = false
  ttl     = 300
}

# A new SES account is in the sandbox and sends only to verified addresses.
resource "aws_sesv2_email_identity" "recipient" {
  count = nonsensitive(length(var.test_recipients))

  email_identity = var.test_recipients[count.index]
}

resource "aws_iam_user" "newsletter" {
  name = "freedomtimes-staging-ses-newsletter"
  path = "/freedomtimes/staging/"
}

# The recipients are listed because the sandbox can check the permission against their identities too.
# The From address condition limits the sender either way.
data "aws_iam_policy_document" "send" {
  statement {
    actions = ["ses:SendEmail"]
    resources = concat(
      [aws_sesv2_email_identity.preview.arn],
      # sensitive(): a recipient ARN contains the address.
      [for identity in aws_sesv2_email_identity.recipient : sensitive(identity.arn)],
    )

    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [var.from_address]
    }
  }
}

resource "aws_iam_user_policy" "send" {
  name   = "send-newsletter"
  user   = aws_iam_user.newsletter.name
  policy = data.aws_iam_policy_document.send.json
}

resource "aws_iam_access_key" "newsletter" {
  user = aws_iam_user.newsletter.name
}
