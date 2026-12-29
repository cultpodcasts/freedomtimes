# Staging SES for the newsletter

Amazon SES for the newsletter on **staging only** ([#266](https://github.com/cultpodcasts/freedomtimes/issues/266)), in `eu-west-2`. This directory is its own Terraform root with its own Terraform Cloud workspace, `freedomtimes-staging-ses`. No workflow plans or applies it, so routine deploys need no AWS credentials.

It creates:

- the SES domain identity `staging.freedomtimes.news` with Easy DKIM and a custom MAIL FROM (`mail.staging.freedomtimes.news`)
- the DNS records in Cloudflare, at names under `staging.` only (the site's own record is not touched): DKIM, MAIL FROM MX and SPF, and DMARC (`p=reject`)
- a configuration set (TLS required, bounce and complaint suppression) and an SNS topic for bounces and complaints, signed with SHA-256
- SES's account-level suppression list for bounces and complaints. This one applies to the whole AWS account in the region. If production's SES uses the same account and `eu-west-2`, it shares the list, so an address that bounces or complains in a staging test is not sent to by production either. This directory owns the setting: a production root should not also declare `aws_sesv2_account_suppression_attributes`, or the last apply wins
- once `subscribe_site` is on, an HTTPS subscription that sends those reports to the staging site
- an SES identity for each test recipient
- an IAM user for the Worker, with a policy that only sends as `news@staging.freedomtimes.news`. **No access key**: you create that by hand, so it is never in Terraform state.

This repository is public. Keys and addresses go only in git-ignored files.

## Before you start

1. Sign in to AWS: `aws login --profile freedomtimes` (lasts 12 hours).
2. `.env.dev` in the root of your main checkout needs `TF_VAR_CLOUDFLARE_API_TOKEN` and `TF_VAR_CLOUDFLARE_ZONE_ID`. The token needs **Zone > DNS > Edit** on `freedomtimes.news`. For Terraform Cloud it uses `TF_TOKEN_APP_TERRAFORM_IO` from that file, or your `terraform login`.
3. In this directory, copy `terraform.tfvars.example` to `terraform.tfvars` and list your test addresses.

## Apply

From this directory:

```powershell
./run.ps1 init
```

`init` creates the workspace. In Terraform Cloud set `freedomtimes-staging-ses` > **Settings > General > Execution Mode** to **Local**, otherwise the run cannot see your credentials.

```powershell
./run.ps1 plan -out=tfplan
```

The first plan has only additions.

```powershell
./run.ps1 apply tfplan
```

Then delete `tfplan`: it holds the Cloudflare token and the addresses in plain text. Plan and apply output can print recipient addresses as resource ids, so do not paste it anywhere public.

## Check

Verification can take minutes to a few hours.

```powershell
aws sesv2 get-email-identity --email-identity staging.freedomtimes.news --region eu-west-2 --profile freedomtimes
```

Expect `VerifiedForSendingStatus` true, `DkimAttributes.Status` `SUCCESS` and `MailFromAttributes.MailFromDomainStatus` `SUCCESS`.

Each test address gets a verification email from AWS: open its link. If you set `notification_email`, confirm the SNS subscription email too.

## Connect staging

1. In the AWS console, **IAM > Users > freedomtimes-staging-ses-newsletter > Security credentials > Create access key**.
2. With the newsletter wiring ([PR 263](https://github.com/cultpodcasts/freedomtimes/pull/263)) deployed on staging, open <https://staging.freedomtimes.news/_emdash/admin/plugins-manager/emdash-newsletter/settings> and enter region `eu-west-2`, From address `news@staging.freedomtimes.news`, the access key id and the secret. Enter them nowhere else.

The SES account starts in the sandbox: it sends only to verified addresses, 200 a day. That is enough for the test. Production access is requested in the SES console, not with Terraform.

## Bounce and complaint reports

The site's side is [cultpodcasts/emdash-newsletter PR 14](https://github.com/cultpodcasts/emdash-newsletter/pull/14); its [SES README](https://github.com/cultpodcasts/emdash-newsletter/blob/main/packages/ses/README.md#bounces-and-complaints) has the plugin's settings. The topic and the SES event destination are applied above. The subscription waits for `subscribe_site`, because it can only be confirmed when:

1. Staging runs a newsletter build that includes PR 14.
2. SNS can reach the route. It posts without signing in, and locked staging refuses anonymous plugin requests with 401 (the guard in [PR 263](https://github.com/cultpodcasts/freedomtimes/pull/263), [STAGING_ACCESS.md](../../../../web/docs/STAGING_ACCESS.md)). Until the owner decides how to let it through, leave `subscribe_site` off.
3. The output of `./run.ps1 output -raw events_topic_arn` is in the newsletter's **Amazon SES: SNS topic ARN** setting.

Then set `subscribe_site = true` in `terraform.tfvars`, plan and apply. Apply fails if the site does not confirm within 5 minutes; fix the cause and apply again. To try it, send to `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` and look for `newsletter address suppressed` in the site's log.

## Removing it

Delete the access key you created, then `./run.ps1 destroy`. Destroy leaves the account-level suppression list on, with its addresses: the AWS provider does nothing when that resource is deleted.
