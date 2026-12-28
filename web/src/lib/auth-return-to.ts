/**
 * Open-redirect guard and post-login `?next=` helpers.
 * Kept free of `cloudflare:workers` so Node tests can import the real functions.
 */

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const RETURN_TO_BASE = 'https://ft.invalid';

function splitPathAndSearch(value: string): { path: string; search: string } {
  const hashIndex = value.indexOf('#');
  const withoutHash = hashIndex === -1 ? value : value.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf('?');
  if (queryIndex === -1) {
    return { path: withoutHash, search: '' };
  }
  return { path: withoutHash.slice(0, queryIndex), search: withoutHash.slice(queryIndex) };
}

function decodePath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

function isAuthLoopPath(pathname: string): boolean {
  return pathname === '/auth' || pathname.startsWith('/auth/');
}

/**
 * Validate a post-login redirect target (`?next=`) before it round-trips through a cookie.
 * Only same-site, path-absolute URLs are allowed — this is the standard open-redirect guard
 * for OAuth `returnTo`/`next` params. Rejects protocol-relative (`//host/...`), absolute
 * (`https://...`), backslash-smuggled, control-character, encoded separators, and `/auth`
 * paths (including `/auth?…` / `/auth#…`). Dot-segments are normalised. Query strings
 * are preserved.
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

  const { path, search } = splitPathAndSearch(trimmed);
  const decodedPath = decodePath(path);
  if (!decodedPath || !decodedPath.startsWith('/') || decodedPath.startsWith('//')) {
    return null;
  }
  if (decodedPath.includes('\\') || decodedPath.includes('//') || CONTROL_CHARS.test(decodedPath)) {
    return null;
  }

  let resolved: URL;
  try {
    resolved = new URL(`${path}${search}`, RETURN_TO_BASE);
  } catch {
    return null;
  }

  if (resolved.origin !== RETURN_TO_BASE) {
    return null;
  }
  if (!resolved.pathname.startsWith('/') || resolved.pathname.startsWith('//')) {
    return null;
  }
  if (isAuthLoopPath(resolved.pathname) || isAuthLoopPath(decodedPath)) {
    return null;
  }

  return `${resolved.pathname}${resolved.search}`;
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

/**
 * Locked staging's wall, remembering the page asked for so sign-in can return to it.
 * `/` and `/homepage` are where sign-in lands anyway, so they add nothing.
 */
export function loginWallPathForUrl(url: { pathname: string; search?: string }): string {
  const next = loginNextPathFromUrl(url);
  return next === '/' || next === '/homepage' ? '/' : `/?next=${encodeURIComponent(next)}`;
}

/** `/auth/login?next=` for a sanitized same-site path (query string included). */
export function authLoginPathForNext(nextPath: string): string {
  const next = sanitizeReturnToPath(nextPath) ?? '/';
  return `/auth/login?next=${encodeURIComponent(next)}`;
}
