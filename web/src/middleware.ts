import { defineMiddleware } from 'astro:middleware';
import type { APIContext, MiddlewareNext } from 'astro';
import { env as cfEnv, waitUntil } from 'cloudflare:workers';
import { GET as serveImagePassthrough } from '@astrojs/cloudflare/image-passthrough-endpoint';
import { matchInternalMediaKey } from 'emdash/media/image-endpoint';

import {
  isLockedSiteAccess,
  isEmDashAdminUiPath,
  getAuthConfig,
  SESSION_COOKIE,
  shouldDenyEmDashAdminForSiteSession,
  verifyIdToken,
} from './lib/auth';
import { SES_REPORTS_SWITCH } from './lib/feature-switches';
import { getFeatureSwitchState } from './lib/feature-switches-server';
import { refuseAnonymousPluginRequest } from './lib/plugin-route-guard';
import { resolveLoginWallGet } from './lib/root-route';
import {
  HOMEPAGE_ROOT_REDIRECT_LOCATION,
  shouldRedirectHomepageToRoot,
} from './lib/homepage-host';
import { shouldServeImageOriginal } from './lib/image-endpoint-guard';
import { maybeInlinePdfMediaDisposition } from './lib/inline-pdf-media';
import { recordPageView } from './lib/page-view-analytics';
import { buildRobotsTxt } from './lib/robots-txt';
import { resolveRemovedRouteResponse } from './lib/removed-routes';
import { hasActiveEmDashSession, isSitemapXmlPath, refuseAnonymousContentRead } from './lib/content-read-guard';
import { authorizeEditorialApiRequest, authorizeReaderApiRequest } from './lib/editorial-session';
import { resolveCanonicalRedirect } from './lib/seo/article-seo';
import {
  defaultSitemapCache,
  isKnownSitemapPath,
  serveSitemapResiliently,
} from './lib/sitemap-resilience';
import { SITE_SITEMAP_PATH } from './lib/site-sitemap';
import { generateSiteSitemapResponse } from './lib/site-sitemap-db';
import { promoteContentStoreUnavailable } from './lib/content-store-guard';
import { assertContentStoreReady } from './lib/content-store-guard-db';
import { resolveDeployEnvironmentName } from './lib/deploy-environment';
import { shouldAlertOnResponse, shouldAlertOnThrow, type OutageAlertEvent } from './lib/outage-alert';
import { sendOutageAlert } from './lib/outage-alert-server';
import { SECURE_ACCESS_WALL_NATIVE_BRIDGE_SCRIPT } from './lib/secure-access-wall';

enum PathMode {
  Exact = 'exact',
  StartsWith = 'startsWith',
}

type PathRule = {
  path: string;
  mode: PathMode;
};

const AUTH_BYPASS_RULES: PathRule[] = [
  // EmDash OAuth/MCP only — the sole non-Auth0 paths that stay reachable on locked staging.
  // Do not add reader or editorial routes here. See web/docs/STAGING_ACCESS.md.
  // `/.well-known/` also serves Digital Asset Links (`assetlinks.json`) and OAuth metadata.
  { path: '/_emdash', mode: PathMode.Exact },
  { path: '/_emdash/', mode: PathMode.StartsWith },
  { path: '/.well-known/', mode: PathMode.StartsWith },
];

const DEFAULT_MCP_SCOPES = 'content:read content:write media:read media:write schema:read schema:write admin';

function validatePathRules(rules: PathRule[]): void {
  for (const rule of rules) {
    if (rule.mode === PathMode.StartsWith && !rule.path.endsWith('/')) {
      throw new Error(`startsWith rule must end with '/': ${rule.path}`);
    }
  }
}

validatePathRules(AUTH_BYPASS_RULES);

function isAuthBypassPath(path: string): boolean {
  return AUTH_BYPASS_RULES.some((rule) => {
    if (rule.mode === PathMode.Exact) {
      return path === rule.path;
    }
    return path.startsWith(rule.path);
  });
}

/**
 * Successful EmDash magic-link verify → 302 `/_emdash/admin` (+ Set-Cookie).
 * Errors → 302 `/_emdash/admin/login?error=…` (leave as redirect).
 */
