import type { AstroCookies } from 'astro';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload } from 'jose';
import { env as cfEnv } from 'cloudflare:workers';
import {
  ACCESS_TOKEN_COOKIE_MAX_AGE_SECONDS,
  SESSION_COOKIE_MAX_AGE_SECONDS,
} from './auth-session-lifetime';
import { refreshTokenCoalescer } from './auth-refresh-coalesce';
import { sanitizeReturnToPath } from './auth-return-to';
import { editorialHomePath, siteAccessFromMode } from './root-route';
import {
  hasAdminRoleInClaims,
  hasEditorialRoleInClaims,
  hasLockedSiteContentRoleInClaims,
  hasStaffLoginRoleInClaims,
  hasStagingReaderRoleInClaims,
  shouldDenyEmDashAdminForSiteSessionInClaims,
} from './auth-roles';

export {
  ACCESS_TOKEN_COOKIE_MAX_AGE_SECONDS,
  ACCESS_TOKEN_REFRESH_LEEWAY_SECONDS,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  accessTokenNeedsRefresh,
} from './auth-session-lifetime';

export {
  STAGING_READER_ROLE,
  isEmDashAdminUiPath,
} from './auth-roles';

export {
  authLoginPathForNext,
  loginNextPathFromUrl,
  sanitizeReturnToPath,
} from './auth-return-to';

const STATE_COOKIE = 'ft_state';
const NATIVE_APP_COOKIE = 'ft_native_app';
const AUTH_FLOW_COOKIE = 'ft_auth_flow';
/** Short-lived, single-use cookie carrying the post-login redirect target through the Auth0 round trip. */
const RETURN_TO_COOKIE = 'ft_return_to';
const NATIVE_AUTH_CALLBACK_URL = 'news.freedomtimes.app://auth/callback';
/** Matches the state cookie lifetime — the whole Auth0 authorize round trip should complete well within this window. */
export const RETURN_TO_COOKIE_MAX_AGE_SECONDS = 600;

/** Matches `refresh_token_idle_lifetime_seconds` default in `infra/terraform/modules/auth0_app`. */
export const REFRESH_TOKEN_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 14; // 14 days

function getRoleClaims(): string[] {
  const namespace = readOptionalEnv('AUTH0_ROLES_CLAIM_NAMESPACE').trim().replace(/\/$/, '');
  const claims = ['roles'];

  if (namespace.length > 0) {
    claims.unshift(namespace);
  }

  return claims;
}

export type AuthConfig = {
  domain: string;
  clientId: string;
  clientSecret: string;
  apiAudience: string;
};

function viteEnv(): Record<string, string | undefined> {
  return ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env) ?? {};
}

export function readEnv(key: string): string {
  const runtimeEnv = cfEnv as Record<string, string | undefined>;
  const value = runtimeEnv[key] ?? viteEnv()[key];

  if (!value) {
    throw new Error(`Missing required env var: ${key}`);
  }

  return value;
}

export function readOptionalEnv(key: string): string {
  const runtimeEnv = cfEnv as Record<string, string | undefined>;
  return runtimeEnv[key] ?? viteEnv()[key] ?? '';
}

/**
 * Auth cookie names, per environment (#332).
 *
 * These cookies are scoped to the parent domain (`COOKIE_BASE_DOMAIN`), so production and
 * staging share one browser cookie jar, but each has its own Auth0 client and rejects the
 * other's tokens. With shared names, signing in to (or out of) one site replaced the other's
 * session. Production keeps the unsuffixed names; locked sites (staging) add `_staging`.
 */
export function authCookieNames(): { session: string; access: string; csrf: string; refresh: string } {
  const suffix = isLockedSiteAccess() ? '_staging' : '';
  return {
    session: `ft_session${suffix}`,
    /** HttpOnly API access token. */
    access: `ft_access_token${suffix}`,
    /** JS-readable double-submit token. */
    csrf: `ft_csrf${suffix}`,
    /** HttpOnly refresh token: silent re-authentication once the session cookie expires. */
    refresh: `ft_refresh${suffix}`,
  };
}

