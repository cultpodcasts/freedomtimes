# Staging SES for the newsletter

Amazon SES for the newsletter on **staging only** ([#266](https://github.com/cultpodcasts/freedomtimes/issues/266)). This directory is its own Terraform root with its own Terraform Cloud workspace, `freedomtimes-staging-ses`. No workflow plans or applies it, so routine deploys need no AWS credentials.

It creates an SES identity for `preview.freedomtimes.news` with its three DKIM records in Cloudflare, an identity for each test recipient, and an IAM user that may only send as `news@preview.freedomtimes.news`, with an access key.

This repository is public. Keys and addresses go only in the two git-ignored files named below.

## 1. AWS account (once)

1. Sign up at <https://aws.amazon.com>: paid plan, Basic support.
2. Turn on MFA for the root user. Create **no** access key for root.

## 2. IAM user for Terraform (once)

In the console: **IAM > Users > Create user**, name `freedomtimes-terraform-ses`, no console access. Give it this inline policy (**Add permissions > Create inline policy > JSON**):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SesIdentities",
      "Effect": "Allow",
      "Action": [
        "ses:CreateEmailIdentity",
        "ses:GetEmailIdentity",
        "ses:DeleteEmailIdentity",
        "ses:PutEmailIdentityDkimAttributes",
        "ses:PutEmailIdentityDkimSigningAttributes",
        "ses:ListTagsForResource",
        "ses:TagResource",
        "ses:UntagResource"
      ],
      "Resource": "arn:aws:ses:eu-west-1:*:identity/*"
    },
    {
      "Sid": "NewsletterSenderUser",
      "Effect": "Allow",
      "Action": [
        "iam:CreateUser",
        "iam:GetUser",
        "iam:UpdateUser",
        "iam:DeleteUser",
        "iam:TagUser",
        "iam:UntagUser",
        "iam:ListUserTags",
        "iam:ListGroupsForUser",
        "iam:PutUserPolicy",
        "iam:GetUserPolicy",
        "iam:DeleteUserPolicy",
        "iam:ListUserPolicies",
        "iam:CreateAccessKey",
        "iam:ListAccessKeys",
        "iam:UpdateAccessKey",
        "iam:DeleteAccessKey"
      ],
      "Resource": "arn:aws:iam::*:user/freedomtimes/staging/*"
    }
  ]
}
```

Then **Security credentials > Create access key** (use case: command line interface).

This key is more powerful than it looks: whoever holds it can give the users under `freedomtimes/staging/` any permission. Keep it on your machine, and deactivate it when the test is over.

## 3. Credentials

Add the access key to `.env.dev` in the root of your main checkout:

```ini
NEWSLETTER_TF_AWS_ACCESS_KEY_ID=
NEWSLETTER_TF_AWS_SECRET_ACCESS_KEY=
```

`run.ps1` also reads `TF_VAR_CLOUDFLARE_API_TOKEN` and `TF_VAR_CLOUDFLARE_ZONE_ID` from that file. The token needs **Zone > DNS > Edit** on `freedomtimes.news`; this has not been checked. For Terraform Cloud it uses `TF_TOKEN_APP_TERRAFORM_IO` from the file, or your `terraform login`.

In this directory, copy `terraform.tfvars.example` to `terraform.tfvars` and list your test addresses.

## 4. Apply

From this directory:

```powershell
./run.ps1 init
```

`init` creates the workspace. In Terraform Cloud set `freedomtimes-staging-ses` > **Settings > General > Execution Mode** to **Local**, otherwise the run cannot see your credentials.

```powershell
./run.ps1 plan -out=tfplan
```

On the first run expect only additions: 3 DNS records, 1 domain identity, 1 identity per recipient, the IAM user, its policy and its access key.

```powershell
./run.ps1 apply tfplan
```

## 5. After applying

1. Each test address gets a verification email from AWS: open its link.
2. In the SES console (region Ireland, `eu-west-1`), wait for `preview.freedomtimes.news` to show **Verified**.
3. Read the values:

```powershell
./run.ps1 output -raw aws_region
```

```powershell
./run.ps1 output -raw from_address
```

```powershell
./run.ps1 output -raw ses_access_key_id
```

```powershell
./run.ps1 output -raw ses_secret_access_key
```

4. Enter them at <https://staging.freedomtimes.news/_emdash/admin/plugins-manager/emdash-newsletter/settings> and nowhere else.

The SES account starts in the sandbox: it sends only to verified addresses, 200 a day. That is enough for the test.

## Removing it

`./run.ps1 destroy` removes everything this directory created.
