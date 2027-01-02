# Authentication

Editorial authentication is **same-origin** on the Cloudflare Worker: Auth0 session cookies on the site domain, with EmDash admin and MCP on the same deployment. For the architectural overview, see [ARCHITECTURE.md](../../ARCHITECTURE.md) section 4.11.

## Routes

| Route | Purpose |
|---|---|
| `/` | Public holding page |
| `/homepage` | Protected broadsheet homepage (`admin` or `editor` role) |
| `/admin` | Protected staff hub (`admin` role only) — public site traffic / page views (Cloudflare aggregates), tips desk, push diagnostics, EmDash CMS link |
| `/admin/tips` | Protected story tips desk (`admin` role only) — see [STORY_TIPS_OPERATOR.md](./STORY_TIPS_OPERATOR.md) |
| `/auth/login` | Shows the staff-only warning; with `?staff=1` starts Auth0 Authorization Code flow (`?next=` preserves the original path and query) |
| `/auth/callback` | Exchanges code, enforces roles, sets cookies |
| `/auth/logout` | Clears app session and logs out at Auth0 |
| `/signed-in` | Protected admin page |

Middleware keeps `/_emdash/*` and OAuth discovery paths outside the outer Auth0 gate so EmDash can complete its own OAuth and MCP flows. EmDash serves RFC 8414 metadata at `/.well-known/oauth-authorization-server/_emdash`. The abandoned `/_emdash/.well-known/oauth-authorization-server` URL 302s to that path; the origin-root well-known 404s (no origin-root issuer). See `docs/CURSOR_EMDASH_MCP.md`.

## Refused sign-ins and the staff invite list (#373)

Auth0 creates an account record as soon as a Google sign-in completes, even when the site then refuses it. So:

1. `/auth/login` first shows that sign-in is for site staff only, with a way back. Only its "continue" link (`?staff=1`) goes to Auth0.
2. Invite a new editor or admin at `/admin/staff-invites` (admin role) before their first sign-in, then give them the role in Auth0. The list is in the Worker's KV `SESSION` namespace, one key per address. It is personal data: never copy it into this repository or Terraform.
3. A refused sign-in has its Auth0 record deleted at once when it is a Google account with **no role at all** (read from the Management API, so `staging-reader` is kept) and its verified email is not on the list. Any error keeps the record; it is logged as a warning and not retried until that person signs in again. Logs record the outcome only. `/admin/staff-invites` says whether deletion is on.

Deletion is **off** until Terraform sets the Worker secrets `AUTH0_MGMT_CLIENT_ID`, `AUTH0_MGMT_CLIENT_SECRET` and `AUTH0_MGMT_DOMAIN`. With `enable_refused_sign_in_deletion = true` (off by default, per environment in `infra/terraform/environments/<env>/variables.tf`), an apply creates an Auth0 machine-to-machine application with `read:users`, `read:roles` and `delete:users` only ([module](../../infra/terraform/modules/auth0_refused_sign_in_cleanup/main.tf)) and binds its credential, so later applies keep it. Turn it on only once the privacy text is approved.

To turn it on, change that default to `true` in a pull request, then run the full `scripts/deploy-<env>-local.ps1` from `main` (the CI apply refuses changes to the Worker script). To turn it off, set it back and run the same: the application and the secrets are removed. The same happens on a full local deploy from any branch where the default is still `false`, so once it is on, deploy from an up-to-date `main`. The client secret is also held in the Terraform Cloud state.

Production and staging share the Auth0 tenant but each has its own list. An existing account with no role is not removed until it next signs in.

## Environment variables

Copy `web/.env.example` to `web/.env`. Local development uses pure runtime names (for example `AUTH0_DOMAIN`, not prefixed aliases).

| Variable | Purpose |
|---|---|
| `AUTH0_DOMAIN` | Auth0 tenant |
| `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` | Application credentials |
| `AUTH0_API_AUDIENCE` | Resource-server identifier for access tokens and RBAC |
| `AUTH0_ROLES_CLAIM_NAMESPACE` | Namespace for custom role claims (e.g. `https://freedomtimes.news/roles`) |
| `COOKIE_BASE_DOMAIN` | Parent domain for auth cookies |
| `API_BASE_URL` | Editorial API base URL (when used) |