/** Staging (`SITE_ACCESS_MODE=locked`) — `/` is the login wall; newsroom lives at `/homepage`. */
export function isLockedSiteAccess(): boolean {
  return readOptionalEnv('SITE_ACCESS_MODE').trim().toLowerCase() !== 'public';
}

/**
 * ## Staging access policy (hard rule)
 *
 * **Production** (`SITE_ACCESS_MODE=public`): paths listed here are reachable without
 * Auth0 — anonymous readers can submit tips, subscribe to push, run diagnostics, etc.
 *
 * **Staging** (`SITE_ACCESS_MODE=locked`): **NOTHING** in this list is public.
 * `isPublicReaderPath()` always returns `false` when the site is locked. Every route
 * here must call `authorizeReaderApiRequest` (API) or `requireReaderPageSession` (page)
 * from `editorial-session.ts` so locked staging requires an Auth0 session first.
 *
 * **Never** add staging-only public exceptions. To test reader flows on staging,
 * sign in at `/` (`admin`, `editor`, or `staging-reader`), then open the route.
 *
 * **Not listed here** (separate rules):
 * - `/_emdash/*` — EmDash OAuth/MCP; own auth in middleware (`AUTH_BYPASS_RULES`)
 * - `/auth/*` — login wall must stay reachable on staging
 * - `/` — staging login wall (not a reader bypass)
 * - Editorial content (`/posts/*`, `/homepage`, EmDash pages) — gated by page handlers
 *
 * When adding a new production-public reader route, add it here **and** wire the handler
 * through the central helpers. See `web/docs/STAGING_ACCESS.md`.
 */
export const PUBLIC_READER_PATHS = [
  '/submit-a-tip',
  '/tip-source',
  '/explicit-content',
  '/api/story-tips',
  '/api/tip-source.json',
  '/api/version.json',
  '/api/deploy-provenance.json',
  '/api/push-subscriptions',
  '/api/notification-diagnostics',
  '/api/push-test-notification',
  '/api/recent-published-posts.json',
  '/manifest.webmanifest',
] as const;

export function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }

  return pathname;
}

export function isPublicReaderPath(pathname: string): boolean {
  if (isLockedSiteAccess()) {
    return false;
  }

  const normalized = normalizePathname(pathname);
  return PUBLIC_READER_PATHS.some((path) => normalized === path);
}

/** Editorial home URL: `/homepage` on locked staging, `/` on public production. */
export function getHomePath(): '/' | '/homepage' {
  return editorialHomePath(siteAccessFromMode(readOptionalEnv('SITE_ACCESS_MODE')));
}

export function getAuthConfig(): AuthConfig {
  return {
    domain: readEnv('AUTH0_DOMAIN'),
    clientId: readEnv('AUTH0_CLIENT_ID'),
    clientSecret: readEnv('AUTH0_CLIENT_SECRET'),
    apiAudience: readEnv('AUTH0_API_AUDIENCE'),
  };
}

export function makeState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getStateCookieName(): string {
  return STATE_COOKIE;
}

export function getNativeAppCookieName(): string {
  return NATIVE_APP_COOKIE;
}

export function getAuthFlowCookieName(): string {
  return AUTH_FLOW_COOKIE;
}

export function getReturnToCookieName(): string {
  return RETURN_TO_COOKIE;
}

export function isNativeAppContext(value: string | undefined): boolean {
  return value === '1';
}

export function isNativeAuthFlow(value: string | undefined): boolean {
  return value === 'native';
}

export function getAuthRedirectUri(origin: string, useNativeApp: boolean): string {
  return useNativeApp ? NATIVE_AUTH_CALLBACK_URL : `${origin}/auth/callback`;
}

export function getCookieDomainForHost(hostname: string): string | undefined {
  const normalized = hostname.trim().toLowerCase();
  const baseDomain = readOptionalEnv('COOKIE_BASE_DOMAIN').trim().toLowerCase().replace(/^\./, '');

  if (!normalized || normalized === 'localhost') {
    return undefined;
  }

  // Avoid setting Domain for IP/unknown hosts; host-only cookies are safer there.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(normalized)) {
    return undefined;
  }

  if (baseDomain && (normalized === baseDomain || normalized.endsWith(`.${baseDomain}`))) {
    return `.${baseDomain}`;
  }

  return undefined;
}

