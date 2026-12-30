# Google Alerts intake: database and mail rule

The D1 database `freedomtimes-alerts-intake` and the `alerts@freedomtimes.news` Email Routing rule for [Google Alerts intake](../../../../docs/GOOGLE_ALERTS_INTAKE.md) ([#235](https://github.com/cultpodcasts/freedomtimes/issues/235)). This directory is its own Terraform root with its own Terraform Cloud workspace, `freedomtimes-alerts-intake`. No workflow plans or applies it.

Terraform is optional: the runbook's manual steps make the same two things. Use one or the other.

The Worker, its tables (the migration) and its two secrets are not here: they stay with wrangler. The other routing rules are not declared here and are not touched.

## Before you start

1. The Cloudflare API token in `TF_VAR_CLOUDFLARE_API_TOKEN` needs **Account > D1 > Edit** and **Zone > Email Routing Rules > Edit** (the owner adds them).
2. `.env.dev` in the root of your main checkout needs `TF_VAR_CLOUDFLARE_API_TOKEN`, `TF_VAR_CLOUDFLARE_ACCOUNT_ID` and `TF_VAR_CLOUDFLARE_ZONE_ID`. For Terraform Cloud it uses `TF_TOKEN_APP_TERRAFORM_IO` from that file, or your `terraform login`.
3. In this directory, copy `terraform.tfvars.example` to `terraform.tfvars` and set `forward_to` to the verified destination `newsroom@` forwards to. This repository is public: the address goes only in that git-ignored file. Terraform state holds it too.
4. Check that neither the database nor an `alerts` rule exists yet. If one was made by hand, import it (below) before planning.

## Apply

From this directory:

```powershell
./run.ps1 init
```

`init` creates the workspace. In Terraform Cloud set `freedomtimes-alerts-intake` > **Settings > General > Execution Mode** to **Local**, otherwise the run cannot see your values.

```powershell
./run.ps1 plan -out=tfplan
./run.ps1 apply tfplan
```

The first plan is two additions, nothing changed or destroyed. Then delete `tfplan`: it holds the Cloudflare token and the address in plain text.

`./run.ps1 output -raw database_id` prints the id for `alerts-worker/wrangler.jsonc`. Carry on with the [runbook](../../../../docs/GOOGLE_ALERTS_INTAKE.md) from the Google account.

## The rule's action

Terraform sets the action only when it creates the rule, and ignores it afterwards. So switching `alerts@` to the Worker (or to **Drop**) in the dashboard stays in place on later applies. It also means that changing `forward_to` later does nothing: edit the rule in the dashboard.

## Importing what was made by hand

The ids are in the dashboard or the API (`wrangler d1 list` prints the database's). The list of routing rules includes `newsroom@` and the others: take the id of the rule whose address is `alerts@freedomtimes.news`, and check it before importing. Importing another rule and applying would repoint it, so its own address would stop being matched.

```powershell
./run.ps1 import cloudflare_d1_database.alerts <account_id>/<database_id>
./run.ps1 import cloudflare_email_routing_rule.alerts <zone_id>/<rule_id>
```

Then plan. It should show no replacement, and for the rule the only change allowed is `name`. If `matchers` or anything else on the rule would change, do not apply. Remove it from state, then import the right id:

```powershell
./run.ps1 state rm cloudflare_email_routing_rule.alerts
```

## Removing it

The database has `prevent_destroy`, so `./run.ps1 destroy` is refused. To stop mail, set the `alerts` rule to **Drop**.