Role detection checks `${AUTH0_ROLES_CLAIM_NAMESPACE}/roles` when configured, or plain `roles`. Login succeeds when the user has at least one allowed role (case-insensitive):

| Role | Production (`SITE_ACCESS_MODE=public`) | Locked staging |
|------|----------------------------------------|----------------|
| `admin` | EmDash CMS, newsroom, all Freedom Times `/admin/*` tools | Same |
| `editor` | EmDash CMS, newsroom (no Freedom Times `/admin` hub) | Same |
| `staging-reader` | **Denied** at `/auth/callback` (`/?denied=1`) | Newsroom, posts, pages, and production-public reader routes that still require a session. **Not** `/admin/*`, **not** `/signed-in`, **not** `/_emdash/admin` |

The Auth0 `staging-reader` role is created by **staging Terraform** (`create_staging_reader_role`). It has no API scopes. Assign the role to users in the Auth0 tenant, then they sign in on staging only.

After login, `admin`, `editor`, and (on locked staging) `staging-reader` users go to `/homepage`, unless `/auth/login?next=` stored a sanitized same-site path (admin gates pass `pathname + search`, so `/admin/analytics?range=1d` returns there). A later GET `/` while those cookies are still valid (or silently refreshable) 302s to `/homepage` instead of showing the wall.

## Auth0 scope and consent

- Login requests `scope=openid offline_access` — `offline_access` is required for Auth0 to issue a `refresh_token` alongside the ID/access tokens.
- Login also requests the configured API audience so Auth0 issues an API access token stored in an HttpOnly cookie.
- First-party consent is skipped via Terraform (`skip_consent_for_verifiable_first_party_clients = true`); users should not see a consent screen during normal login.
- For the Android Capacitor shell, Auth0 must allow the native callback URL `news.freedomtimes.app://auth/callback`.

## Cookies