export function getCookieDeleteOptionsForHost(hostname: string): Array<{ path: '/'; domain?: string }> {
  const cookieDomain = getCookieDomainForHost(hostname);
  return cookieDomain ? [{ path: '/' }, { path: '/', domain: cookieDomain }] : [{ path: '/' }];
}

export async function exchangeCodeForTokens(params: {
  code: string;
  redirectUri: string;
  config: AuthConfig;
}): Promise<{ idToken: string; accessToken: string; refreshToken?: string }> {
  const { code, redirectUri, config } = params;
  const tokenEndpoint = `https://${config.domain}/oauth/token`;

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Auth0 token exchange failed: ${response.status} ${text}`);
  }

  const tokenResponse = (await response.json()) as {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
  };
  if (!tokenResponse.id_token) {
    throw new Error('Auth0 token exchange did not return id_token');
  }

  if (!tokenResponse.access_token) {
    throw new Error('Auth0 token exchange did not return access_token');
  }

  return {
    idToken: tokenResponse.id_token,
    accessToken: tokenResponse.access_token,
    // Only present when the authorize request included scope=offline_access (see login.ts).
    refreshToken: tokenResponse.refresh_token,
  };
}

/**
 * Silent re-authentication: exchange a stored `ft_refresh` cookie value for a fresh
 * ID/access token pair, without a full Auth0 `/authorize` redirect. Used by
 * `tryRefreshAuthCookies()` from editorial, admin, and `/signed-in` when the ID token
 * has expired. Rotation is enabled on the Auth0 application
 * (`enable_refresh_token_rotation`), so Auth0 normally returns a new `refresh_token`
 * on every use — callers must persist it back into `ft_refresh`.
 */
export async function exchangeRefreshTokenForTokens(params: {
  refreshToken: string;
  config: AuthConfig;
}): Promise<{ idToken: string; accessToken: string; refreshToken: string }> {
  const { refreshToken, config } = params;
  const tokenEndpoint = `https://${config.domain}/oauth/token`;

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
  });

  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Auth0 refresh_token exchange failed: ${response.status} ${text}`);
  }

  const tokenResponse = (await response.json()) as {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
  };

  if (!tokenResponse.id_token) {
    throw new Error('Auth0 refresh_token exchange did not return id_token');
  }

  if (!tokenResponse.access_token) {
    throw new Error('Auth0 refresh_token exchange did not return access_token');
  }

  return {
    idToken: tokenResponse.id_token,
    accessToken: tokenResponse.access_token,
    // Fall back to the presented token if Auth0 does not rotate it for some reason.
    refreshToken: tokenResponse.refresh_token ?? refreshToken,
  };
}

/**
 * When `ft_session` is missing, `verifyIdToken()` failed, or `accessTokenNeedsRefresh()`
 * is true, exchange `ft_refresh` and reissue the auth cookies. Returns the new
 * ID-token payload, or `null` if there is no refresh cookie, the exchange fails,
 * or `roleCheck` rejects the new token.
 */
export async function tryRefreshAuthCookies(params: {
  cookies: AstroCookies;
  hostname: string;
  requestId: string;
  logPrefix: string;
  roleCheck: (payload: JWTPayload) => boolean;
}): Promise<JWTPayload | null> {
  const refreshToken = params.cookies.get(authCookieNames().refresh)?.value;
  if (!refreshToken) {
    return null;
  }

  try {
    const config = getAuthConfig();
    // Share only an in-flight exchange. Do not reuse a settled result: a late
    // Set-Cookie of an older rotated token can overwrite a newer session, and
    // a cache hit can undo /auth/logout.
    const refreshed = await refreshTokenCoalescer.run(refreshToken, () =>
      exchangeRefreshTokenForTokens({ refreshToken, config }),
    );

    const writeDecision = await refreshTokenCoalescer.decideCookieWrite(
      refreshToken,
      refreshed.refreshToken,
    );
    if (writeDecision === 'logged-out') {
      // The browser logged out while this refresh was in flight (or another tab
      // replayed a token from a logged-out session). Do not sign it back in.
      console.info(`[${params.logPrefix}] silent refresh ignored: session logged out`, {
        requestId: params.requestId,
      });
      return null;
    }

    const payload = await verifyIdToken(refreshed.idToken, config);

    if (!params.roleCheck(payload)) {
      console.warn(`[${params.logPrefix}] refreshed token failed role check`, {
        requestId: params.requestId,
        roleDebug: getRoleClaimDebug(payload),
      });
      return null;
    }

    // Re-check after verification: logout or a newer rotation may have happened meanwhile.
    const finalDecision =
      writeDecision === 'write'
        ? await refreshTokenCoalescer.decideCookieWrite(refreshToken, refreshed.refreshToken)
        : writeDecision;
    if (finalDecision === 'logged-out') {
      console.info(`[${params.logPrefix}] silent refresh ignored: session logged out`, {
        requestId: params.requestId,
      });
      return null;
    }

    if (finalDecision === 'superseded') {
      // A later exchange in this isolate already rotated the token this result would
      // issue. Writing it would put an older ft_refresh back over the newer one.
      // The request itself is still authenticated by the refreshed ID token.
      console.info(`[${params.logPrefix}] silent refresh cookies skipped: refresh token superseded`, {
        requestId: params.requestId,
      });
      return payload;
    }

    setAuthCookies(params.cookies, {
      idToken: refreshed.idToken,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      // Keep the existing double-submit token so a silent refresh does not
      // invalidate an in-flight admin form. Mint only if none is present.
      csrfToken: params.cookies.get(authCookieNames().csrf)?.value || makeState(),
      cookieDomain: getCookieDomainForHost(params.hostname),
    });

    console.info(`[${params.logPrefix}] silently refreshed session via refresh_token`, {
      requestId: params.requestId,
    });

    return payload;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[${params.logPrefix}] refresh_token exchange failed`, {
      requestId: params.requestId,
      message,
    });
    return null;
  }
}

