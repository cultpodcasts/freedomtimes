# Staging access policy

Freedom Times uses `SITE_ACCESS_MODE` to control whether anonymous readers can reach parts of the site.

| Value | Environment | Meaning |
|-------|-------------|---------|
| `public` | Production (`freedomtimes.news`) | Selected reader routes work without login |
| `locked` | Staging (`staging.freedomtimes.news`) | **Nothing is public** except EmDash internal auth |

Configured in `web/wrangler.jsonc` per Worker environment:

| Setting | Staging | Production |
|---------|---------|------------|
| `SITE_ACCESS_MODE` | `locked` (default) | `public` |
| Worker name | `freedomtimes-staging` | `freedomtimes` |

The top-level `vars` block defaults to `locked`; only the `production` env block overrides to `public`. Scheduler workers are separate: `freedomtimes-scheduler-staging` and `freedomtimes-scheduler`.

Historical Worker names (`freedomtimes-holding-staging`, `freedomtimes-holding`) were renamed — see `STAGING_RECOVERY.md` if old scripts remain in the Cloudflare dashboard.

## Hard rule: NOTHING ON STAGING IS PUBLIC

On locked staging, every HTML page and API route requires an Auth0 session **except**:

- `/_emdash/*` — EmDash CMS, OAuth, MCP (own auth; bypassed in `middleware.ts`), except plugin routes and the content routes (below)
- `/.well-known/*` — OAuth metadata aliases for MCP clients, plus public Digital Asset Links (`assetlinks.json`)
- `/auth/*` — login wall must stay reachable
- `/` — staging login wall (`secureAccessWallResponse`) for anonymous visitors; a live Auth0 session 302s to `/homepage`. `/homepage` without cookies 302s back to `/` (the wall is not compiled onto the newsroom page). Any other gated page 302s to `/?next=<path>`, and the wall's button carries it through sign-in, so the visitor lands on the page they asked for. See [EMDASH_MIDDLEWARE_AND_ROUTING.md](./EMDASH_MIDDLEWARE_AND_ROUTING.md).

## EmDash API routes that return content

EmDash serves some `/_emdash/api/*` routes to anyone. On locked staging the middleware refuses anonymous requests to these with **401** (`web/src/lib/content-read-guard.ts`); production is unchanged:

- `/_emdash/api/search` and `/_emdash/api/search/suggest` (titles and snippets)
- `/_emdash/api/comments/*`

It also answers **404** to `/sitemap.xml` and every `/sitemap-*.xml` there: they list post URLs and media keys.

A Freedom Times session (`admin`, `editor`, `staging-reader`) or an EmDash session for a user who still exists and is not disabled gets through. An API or OAuth **token** does not on these routes: EmDash does not read tokens on its public routes. Use the MCP `search` tool instead.

Still anonymous on staging, on purpose: sign-in, OAuth and MCP discovery, setup status, `health`, `auth/mode`, toolbar labels, `site/domain-proof` (POST only; answers the token of a domain check in progress), `snapshot` (needs a signed preview header), and `media/file/<key>` (images the site, emails and social previews load; a file needs its exact storage key).

**Never** add staging-only public exceptions. Do not add reader or editorial paths to `AUTH_BYPASS_RULES` in middleware.

## Plugin routes are never anonymous on staging

`/_emdash/*` bypasses the login wall, but EmDash serves any plugin route declared `public: true` (newsletter signup, unsubscribe, provider webhooks) to anyone. On locked staging the middleware refuses anonymous requests to `/_emdash/api/plugins/*` with **401** (`web/src/lib/plugin-route-guard.ts`). Production is unchanged.

Allowed through:

- an EmDash admin session, or an EmDash API / OAuth bearer token
- a Freedom Times session (`admin`, `editor` or `staging-reader`)

EmDash still applies each route's own permission and CSRF checks afterwards.

### The one exception: Amazon SES reports, only while testing (#295)

Amazon SNS posts bounce and complaint reports without signing in. An admin can let those through for a test:

