/**
 * Open-redirect guard and post-login `?next=` helpers.
 * Kept free of `cloudflare:workers` so Node tests can import the real functions.
 */

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

/**
 * Validate a post-login redirect target (`?next=`) before it round-trips through a cookie.
 * Only same-site, path-absolute URLs are allowed — this is the standard open-redirect guard
 * for OAuth `returnTo`/`next` params. Rejects protocol-relative (`//host/...`), absolute
 * (`https://...`), backslash-smuggled, control-character, and `/auth/*` paths (would
 * otherwise loop back into the login flow itself). Query strings are preserved.
 */
export function sanitizeReturnToPath(candidate: string | null | undefined): string | null {
  if (!candidate) {
    return null;
  }

  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }

  if (CONTROL_CHARS.test(trimmed)) {
    return null;
  }

  if (trimmed === '/auth' || trimmed.startsWith('/auth/')) {
    return null;
  }

  return trimmed;
}

/**
 * Build the `?next=` value for a gated page: `pathname + search`, sanitized.
 * Falls back when the request URL itself is not a safe return target.
 */
export function loginNextPathFromUrl(
  url: { pathname: string; search?: string },
  fallback = '/',
): string {
  const search = url.search ?? '';
  const normalizedSearch = search === '' || search.startsWith('?') ? search : `?${search}`;
  return (
    sanitizeReturnToPath(`${url.pathname}${normalizedSearch}`)
    ?? sanitizeReturnToPath(fallback)
    ?? '/'
  );
}

/** `/auth/login?next=` for a sanitized same-site path (query string included). */
export function authLoginPathForNext(nextPath: string): string {
  const next = sanitizeReturnToPath(nextPath) ?? '/';
  return `/auth/login?next=${encodeURIComponent(next)}`;
}