/**
 * Set the full set of HttpOnly/JS-readable auth cookies after login or a silent refresh.
 * `csrfToken`/`refreshToken` are optional so callers that only rotate a subset (none, today)
 * can still reuse this helper consistently with `callback.ts`.
 */
export function setAuthCookies(
  cookies: AstroCookies,
  params: {
    idToken: string;
    accessToken: string;
    refreshToken?: string;
    csrfToken?: string;
    cookieDomain?: string;
  },
): void {
  const { idToken, accessToken, refreshToken, csrfToken, cookieDomain } = params;
  const domainOption = cookieDomain ? { domain: cookieDomain } : {};

  cookies.set(authCookieNames().session, idToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
    ...domainOption,
  });

  cookies.set(authCookieNames().access, accessToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ACCESS_TOKEN_COOKIE_MAX_AGE_SECONDS,
    ...domainOption,
  });

  if (refreshToken) {
    cookies.set(authCookieNames().refresh, refreshToken, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: REFRESH_TOKEN_COOKIE_MAX_AGE_SECONDS,
      ...domainOption,
    });
  }

  if (csrfToken) {
    // JS-readable by design for double-submit CSRF protection on mutation requests.
    cookies.set(authCookieNames().csrf, csrfToken, {
      httpOnly: false,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
      ...domainOption,
    });
  }
}

/**
 * Clear every auth cookie (host-only and domain-scoped variants).
 * Use for login denial, logout, duplicate-cookie cleanup, and explicit sign-out.
 * Do **not** call this after a failed silent refresh: a concurrent request may
 * already have rotated `ft_refresh` and written a still-valid session.
 */
export function clearAuthCookies(
  cookies: AstroCookies,
  deleteOptionsList: Array<{ path: '/'; domain?: string }>,
): void {
  for (const deleteOptions of deleteOptionsList) {
    cookies.delete(authCookieNames().session, deleteOptions);
    cookies.delete(authCookieNames().access, deleteOptions);
    cookies.delete(authCookieNames().csrf, deleteOptions);
    cookies.delete(authCookieNames().refresh, deleteOptions);
  }
}

