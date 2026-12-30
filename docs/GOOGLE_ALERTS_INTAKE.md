# Google Alerts intake

A second discovery source for the weekly pipeline ([#235](https://github.com/cultpodcasts/freedomtimes/issues/235)). Google Alerts emails `alerts@freedomtimes.news`; the Worker in [`alerts-worker/`](../alerts-worker/) stores the links in D1 and serves them through a read API. Discovery in `freedomtimes-agents` will read that API (a later slice).

No workflow deploys this Worker or applies its migration. Every step below is run by hand, and needs no Terraform.

## What the Worker does

| Mail | Result |
|------|--------|
| Over 1 MiB, not DMARC-authenticated Google mail, or `To` is not the address it was delivered to | Rejected at SMTP time; nothing stored |
| `googlealerts-noreply@google.com`, subject `Google Alert - <query>` | Links parsed, de-duplicated and stored |
| Any other authenticated `google.com` / `accounts.google.com` mail | Forwarded to `ALERTS_FORWARD_TO` (codes, confirmations, security notices). If that secret is missing, delivery fails temporarily and the sender retries |

- Only the first `Authentication-Results` header is trusted, and only from `mx.cloudflare.net` ([Cloudflare's guidance](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/)).
- The `To` check stops a genuine Google email being re-sent here by someone else: exactly one `To`, equal to `alerts@`.
- Only `http`/`https` links inside a `google.com/url` wrapper are kept, and obvious non-public targets are refused. The Worker fetches nothing. A public-looking name can still resolve to a private address, so whatever fetches these links must check the resolved address and every redirect.
- Titles and snippets are text from outside. Whatever reads the API must treat them as data.
- Raw mail is cleared after 7 days and links 120 days after they were last seen. The cron runs daily, so raw mail lives up to about 8 days. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) can still restore cleared or deleted rows for a further period (30 days on Workers Paid, 7 on Free).
- **The parser has not seen a real alert email yet.** Step 7 checks it.

## Before you start

- `wrangler login` for the Freedom Times Cloudflare account.
- A verified Email Routing destination address that you can read (the one `newsroom@` already forwards to will do). Do not commit it: this repo is public.

## Terraform instead (optional)

Freedom Times makes the database and the `alerts` routing rule with its own Terraform root, [`infra/terraform/environments/alerts-intake/`](../infra/terraform/environments/alerts-intake/README.md). Its README has the token permissions and commands. If you use it, apply it first, then:

- skip step 1.1 and do the rest of step 1;
- in step 2, do not run `d1 create`: run `npm ci`, then paste the `database_id` that Terraform outputs and commit it;
- carry on from step 3. Step 5 stays a dashboard step; later applies leave the rule's action alone.

Use Terraform or the steps below to make these two things, not both.

## Steps (owner)

### 1. Google account on alerts@

Google's verification code has to reach you before the account exists.

1. Cloudflare dashboard > **Compute** > **Email Service** > **Email Routing** > `freedomtimes.news` > **Routing rules**: create the address `alerts` with the action **Send to an email**, to your verified destination. Leave the four existing rules alone.
2. Create a dedicated Google account using `alerts@freedomtimes.news` as its address (not your personal account). Whether Google accepts the address at signup has not been tested.
3. Set the account language to **English**. The Worker recognises alerts by the subject `Google Alert - `.

### 2. Create the database

```powershell
cd alerts-worker
npm ci
npx wrangler d1 create freedomtimes-alerts-intake
```

Paste the printed id over the `database_id` in `alerts-worker/wrangler.jsonc` (the committed one is Freedom Times') and commit that. For your own account, change `account_id` there too. If wrangler offers to add the binding for you, decline.

### 3. Apply the migration

```powershell
npx wrangler d1 migrations apply freedomtimes-alerts-intake --remote
```

This first run is on an empty database. Before any later migration, export first, to a folder outside the repo: `npx wrangler d1 export freedomtimes-alerts-intake --remote --output <path>.sql`.

### 4. Deploy and set the two secrets

```powershell
npx wrangler deploy
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))   # the read token
npx wrangler secret put ALERTS_READ_TOKEN      # paste the token
npx wrangler secret put ALERTS_FORWARD_TO      # your verified destination address
```

Keep the token in your password manager. The API answers 401 until a token of at least 32 characters is set. Note the `workers.dev` URL that deploy prints.

### 5. Point alerts@ at the Worker

In **Routing rules**, edit `alerts`: action **Send to a Worker**, Worker `freedomtimes-alerts-intake`. Google's later account mail is forwarded to you by the Worker.

### 6. Create the three pilot alerts

At <https://www.google.com/alerts>, signed in as the new account. For all three: **Sources** Automatic, **How many** All results, **Deliver to** alerts@freedomtimes.news. **Do not turn on digest delivery**: a digest has a different subject and would be forwarded, not parsed.

| # | Query (one line) | Language / region | How often |
|---|------------------|-------------------|-----------|
| 1 | `secte OR sectes OR "dérive sectaire" OR "dérives sectaires" OR "emprise sectaire" OR gourou` | French / France | At most once a day |
| 2 | `Sekte OR Sekten OR Sektenführer OR Psychosekte OR Endzeitsekte` | German / Germany | At most once a day |
| 3 | `"Jesus Fellowship" OR "Jesus Army" OR "Jesus Fellowship Community Trust"` | Any / Any | As-it-happens |

The full list comes after the pilot.

### 7. Check it, with the first real emails

```powershell
npx wrangler d1 execute freedomtimes-alerts-intake --remote --command "SELECT received_at, status, query FROM alert_messages ORDER BY received_at DESC LIMIT 10"

$token = Read-Host -MaskInput 'Read token'
Invoke-RestMethod "<workers.dev URL>/v1/candidates" -Headers @{ Authorization = "Bearer $token" } | ConvertTo-Json -Depth 5
```

- Nothing in `alert_messages` after an alert was sent: check the Worker's logs for a `rejected`, `forwarded` or `deferred` event.
- A `rejected` event with `not_authenticated_google` has a `failed` field naming the test: `from_count`, `from_domain`, `recipient` (`To` is not `alerts@`), `no_auth_results`, `authserv_id`, `dmarc` or `header_from`. The checks have not met real Cloudflare and Google headers, so a failure on every alert means the check is wrong. Rejected mail is not kept.
- `deferred` with `no_forward_address`: set `ALERTS_FORWARD_TO` (step 4).
- `status` = `unparsed`, or missing titles, sources or snippets: the parser needs fixing against real HTML. Within 7 days, save one raw message **outside the repo** and hand it to the session fixing it. This takes the newest unparsed one:

```powershell
npx wrangler d1 execute freedomtimes-alerts-intake --remote --json --command "SELECT raw FROM alert_messages WHERE status = 'unparsed' ORDER BY received_at DESC LIMIT 1" > $env:TEMP\alert-sample.json
```

For missing titles, sources or snippets the row is `parsed`: replace the `WHERE` clause with `WHERE received_at = '<value from the first query>'`.

A raw alert contains the account address and unsubscribe links. Strip both before any of it becomes a test fixture.

## Read API

`GET /v1/candidates` with `Authorization: Bearer <ALERTS_READ_TOKEN>`. No other routes.

| Parameter | Meaning |
|-----------|---------|
| `since`, `until` | ISO 8601; candidates **first seen** in `[since, until)` |
| `limit` | 1 to 1000, default 500 |
| `cursor` | `next_cursor` from the previous page |

Response: `candidates` (`url`, `url_key`, `title`, `snippet`, `source_name`, `queries`, `message_ids`, `first_seen_at`, `last_seen_at`), `next_cursor`, and `unparsed_messages` (emails in the window that gave no links).

## Turning it off

Set the `alerts` routing rule to **Drop**. Stored data is unaffected.

## Developing

```powershell
cd alerts-worker
npm ci
npm run typecheck
npm test
```

To run it locally: `npx wrangler d1 migrations apply freedomtimes-alerts-intake --local`, `npx wrangler dev`, then POST a raw message to `/cdn-cgi/local/email?from=…&to=…`. Locally there is no Cloudflare in front, so the message must carry its own `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=google.com` header, and its `To` header must match the `to=` parameter.
