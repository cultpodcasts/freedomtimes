/**
 * In-isolate coalescing for Auth0 rotating refresh tokens.
 *
 * Concurrent requests (admin HTML + `/api/admin/*`, two tabs, a retry) often present
 * the same `ft_refresh` value. Rotation invalidates that value on first use, so a
 * second Auth0 exchange can fail and — if the loser clears cookies — sign the user
 * out. Share one in-flight exchange per presented token.
 *
 * Completed results are deliberately NOT reused. A 60s reuse window let a slow
 * response that presented an already-rotated token write the older rotated token back
 * over a newer one (and could re-issue a session after logout). Instead, the coalescer
 * remembers — by SHA-256 digest, never the raw secret — which refresh tokens this
 * isolate has rotated away, and `decideCookieWrite()` tells `tryRefreshAuthCookies()`
 * not to write cookies when the refresh token it would issue has itself been rotated
 * again since (a newer session exists), or when the presented or issued token belongs
 * to a session that has since logged out.
 *
 * Cross-isolate races still need Auth0 `refresh_token.leeway` (Terraform).
 */

/** How long rotation / logout bookkeeping is kept (covers slow responses and tabs). */
export const REFRESH_ROTATION_MEMORY_TTL_MS = 10 * 60_000;

/** Upper bound on remembered entries per map. */
export const REFRESH_ROTATION_MEMORY_MAX_ENTRIES = 1_000;

export type RefreshTokenExchangeResult = {
  idToken: string;
  accessToken: string;
  refreshToken: string;
};

export type RefreshCookieWriteDecision =
  /** Safe to write the refreshed cookies. */
  | 'write'
  /** The issued refresh token was itself rotated again by a later exchange. */
  | 'superseded'
  /** The presented or issued refresh token belongs to a logged-out session. */
  | 'logged-out';

export type RefreshCoalescer = {
  run: (refreshToken: string, factory: () => Promise<RefreshTokenExchangeResult>) => Promise<RefreshTokenExchangeResult>;
  /** Record a logout for `refreshToken` (and tokens linked to it by rotation in this isolate). */
  markLoggedOut: (refreshToken: string, nowMs?: number) => Promise<void>;
  decideCookieWrite: (
    presentedToken: string,
    issuedToken: string,
    nowMs?: number,
  ) => Promise<RefreshCookieWriteDecision>;
  /** Entry counts, for tests and diagnostics. */
  sizes: () => { inflight: number; rotations: number; loggedOut: number };
  reset: () => void;
};

/** SHA-256 hex digest so maps are not keyed by the raw refresh secret. */
export async function digestRefreshTokenKey(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One node per refresh-token digest seen in a rotation, linking the chain both ways. */
type RotationNode = {
  /** Digest of the token issued in exchange for this one, if it was rotated. */
  next?: string;
  /** Digest of the token that was exchanged for this one, if known. */
  prev?: string;
  expiresAtMs: number;
};

export function createRefreshCoalescer(options: {
  memoryTtlMs?: number;
  maxEntries?: number;
} = {}): RefreshCoalescer {
  const memoryTtlMs = options.memoryTtlMs ?? REFRESH_ROTATION_MEMORY_TTL_MS;
  const maxEntries = options.maxEntries ?? REFRESH_ROTATION_MEMORY_MAX_ENTRIES;

  const inflight = new Map<string, Promise<RefreshTokenExchangeResult>>();
  const rotations = new Map<string, RotationNode>();
  const loggedOut = new Map<string, number>();

  function pruneMap<V>(map: Map<string, V>, expiry: (value: V) => number, nowMs: number): void {
    for (const [key, value] of map) {
      if (expiry(value) <= nowMs) {
        map.delete(key);
      }
    }
    // Maps iterate in insertion order, so the first keys are the oldest.
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      map.delete(oldest);
    }
  }

  function prune(nowMs: number): void {
    pruneMap(rotations, (node) => node.expiresAtMs, nowMs);
    pruneMap(loggedOut, (expiresAtMs) => expiresAtMs, nowMs);
  }

  function isLoggedOutDigest(digest: string, nowMs: number): boolean {
    const expiresAtMs = loggedOut.get(digest);
    return expiresAtMs !== undefined && expiresAtMs > nowMs;
  }

  function touchNode(digest: string, nowMs: number): RotationNode {
    const existing = rotations.get(digest);
    const node: RotationNode = existing ?? { expiresAtMs: nowMs + memoryTtlMs };
    node.expiresAtMs = nowMs + memoryTtlMs;
    // Re-insert so insertion order tracks recency for the size cap.
    rotations.delete(digest);
    rotations.set(digest, node);
    return node;
  }

  function rememberRotation(presented: string, issued: string, nowMs: number): void {
    touchNode(presented, nowMs).next = issued;
    touchNode(issued, nowMs).prev = presented;
    prune(nowMs);
  }

  /** All digests linked to `start` through rotation, forwards and backwards. */
  function linkedDigests(start: string): Set<string> {
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const node = rotations.get(queue.shift()!);
      for (const neighbour of [node?.next, node?.prev]) {
        if (neighbour && !seen.has(neighbour)) {
          seen.add(neighbour);
          queue.push(neighbour);
        }
      }
    }
    return seen;
  }

  return {
    async run(refreshToken, factory) {
      const key = await digestRefreshTokenKey(refreshToken);

      const existing = inflight.get(key);
      if (existing) {
        return existing;
      }

      const pending = factory()
        .then(async (value) => {
          if (value.refreshToken && value.refreshToken !== refreshToken) {
            const issued = await digestRefreshTokenKey(value.refreshToken);
            const nowMs = Date.now();
            rememberRotation(key, issued, nowMs);
            // Logout raced with this exchange: the presented token was logged out
            // before the rotation was recorded, so the issued token is logged out too.
            if (isLoggedOutDigest(key, nowMs)) {
              loggedOut.set(issued, nowMs + memoryTtlMs);
            }
          }
          return value;
        })
        .finally(() => {
          if (inflight.get(key) === pending) {
            inflight.delete(key);
          }
        });

      inflight.set(key, pending);
      return pending;
    },

    async markLoggedOut(refreshToken, nowMs = Date.now()) {
      const key = await digestRefreshTokenKey(refreshToken);
      prune(nowMs);
      for (const digest of linkedDigests(key)) {
        loggedOut.delete(digest);
        loggedOut.set(digest, nowMs + memoryTtlMs);
      }
      prune(nowMs);
    },

    async decideCookieWrite(presentedToken, issuedToken, nowMs = Date.now()) {
      const presented = await digestRefreshTokenKey(presentedToken);
      const issued = await digestRefreshTokenKey(issuedToken);
      prune(nowMs);

      for (const digest of new Set([...linkedDigests(presented), ...linkedDigests(issued)])) {
        if (isLoggedOutDigest(digest, nowMs)) {
          return 'logged-out';
        }
      }

      if (rotations.get(issued)?.next) {
        return 'superseded';
      }

      return 'write';
    },

    sizes() {
      return { inflight: inflight.size, rotations: rotations.size, loggedOut: loggedOut.size };
    },

    reset() {
      inflight.clear();
      rotations.clear();
      loggedOut.clear();
    },
  };
}

/** Process-wide coalescer used by `tryRefreshAuthCookies()` and `/auth/logout`. */
export const refreshTokenCoalescer = createRefreshCoalescer();