export async function verifyIdToken(idToken: string, config: AuthConfig): Promise<JWTPayload> {
  const { alg } = decodeProtectedHeader(idToken);

  const verifyOptions = {
    issuer: `https://${config.domain}/`,
    audience: config.clientId,
  };

  if (alg === 'HS256') {
    const sharedSecret = decodeAuth0ClientSecret(config.clientSecret);
    const { payload } = await jwtVerify(idToken, sharedSecret, {
      ...verifyOptions,
      algorithms: ['HS256'],
    });
    return payload;
  }

  const jwks = createRemoteJWKSet(new URL(`https://${config.domain}/.well-known/jwks.json`));
  const { payload } = await jwtVerify(idToken, jwks, {
    ...verifyOptions,
    algorithms: ['RS256'],
  });

  return payload;
}

function decodeAuth0ClientSecret(secret: string): Uint8Array {
  const normalized = secret.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const decoded = atob(padded);
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

export function hasAdminRole(payload: JWTPayload): boolean {
  return hasAdminRoleInClaims(payload, getRoleClaims());
}

export function hasStagingReaderRole(payload: JWTPayload): boolean {
  return hasStagingReaderRoleInClaims(payload, getRoleClaims());
}

/**
 * `admin` or `editor` — EmDash CMS and editorial chrome. Not `staging-reader`.
 */
export function hasEditorialRole(payload: JWTPayload): boolean {
  return hasEditorialRoleInClaims(payload, getRoleClaims());
}

/**
 * Locked staging content pages: `admin`, `editor`, or `staging-reader`.
 * Production does not use this for anonymous newsroom reads.
 */
export function hasLockedSiteContentRole(payload: JWTPayload): boolean {
  return hasLockedSiteContentRoleInClaims(payload, getRoleClaims());
}

/**
 * Roles that may complete Auth0 login.
 * Production (`public`): `admin` | `editor` only — `staging-reader` is denied.
 * Locked staging: also `staging-reader`.
 */
export function hasStaffLoginRole(
  payload: JWTPayload,
  siteAccess: 'locked' | 'public' = isLockedSiteAccess() ? 'locked' : 'public',
): boolean {
  return hasStaffLoginRoleInClaims(payload, getRoleClaims(), siteAccess);
}

/**
 * Staging-reader must not use EmDash admin. Staff (`admin`/`editor`) still can,
 * including via EmDash magic link when there is no site session.
 */
export function shouldDenyEmDashAdminForSiteSession(payload: JWTPayload): boolean {
  return shouldDenyEmDashAdminForSiteSessionInClaims(payload, getRoleClaims());
}

export function getPostLoginPath(_payload: JWTPayload): '/' | '/homepage' {
  return getHomePath();
}

/** Prefer the `?next=` path stored in `ft_return_to` during login; fall back to editorial home. */
export function resolvePostLoginRedirect(
  returnToCookie: string | null | undefined,
  payload: JWTPayload,
): string {
  return sanitizeReturnToPath(returnToCookie) ?? getPostLoginPath(payload);
}

/** Goes into Workers Logs: role claims only, never anything that identifies the person. */
export function getRoleClaimDebug(payload: JWTPayload): Record<string, unknown> {
  const roleClaims = getRoleClaims();
  const roleClaimValues: Record<string, unknown> = {};
  for (const claim of roleClaims) {
    roleClaimValues[claim] = payload[claim] ?? null;
  }

  const availableRoleLikeClaims = Object.keys(payload).filter((k) =>
    k.toLowerCase().endsWith('/roles') || k.toLowerCase() === 'roles',
  );

  return {
    configuredRoleClaims: roleClaims,
    roleClaimValues,
    availableRoleLikeClaims,
  };
}

/** For logs: a return-to path without its query string, which can hold codes or search terms. */
export function pathWithoutQuery(path: string | null): string | null {
  return path === null ? null : path.split(/[?#]/, 1)[0];
}

export function getDisplayName(payload: JWTPayload): string {
  const candidate = payload.name ?? payload.email ?? payload.sub ?? 'Authenticated User';
  return String(candidate);
}