| Cookie | Purpose |
|---|---|
| `ft_session` | HttpOnly ID token |
| `ft_access_token` | HttpOnly API access token |
| `ft_refresh` | HttpOnly refresh token — used for silent re-authentication once `ft_session` expires (see [Refresh tokens](#refresh-tokens-app-side) below) |
| `ft_csrf` | JS-readable CSRF token |

All auth cookies share the same `HttpOnly` (except `ft_csrf`), `Secure`, `SameSite=Lax`, `path=/`, and domain policy (`getCookieDomainForHost` — host-only unless `COOKIE_BASE_DOMAIN` matches).

**Names differ per environment (#332).** The parent domain makes production and staging share one browser cookie jar, while each has its own Auth0 client. Production uses `ft_session`, `ft_access_token`, `ft_csrf` and `ft_refresh`; locked sites (staging) add `_staging` to each. Always take the name from `authCookieNames()`. The names elsewhere in this page are the production ones. The APIM cookie policy in `infra/terraform/modules/azure_editorial_api` (module currently commented out) reads the production names only.

**Stale-cookie protections:**

- Callback and logout clear both host-only and domain-scoped auth cookie variants (including `ft_refresh`).
- `tryRefreshAuthCookies()` (`web/src/lib/auth.ts`) is the shared silent-refresh helper. `requireEditorialSession`, `verifyAdminSession` (`/admin/*` pages and `/api/admin/*`), and `/signed-in` call it when `ft_session` is missing or `verifyIdToken()` fails, **or** when `ft_access_token` is missing / its Auth0 API JWT `exp` is within 60s (cookie `maxAge` is 24h; the JWT inside is often shorter). Concurrent requests that present the same rotating `ft_refresh` share one in-isolate Auth0 exchange (`auth-refresh-coalesce.ts`) so a second request does not replay a token Auth0 already rotated. Completed results are **not** reused: the coalescer only remembers, by SHA-256 digest and with a bounded size and 10-minute memory, which tokens this isolate rotated away. Before writing refreshed cookies, `tryRefreshAuthCookies()` skips the write when the refresh token it would issue has itself been rotated again since (so a slow response cannot put an older `ft_refresh` back over a newer one), and returns `null` without writing cookies when the presented or issued token belongs to a session that logged out (`/auth/logout` marks its `ft_refresh`, and tokens linked to it by rotation, as logged out, because logout does not revoke the refresh token at Auth0). Failed silent refresh redirects to `/auth/login?next=` (admin) or `/` (editorial). Cookies are cleared only when the request carried **no** `ft_refresh`; if a refresh cookie was present, cookies stay so a losing concurrent request cannot sign out a winner that already wrote a new session. Trade-off: a genuinely dead session (revoked or expired `ft_refresh`) also keeps its stale cookies, so later requests repeat the failing exchange before redirecting to login, until the 14-day `ft_refresh` cookie expires or the user signs in again. This is deliberate: an `invalid_grant` can also be the loser of a concurrent rotation whose replacement another response already wrote, and clearing on it would sign that winner out. Logout, role denial, duplicate-cookie cleanup, and `/auth/callback` failure still clear cookies.
- `/signed-in` detects duplicate `ft_session` values in the `Cookie` header, clears auth cookies, and forces a clean login.

**Role denial:** If the callback token verifies but the required role claim is missing, auth cookies are cleared and the user is redirected to `/?denied=1`.

## Staging login flow runbook

Use this when validating login on staging at [https://staging.freedomtimes.news](https://staging.freedomtimes.news).

**Expected sequence:**

1. `GET /auth/login`
2. Redirect to Auth0 authorize endpoint (Authorization Code flow, scope `openid offline_access`, API audience requested)
3. `GET /auth/callback?code=...&state=...`
4. Role check passes for `admin` or `editor` (or `staging-reader` on locked staging only)
5. Redirect to `GET /homepage`, or `GET /signed-in` for the admin test page
6. Token verifies and page renders

**Live tail during each test:**

```powershell
cd web
npx wrangler tail freedomtimes-staging --format pretty
```

**Report each attempt with:**

- `auth/login` outcome
- `auth/callback` outcome
- `signed-in` outcome
- final redirect/result
- any token verification or role-check errors

**Example success signals:**

- `[auth.login] starting login redirect`
- `[auth.callback] callback received`
- `[auth.callback] login successful`
- `[signed-in] token verified and page render allowed`

## Session lifetime (Terraform)

There is **no tenant-wide Auth0 SSO session management** in this repo (no `auth0_tenant` resource). The long-session path is **application-level refresh tokens**, not a tenant SSO cookie. The re-sign-in interval a user actually experiences is set by **two layers**, from most to least binding:

| Layer | What it controls | Where |
|---|---|---|
| ID token `exp` (JWT claim) | `verifyIdToken()` runs on **every** protected page/API request (`editorial-session.ts`, `admin-session.ts`, `signed-in.astro`). Once `exp` has passed, the app tries a silent refresh (below) before redirecting to `/auth/login` | Terraform: `auth0_client.admin_ui.jwt_configuration.lifetime_in_seconds` (`infra/terraform/modules/auth0_app/main.tf`, `var.id_token_lifetime_in_seconds`, default 86,400s / 24h) |
| `ft_session` / `ft_csrf` / `ft_access_token` / `ft_refresh` cookie `maxAge` | Browser stops sending each cookie once its own `maxAge` elapses | App code: `web/src/lib/auth.ts` (names from `authCookieNames()`; session, CSRF and access 24h, refresh matches `refresh_token_idle_lifetime_seconds`, default 14d) |

**Before the 8h alignment:** `jwt_configuration.lifetime_in_seconds` was hardcoded to `3600` (1 hour), while the `ft_session` cookie declared an 8-hour `maxAge`. The ID token's own `exp` was the real bottleneck — the cookie's 8-hour window was mostly theoretical because `verifyIdToken()` rejected the token as expired after 1 hour and forced a fresh Auth0 login.

**Current (Terraform + app, this repo):** Per-application settings on the staging/production login apps are always managed: **24-hour ID token** (`id_token_lifetime_in_seconds`, matching the `ft_session` cookie `maxAge`) and a **rotating, expiring refresh token policy** on the Auth0 application (`enable_refresh_token_rotation`, default `true`; 30d absolute / 14d idle lifetimes).

| Setting | Was | Now | Managed by |
|---|---|---|---|
| ID token lifetime (`id_token_lifetime_in_seconds`) | 28,800s (8h) | 86,400s (24h) — matches `SESSION_COOKIE_MAX_AGE_SECONDS` | `modules/auth0_app` var, per staging/production login app |
| `ft_session` / `ft_csrf` cookie `maxAge` | 8h | 24h | `web/src/lib/auth.ts` |
| `ft_access_token` cookie `maxAge` | 30 minutes | 24h (same as `ft_session`) | `web/src/lib/auth.ts` |
| Refresh token rotation | rotating / expiring, absolute 30d, idle 14d | unchanged | `modules/auth0_app` var, per staging/production login app |
| Refresh token leeway | 10s | 60s (tolerates two tabs rotating at once) | `modules/auth0_app` var — **needs Terraform apply** |

The login app must be **OIDC conformant** (`oidc_conformant = true` on `auth0_client.admin_ui`) when refresh token rotation is enabled — Auth0 returns `400 Application must be OIDC Conformant when Refresh Token rotation is enabled` otherwise.

**What this changes:** raising `id_token_lifetime_in_seconds` to 24h (and matching the cookie `maxAge`) gives staff a full day before the ID token expires. After that, silent refresh via `ft_refresh` can extend the session for up to 14 days of activity (idle refresh token lifetime) without a full Auth0 login prompt. `/admin/*` used to skip that refresh and bounce to Auth0 as soon as `ft_session` expired — that is the usual reason staff felt they had to sign in again every day.

### Refresh tokens (app side)

Auth0-side refresh token policy alone does nothing unless the app actually requests, stores, and uses a refresh token. This repo does:

1. **`web/src/pages/auth/login.ts`** requests `scope=openid offline_access` — `offline_access` is what makes Auth0 include a `refresh_token` in the token response.
2. **`web/src/pages/auth/callback.ts`** stores the returned `refresh_token` in a new `HttpOnly`, `Secure`, `SameSite=Lax` cookie (`ft_refresh`, `authCookieNames().refresh` in `auth.ts`), `maxAge` matching `refresh_token_idle_lifetime_seconds` (default 14 days), same `path=/` and domain policy as the other auth cookies.
3. **`web/src/lib/auth.ts`** (`tryRefreshAuthCookies`) is the shared silent-refresh path. Callers invoke it when `ft_session` is missing or fails `verifyIdToken()`, **or** when `accessTokenNeedsRefresh()` holds (missing / unreadable `ft_access_token`, or Auth0 API JWT `exp` within 60s — cookie `maxAge` is 24h; the JWT inside is often shorter). They read `ft_refresh`, call `exchangeRefreshTokenForTokens()` (grant_type `refresh_token` against `/oauth/token`) through the in-isolate coalescer (in-flight only; no post-completion cache), re-verify the new ID token, run the caller’s role check (`hasEditorialRole` or `hasAdminRole`), and reissue all four auth cookies (Auth0 rotation returns a new `refresh_token` on every use). Used by `editorial-session.ts`, `admin-session.ts` (`/admin`, tips, analytics, push diagnostics), and `/signed-in`. If the refresh exchange/role-check fails, pages redirect to sign-in and `/api/admin/*` returns 401. Cookies are cleared only when the request had no `ft_refresh`; a present refresh cookie is left in place so a concurrent winner is not signed out. Cross-isolate reuse of a just-rotated refresh token still depends on Auth0 `refresh_token.leeway` (Terraform `modules/auth0_app`; default 60s — apply if production is still on the older 10s value).

This is deliberately **not** a separate `/auth/refresh` route: the refresh happens transparently inside the same request that discovered the expired token, so a protected page/API call either succeeds (session silently extended) or falls back to the login redirect in one round trip.

### Applying these changes

Plan/apply staging and production as usual (module changes only — no import needed, `auth0_client.admin_ui` already exists in state):

```powershell
pwsh scripts/terraform-run.ps1 -Environment staging -Operation plan -LoadEnvFiles
pwsh scripts/terraform-run.ps1 -Environment staging -Operation apply -LoadEnvFiles
pwsh scripts/terraform-run.ps1 -Environment production -Operation plan -LoadEnvFiles
pwsh scripts/terraform-run.ps1 -Environment production -Operation apply -LoadEnvFiles
```

`scripts/terraform-run.ps1` takes the per-environment file lock described in `infra/terraform/README.md`; do not run parallel Terraform against the same environment. **AI agents: do not run `apply` yourselves** — plan and report back per `AGENTS.md` guardrails; the operator applies.

## Deployment notes

Staging Worker deploy and secret sync are covered in [web/README.md](../README.md) and [scripts/set-github-secrets.md](../../scripts/set-github-secrets.md).
