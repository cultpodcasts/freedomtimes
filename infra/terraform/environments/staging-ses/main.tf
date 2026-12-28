# Amazon SES for the newsletter on STAGING only (#266, #256). Applied by hand by the owner:
#
#   1. Credentials in the shell: AWS (for example `aws sso login`, or AWS_PROFILE) and
#      TF_VAR_cloudflare_api_token, TF_VAR_cloudflare_zone_id. `terraform login` for Terraform Cloud.
#   2. Copy terraform.tfvars.example to terraform.tfvars (git-ignored) and list the test recipients.
#   3. terraform init
#      Then set the new freedomtimes-staging-ses workspace to Execution Mode "Local" (Terraform Cloud,
#      Settings > General), so the run can see the credentials above.
#   4. terraform plan, then terraform apply.
#   5. Each recipient opens the verification link AWS emails to them.
#   6. terraform output aws_region; terraform output from_address
#      terraform output -raw ses_access_key_id; terraform output -raw ses_secret_access_key
#      Paste these into https://staging.freedomtimes.news/_emdash/admin/plugins-manager/emdash-newsletter/settings
#      and nowhere else.
#
# The secret access key is also in this workspace's state (Terraform Cloud encrypts it at rest):
# anyone who can read that state can read the key.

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
      aws_sesv2_email_identity.recipient[*].arn,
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