1. Sign in to staging as an `admin`, open `/admin/feature-switches` and press **Enable** on **Testing: Amazon SES bounce and complaint reports**. The page shows when it closes.
2. It closes by itself **24 hours** after Enable. Press **Disable** to close it sooner; Enable again restarts the 24 hours.

While it is on, anyone on the internet can make exactly one request without signing in:

`POST https://staging.freedomtimes.news/_emdash/api/plugins/emdash-newsletter/email-events?transport=ses`

Every other plugin route, method, transport and spelling of that address still answers 401. The route itself still refuses a report without a valid SNS signature from the topic ARN in the plugin settings.

- **Off by default.** Only that button turns it on: there is no Worker var for it, and a switch that cannot be read counts as off.
- **Only a signed-in admin in a browser** can change it (session cookie and CSRF token). API, OAuth and MCP tokens cannot.
- **A change is not instant everywhere:** KV can take about a minute to reach every location, so Disable may lag by that much. The closing time is checked on every request.
- **Production** does not have it: the public site does not list or accept the switch, and its plugin routes are not guarded by this rule.
- **SNS setup needs it on:** the subscription is confirmed by a POST to the same address, so enable it before applying `subscribe_site`. With it off, SNS gets 401 and does not retry; those reports are lost.

So on staging, anything that cannot sign in is refused, including inbox-provider one-click unsubscribe and email-provider delivery, bounce and complaint webhooks (except SES reports while the testing switch below is on). Test those flows from a signed-in browser, or with the temporary smoke test below.

## Newsletter (staging builds only, in testing, #256)