function maybeMagicLinkVerifyLander(response: Response): Response {
  if (response.status !== 302 && response.status !== 303 && response.status !== 307) {
    return response;
  }

  const location = response.headers.get('Location') ?? '';
  let redirectPath = '/_emdash/admin';
  try {
    // Second arg is URL-parse base only (WHATWG: ignored when Location is absolute).
    // We never navigate to that host — only pathname+search, then same-origin
    // location.replace() so staging / Capacitor keep their current origin.
    const resolved = new URL(location, 'https://freedomtimes.news');
    const pathname = resolved.pathname;
    // Success lands on admin (or a safe in-admin path), not login.
    if (pathname.startsWith('/_emdash/admin/login')) {
      return response;
    }
    if (pathname !== '/_emdash/admin' && !pathname.startsWith('/_emdash/admin/')) {
      return response;
    }
    // Same-origin relative only (avoid open redirects in the lander).
    redirectPath = `${pathname}${resolved.search}`;
  } catch {
    return response;
  }

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Signing in…</title></head><body><p>Signing in to EmDash…</p><script>location.replace(${JSON.stringify(redirectPath)});</script></body></html>`;

  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  // Preserve every Set-Cookie from the verify response (astro-session).
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === 'function') {
    for (const cookie of getSetCookie.call(response.headers)) {
      headers.append('Set-Cookie', cookie);
    }
  } else {
    const single = response.headers.get('Set-Cookie');
    if (single) {
      headers.append('Set-Cookie', single);
    }
  }

  return new Response(html, { status: 200, headers });
}

const NATIVE_SHELL_BRIDGE_SCRIPT = SECURE_ACCESS_WALL_NATIVE_BRIDGE_SCRIPT;

/**
 * EmDash admin/login HTML does not use Layout.astro, so the Capacitor
 * `appUrlOpen` listener is otherwise missing. Inject the standalone bridge boot
 * so warm App Links navigate the WebView off “Check your email”.
 */
async function maybeInjectNativeShellBridge(path: string, response: Response): Promise<Response> {
  if (!path.startsWith('/_emdash') || path.startsWith('/_emdash/api/')) {
    return response;
  }

  if (response.status !== 200) {
    return response;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/html')) {
    return response;
  }

  const html = await response.text();
  if (html.includes('data-ft-native-shell-bridge=')) {
    return new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  let nextHtml: string;
  if (html.includes('</head>')) {
    nextHtml = html.replace('</head>', `${NATIVE_SHELL_BRIDGE_SCRIPT}</head>`);
  } else if (html.includes('</body>')) {
    nextHtml = html.replace('</body>', `${NATIVE_SHELL_BRIDGE_SCRIPT}</body>`);
  } else {
    nextHtml = `${html}${NATIVE_SHELL_BRIDGE_SCRIPT}`;
  }

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(nextHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The one query this file runs on EmDash's database. */
type EmDashUsersDb = {
  selectFrom(table: 'users'): {
    select(column: 'disabled'): {
      where(column: 'id', op: '=', value: string): { executeTakeFirst(): Promise<{ disabled: number } | undefined> };
    };
  };
};

// #128: a 500.astro render marked "content store unavailable" leaves as a 503 + Retry-After (Astro
// pins 500.astro to status 500). Wraps every return path, including the error-page render.
// PR #198: every 5xx HTML page (500.astro, its 503 variant, EmDash 503s, a middleware throw) also
// schedules an immediate, deduped outage alert (src/lib/outage-alert*.ts) via waitUntil.
export const onRequest = defineMiddleware(async (context, next) => {
  let response: Response;
  try {
    response = promoteContentStoreUnavailable(await handleSiteRequest(context, next), context.locals);
  } catch (error) {
    if (shouldAlertOnThrow({ method: context.request.method, pathname: context.url.pathname })) {
      scheduleOutageAlert(context, 500, error);
    }
    throw error;
  }
  if (
    shouldAlertOnResponse({
      status: response.status,
      method: context.request.method,
      pathname: context.url.pathname,
      contentType: response.headers.get('content-type'),
    })
  ) {
    scheduleOutageAlert(context, response.status);
  }
  return response;
});

function scheduleOutageAlert(context: APIContext, status: number, error?: unknown): void {
  const event: OutageAlertEvent = {
    environment: resolveDeployEnvironmentName(context.url.hostname),
    status,
    method: context.request.method,
    url: `${context.url.origin}${context.url.pathname}`,
    cfRay: context.request.headers.get('cf-ray') ?? '',
    at: new Date(),
    contentStoreUnavailable: status === 503,
    contentBackend: ((cfEnv as Record<string, string | undefined>).FT_CONTENT_BACKEND ?? 'turso').trim() || 'turso',
    error: error === undefined ? undefined : (error instanceof Error ? error.message : String(error)).slice(0, 300),
  };
  const task = sendOutageAlert(event, context.url.origin);
  try {
    waitUntil(task);
  } catch {
    // Not on Workers (dev): let the promise run detached.
  }
}

async function handleSiteRequest(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const path = context.url.pathname;
  const normalizedPath = path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path;
  const env = cfEnv as Record<string, string | undefined>;

  if (env.DEBUG_MIDDLEWARE) {
    console.info('[middleware] onRequest called', { path: context.url.pathname, full: context.url.href });
  }

  // Production public host: `/homepage` is not a reader URL. 301 to `/` on
  // this host — never to staging. Staging still renders the editorial page.
  if (
    (context.request.method === 'GET' || context.request.method === 'HEAD')
    && shouldRedirectHomepageToRoot({
      pathname: normalizedPath,
      hostname: context.url.hostname,
      siteAccessMode: env.SITE_ACCESS_MODE,
    })
  ) {
    return context.redirect(HOMEPAGE_ROOT_REDIRECT_LOCATION, 301);
  }

  // Internal rewrite target for locked `/`. Not a public reader URL.
  if (
    normalizedPath === '/login-wall'
    && resolveLoginWallGet(isLockedSiteAccess() ? 'locked' : 'public') === 'not-found'
  ) {
    return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  if (context.request.method === 'GET' && normalizedPath === '/robots.txt') {
    const body = buildRobotsTxt(context.url.origin);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  }

  // Retired `/archives*` section: 410 Gone on the public site only. Locked staging skips this so
  // the auth wall answers first (no anonymous route on staging).
  const removedRoute = resolveRemovedRouteResponse({
    method: context.request.method,
    pathname: path,
    locked: isLockedSiteAccess(),
  });
  if (removedRoute) return removedRoute;

  // Reader canonical URLs: `/posts/<slug>/` → `/posts/<slug>`, `/weekly-summaries(/)` → `/` (hub retired),
  // and pages historically linked as `/posts/about-us` etc. → `/about-us`. 301, query kept.
  // Runs before page auth, but only redirects to another URL that is itself gated on staging.
  if (context.request.method === 'GET' || context.request.method === 'HEAD') {
    const canonicalTarget = resolveCanonicalRedirect(path, context.url.search);
    if (canonicalTarget) {
      return context.redirect(canonicalTarget, 301);
    }
  }

  // Locked staging has no sitemaps: they would list post URLs and media keys to anyone (#264).
  if (isLockedSiteAccess() && isSitemapXmlPath(path)) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  }

  // Sitemaps: edge-cached, never 404 on a generation failure (last-known-good, else 503 + Retry-After).
  // Locked staging: cache bypassed, downstream access control unchanged. HEAD → headers only.
  // Public site only (#34): `/sitemap-site-pages.xml` (/, about/contact/privacy/terms pages,
  // /editorial-standards, /authors/he-who-shant-be-named, and indexable `/subjects/<slug>`;
  // not `/search`) is
  // built here and listed in `/sitemap.xml`. Locked staging never takes this branch, so EmDash
  // answers that path (404) and its index is passed through exactly as before.
  const sitemapLocked = isLockedSiteAccess();
  const sitemapLog = (event: string, extra: Record<string, unknown>) =>
    console.warn('[sitemap]', JSON.stringify({ event, cfRay: context.request.headers.get('cf-ray') ?? '', ...extra }));
  const sitemapWaitUntil = (p: Promise<unknown>) => {
    try {
      waitUntil(p);
    } catch {
      // Not on Workers (dev): let the promise run detached.
    }
  };
  if ((context.request.method === 'GET' || context.request.method === 'HEAD') && path === SITE_SITEMAP_PATH && !sitemapLocked) {
    return serveSitemapResiliently({
      head: context.request.method === 'HEAD',
      origin: context.url.origin,
      pathname: path,
      generate: () => generateSiteSitemapResponse(context.url.origin),
      cache: defaultSitemapCache(),
      waitUntil: sitemapWaitUntil,
      log: sitemapLog,
    });
  }
  if ((context.request.method === 'GET' || context.request.method === 'HEAD') && isKnownSitemapPath(path)) {
    return serveSitemapResiliently({
      locked: sitemapLocked,
      head: context.request.method === 'HEAD',
      origin: context.url.origin,
      pathname: path,
      // Public: an unmigrated / empty database must not be cached as an empty sitemap (#128).
      generate: sitemapLocked ? () => next() : async () => {
        await assertContentStoreReady();
        return next();
      },
      extraIndexSitemaps: sitemapLocked ? [] : [SITE_SITEMAP_PATH],
      cache: defaultSitemapCache(),
      waitUntil: sitemapWaitUntil,
      log: sitemapLog,
    });
  }

  // VS Code MCP clients may start with an unauthenticated initialize POST.
  // Return OAuth challenge (401) instead of letting downstream CSRF checks emit 403.
  if (normalizedPath === '/_emdash/api/mcp' && context.request.method !== 'GET') {
    const authHeader = context.request.headers.get('authorization')?.trim() ?? '';
    const cookieHeader = context.request.headers.get('cookie')?.trim() ?? '';
    if (!authHeader && !cookieHeader) {
      const resourceMetadata = `${context.url.origin}/.well-known/oauth-protected-resource`;
      return new Response(
        JSON.stringify({
          error: {
            code: 'NOT_AUTHENTICATED',
            message: 'Not authenticated',
          },
        }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json',
            'www-authenticate': `Bearer resource_metadata="${resourceMetadata}"`,
          },
        },
      );
    }
  }

  // EmDash serves RFC 8414 metadata at
  // `/.well-known/oauth-authorization-server/_emdash`. Do not 302 that onto
  // `/_emdash/.well-known/oauth-authorization-server` — that path is not an
  // EmDash route (unmatched: a 404 now, 1101 while env.ASSETS was unbound). The legacy URL and the
  // RFC 9728 protected-resource suffix are dedicated alias routes (see
  // `oauth-well-known-aliases.ts`): they 302 *toward* EmDash’s documents.
  // Do not 302 well-known discovery in this middleware — no routeData, no
  // handler (the previous AS 302 was this class of bug).

  // Some MCP clients do not send scope/slug on authorize, which EmDash rejects.
  // Normalize these query params so OAuth can complete.
  if (path === '/_emdash/oauth/authorize') {
    const url = new URL(context.url.href);
    const scope = url.searchParams.get('scope')?.trim() ?? '';
    const slug = url.searchParams.get('slug')?.trim() ?? '';
    let shouldRedirect = false;

    if (!scope) {
      url.searchParams.set('scope', DEFAULT_MCP_SCOPES);
      shouldRedirect = true;
    }

    if (!slug) {
      url.searchParams.set('slug', 'default');
      shouldRedirect = true;
    }

    if (shouldRedirect) {
      const redirectUrl = `${url.pathname}${url.search}`;
      console.info('[middleware] normalized emdash oauth authorize params', {
        originalUrl: context.url.href,
        redirectUrl,
      });
      return context.redirect(redirectUrl, 302);
    }
  }

  // Always inject a default slug param for /authorize, even if other params are present
  if (path === '/authorize') {
    // Logging for debug
    console.info('[middleware] /authorize hit', { originalUrl: context.url.href });
    const url = new URL(context.url.href);
    url.searchParams.set('slug', 'default'); // Change 'default' if a specific slug is required
    const redirectUrl = '/_emdash/oauth/authorize' + url.search;
    console.info('[middleware] redirecting to', { redirectUrl });
    return context.redirect(redirectUrl, 302);
  }

  // EmDash magic-link verify sets `astro-session` on a 302 to `/_emdash/admin`.
  // Some Android WebView / Capacitor paths are flaky with Set-Cookie on redirects;
  // rewrite successful verifies to a 200 HTML lander that keeps Set-Cookie and
  // navigates with JS (same-origin).
  if (normalizedPath === '/_emdash/api/auth/magic-link/verify') {
    const response = await next();
    return maybeMagicLinkVerifyLander(response);
  }

  // Locked staging: a site session that is only `staging-reader` must not open
  // EmDash admin. Staff still use EmDash (including magic link with no ft_session).
  // Do not add this path to AUTH_BYPASS exceptions — EmDash stays on its own auth.
  if (isLockedSiteAccess() && isEmDashAdminUiPath(normalizedPath)) {
    const token = context.cookies.get(SESSION_COOKIE)?.value;
    if (token) {
      try {
        const payload = await verifyIdToken(token, getAuthConfig());
        if (shouldDenyEmDashAdminForSiteSession(payload)) {
          return context.redirect('/homepage', 302);
        }
      } catch {
        // Invalid or expired site cookie — EmDash login still applies.
      }
    }
  }

  // Locked staging: plugin routes are never anonymous, even ones a plugin declares public (#256).
  const pluginRefusal = await refuseAnonymousPluginRequest({
    locked: isLockedSiteAccess(),
    pathname: path,
    request: context.request,
    isSesReportsSwitchOn: async () => (await getFeatureSwitchState(SES_REPORTS_SWITCH)).enabled,
    hasEmDashUser: Boolean((context.locals as { user?: unknown }).user),
    authorizeSiteSession: () => authorizeReaderApiRequest(context),
  });
  if (pluginRefusal) return pluginRefusal;

  // Locked staging: EmDash's public API routes that return content need a sign-in (#264).
  const contentReadRefusal = await refuseAnonymousContentRead({
    locked: isLockedSiteAccess(),
    pathname: path,
    hasEmDashUser: Boolean((context.locals as { user?: unknown }).user),
    authorizeSiteSession: () => authorizeEditorialApiRequest(context),
    hasEmDashSession: () =>
      hasActiveEmDashSession({
        readSessionUser: () => context.session?.get('user'),
        findUser: async (id) =>
          (context.locals as { emdash?: { db?: EmDashUsersDb } }).emdash?.db
            ?.selectFrom('users')
            .select('disabled')
            .where('id', '=', id)
            .executeTakeFirst(),
        waitUntil,
      }),
  });
  if (contentReadRefusal) return contentReadRefusal;

  // Keep EmDash and MCP OAuth endpoints free of outer Auth0 gating.
  // EmDash handles its own auth and token validation for these routes.
  // Locked staging: NOTHING else is public — reader routes use authorizeReaderApiRequest /
  // requireReaderPageSession (see PUBLIC_READER_PATHS in auth.ts).
  // EmDash/OAuth bypass traffic is never recorded as public page views.
  if (isAuthBypassPath(path)) {
    const bypassResponse = await next();
    return maybeInjectNativeShellBridge(
      path,
      maybeInlinePdfMediaDisposition(path, bypassResponse),
    );
  }

  // `/_image` without the Cloudflare Images binding: serve the original for
  // non-EmDash-media hrefs instead of letting the adapter's IMAGES transform
  // endpoint throw. EmDash media hrefs keep EmDash's R2 path. Billing decision
  // on binding IMAGES is Jon's — see src/lib/image-endpoint-guard.ts.
  if (
    shouldServeImageOriginal({
      method: context.request.method,
      pathname: path,
      href: context.url.searchParams.get('href'),
      hasImagesBinding: Boolean((cfEnv as Record<string, unknown>).IMAGES),
      matchEmDashMediaKey: matchInternalMediaKey,
    })
  ) {
    return serveImagePassthrough(context);
  }

  const response = await next();
  // Site analytics: public HTML page views (home, articles, reader pages) only.
  // Aggregates (path / country / bot flag) for /admin/analytics — not analytics of /admin itself.
  // No IPs, UA, or cookies stored. Analytics Engine writes are non-blocking.
  recordPageView(context.request, response);
  return maybeInlinePdfMediaDisposition(path, response);
}