The staging deploy sets `FT_NEWSLETTER=on`, which registers the `emdash-newsletter` plugin and the `/newsletter` page. Production builds have neither. The site footer links to it as **Newsletter signup** in the same builds only (#327), in the browser and in the app; production gets the link with #232. `/newsletter` (signup form, confirmation, unsubscribe and result pages) needs a Freedom Times session.

- Packages are `npm pack` tarballs in `web/vendor/` until the first release. **Replace them with the published packages before this is used in production.**
- Email goes through Amazon SES. Its region and access keys, and the From address, are entered in the admin at `/_emdash/admin/plugins-manager/emdash-newsletter/settings`. Until they are, signup answers "unavailable" and the Worker log lists what is missing. Sending a test round-up also needs the test address setting; sending to subscribers needs the postal address.
- Confirmation and unsubscribe links need a session like the rest of `/newsletter`. Opened signed out, they go to the login wall as `/?next=…` with the token, and signing in returns to it.
- A mail program's one-click unsubscribe posts to the plugin route without a session, so on locked staging it is refused.
- The admin has **Round-up**, **Subscribers** and **Suppressions** pages under the plugin.
- Round-up pictures are attached to each email. Where they are too large together, smaller copies are made with the `NEWSLETTER_IMAGES` binding (Cloudflare Images, billed per unique transformation; 5,000 a month free, #384).
- `EMDASH_SITE_URL` (staging var) is the address used in emailed links.
- Signup also needs the `EMDASH_ENCRYPTION_KEY` Worker secret (check `npx wrangler secret list --env staging` first, so an existing key is not replaced). Without it the site builds and runs, and only signup is refused.
- Plugin tasks do **not** run: the Worker has no `scheduled()` handler or Cron Trigger. So:
  - an approved round-up goes out only when **Send next batch now** is pressed on the Round-up page (5 emails a press);
  - the purge of unconfirmed signups runs only as the first signup of each hour (one batch), so the 7-day limit is not guaranteed;
  - delivery records that an unsubscribe queued for later removal stay.
- Staging is shared: another PR's staging deploy replaces this build. To put it back, re-run the staging job of this PR's **Deploy Worker** run.

## Temporary smoke test (staging → public)

For a short production-like reader test, an operator may flip staging to `SITE_ACCESS_MODE=public`:

1. **Cloudflare dashboard** — Workers & Pages → `freedomtimes-staging` → Settings → Variables → edit `SITE_ACCESS_MODE` to `public`, or
2. **Deploy** — temporarily change `env.staging.vars.SITE_ACCESS_MODE` in `web/wrangler.jsonc` and deploy staging.

While `public`, anonymous readers can reach `PUBLIC_READER_PATHS` on staging the same way as production. **Admin routes stay gated** — see below.

**Revert to `locked` when done.** The next staging deploy from the committed `wrangler.jsonc` resets to `locked` unless the file was changed. Do not leave staging on `public`.

## Production-public reader routes

These paths are anonymous on production only. They are listed in `PUBLIC_READER_PATHS` in `web/src/lib/auth.ts`:

| Path | Purpose |
|------|---------|
| `/submit-a-tip` | Story tip form |
| `/tip-source` | Handler source verification page |
| `/explicit-content` | Store app: choose to see explicit content (#371) |
| `/api/story-tips` | Tip submission API |
| `/api/tip-source.json` | Provenance JSON |
| `/api/version.json` | Deploy version JSON |
| `/api/deploy-provenance.json` | Hash of the Worker's Turso host for the production backup and deploy checks (#142, #148); no hostname or token |
| `/api/push-subscriptions` | Reader push subscribe |
| `/api/notification-diagnostics` | Push troubleshooting reports |
| `/api/push-test-notification` | Reader test push |
| `/api/recent-published-posts.json` | Article feed for push scheduler |
| `/manifest.webmanifest` | PWA manifest |

On locked staging, `isPublicReaderPath()` returns `false` for all of these. Handlers still call `authorizeReaderApiRequest()` (API) or `requireReaderPageSession()` (pages) from `editorial-session.ts`, which require an Auth0 session when the site is locked.

**Reader submission on locked staging:** tip submit, push subscribe, notification diagnostics POST, push test notification, and the other paths above all require sign-in first. Unauthenticated requests get the login wall (pages) or **401** (APIs).

## Admin routes (always authenticated)

`/admin/*` pages and `/api/admin/*` APIs require a valid Auth0 session and the Auth0 **`admin`** role on **both** production and locked staging. `SITE_ACCESS_MODE=public` does **not** open admin routes. The **`editor`** and **`staging-reader`** roles do not grant admin access. A signed-in `editor` or `staging-reader` who opens `/admin` is redirected to `/?denied=1` **without** clearing their content-page session.

Shared helpers live in `web/src/lib/admin-session.ts` (`requireAdminPageSession`, `authorizeAdminApiRequest`); role-specific wrappers in `admin-dashboard-session.ts`, `tips-session.ts`, and `notification-diagnostics-session.ts`. All wrappers use `hasAdminRole` — there is no separate `tips` Auth0 role.

### Admin dashboard (`/admin`)

The staff hub at `/admin` is a tile grid for signed-in admins. **Site traffic** opens `/admin/analytics` (homepage, articles, and other reader HTML — Cloudflare Analytics Engine; see [ADMIN_ANALYTICS.md](./ADMIN_ANALYTICS.md)). Admin tools themselves are not counted as page views.

| Tile | Route |
|------|-------|
| Site traffic | `/admin/analytics` |
| Story tips desk | `/admin/tips` |
| Push diagnostics | `/admin/notification-diagnostics` |
| EmDash CMS | `/_emdash/admin` |

The header **Admin** link is shown only for admins and points to the hub.

| Route | Required role | Page helper | API helper |
|-------|---------------|-------------|------------|
| `/admin` | `admin` | `requireAdminDashboardSession()` | — |
| `/admin/analytics` | `admin` | `requireAdminDashboardSession()` | loads via `loadAdminAnalytics` |
| `/api/admin/analytics` | `admin` | — | `authorizeAdminApiRequest()` + `hasAdminRole` |
| `/admin/tips` | `admin` | `requireTipsSession()` | — |
| `/api/admin/story-tips` | `admin` | — | `authorizeTipsApiRequest()` |
| `/api/admin/story-tips/:id` | `admin` | — | `authorizeTipsApiRequest()` |
| `/admin/notification-diagnostics` | `admin` | `requireNotificationDiagnosticsSession()` | — |
| `/api/admin/notification-diagnostics` | `admin` | — | `authorizeNotificationDiagnosticsApiRequest()` |

API auth responses: **401** when the session cookie is missing or invalid; **403** when the session is valid but the role is wrong. Mutating admin APIs also require the `X-CSRF-Token` header.

## Staging-only: `?simulate=` on submit-a-tip

On staging (and local dev), operators can preview tip-form error UX without persisting tips:

| URL | Simulated outcome |
|-----|-------------------|
| `/submit-a-tip?simulate=expected-error` | **400** / **403** validation or Turnstile errors |
| `/submit-a-tip?simulate=unexpected-error` | **500** server error |

The page shows a preview banner; submit POSTs to `/api/story-tips` for real with `_simulate` in the JSON body. The server returns the simulated error and **does not save** the tip.

**Production:** `?simulate=` and `_simulate` are ignored silently — normal validation, Turnstile, and persist run. See [STORY_TIPS_OPERATOR.md](./STORY_TIPS_OPERATOR.md) for full operator steps.

## Central enforcement (required for new routes)

Do **not** hand-roll `if (isLockedSiteAccess())` checks. Use the shared helpers:

| Handler type | Function |
|--------------|----------|
| API route in `PUBLIC_READER_PATHS` | `authorizeReaderApiRequest()` (`editorial-session.ts`) |
| Astro page in `PUBLIC_READER_PATHS` | `requireReaderPageSession()` (`editorial-session.ts`) |
| Editorial content (posts, `/homepage` on staging) | `requireEditorialSession()` (`editorial-session.ts`) |
| Admin page | `requireAdminPageSession()` or a role wrapper (`admin-session.ts`, `*-session.ts`) |
| Admin API | `authorizeAdminApiRequest()` or a role wrapper |

When adding a new production-public reader route:

1. Add the path to `PUBLIC_READER_PATHS` in `auth.ts`
2. Call `authorizeReaderApiRequest` or `requireReaderPageSession` at the top of the handler
3. Document the route in this file

## Testing reader flows on staging

1. Open `https://staging.freedomtimes.news/` and sign in with Auth0 (`editor` or `admin` role).
2. Navigate to the reader route (e.g. `/submit-a-tip`) or call the API with session cookies.
3. Unauthenticated requests to reader routes on staging must return the login wall (pages) or `401` (APIs).
4. Assign `staging-reader` in Auth0 after the staging Terraform apply, then sign in the same way. That role must reach newsroom content and must **not** reach `/admin` or `/_emdash/admin` (site session redirects to `/homepage`). Do not invite those users as EmDash CMS users.

Alternatively, use the temporary smoke test above to mimic anonymous production reader access — then revert to `locked`.

## Editorial content (separate from reader bypass)

Posts, pages, and `/homepage` use `requireEditorialSession` on locked staging (`admin`, `editor`, or `staging-reader`). On public production they are readable without login. That gating is per-page, not via `PUBLIC_READER_PATHS`.

### Staging-only Auth0 role: `staging-reader`

Created by staging Terraform (`infra/terraform/modules/auth0_app` `auth0_role.staging_reader`, enabled with `create_staging_reader_role = true` in `environments/staging`). Production terraform does **not** create or honor it for login.

| Can | Cannot |
|-----|--------|
| Sign in on locked staging | Sign in on production (`/?denied=1`) |
| Read newsroom, posts, pages | `/admin/*` and `/api/admin/*` |
| Use locked staging copies of `PUBLIC_READER_PATHS` after login | EmDash CMS (`/_emdash/admin` while the site session is `staging-reader` only) |

Assign the role in Auth0 after the staging apply outputs `auth0_staging_reader_role_id`.

## Related docs

- [`web/docs/STORY_TIPS_OPERATOR.md`](./STORY_TIPS_OPERATOR.md) — tip desk, Turnstile, and `?simulate=`
- [`web/docs/PUSH_NOTIFICATIONS_OPERATOR.md`](./PUSH_NOTIFICATIONS_OPERATOR.md) — push subscribe and diagnostics
- [`AGENTS.md`](../../AGENTS.md) — AI agent hard rules
