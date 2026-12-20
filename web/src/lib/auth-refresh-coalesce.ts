/**
 * In-isolate coalescing for Auth0 rotating refresh tokens.
 *
 * Concurrent requests (admin HTML + `/api/admin/*`, two tabs, a retry) often present
 * the same `ft_refresh` value. Rotation invalidates that value on first use, so a
 * second Auth0 exchange can fail and — if the loser clears cookies — sign the user
 * out. Share one in-flight exchange per presented token, then reuse the successful
 * result for a short TTL so a late request in the same isolate never replays the
 * rotated token.
 *
 * Cross-isolate races still need Auth0 `refresh_token.leeway` (Terraform).
 */

export const REFRESH_COALESCE_TTL_MS = 60_000;

type CacheEntry<T> = {
  value: T;
  expiresAtMs: number;
};

export type RefreshCoalescer<T> = {
  run: (key: string, factory: () => Promise<T>, nowMs?: number) => Promise<T>;
  reset: () => void;
};

export function createRefreshCoalescer<T>(ttlMs: number = REFRESH_COALESCE_TTL_MS): RefreshCoalescer<T> {
  const inflight = new Map<string, Promise<T>>();
  const recent = new Map<string, CacheEntry<T>>();

  function prune(nowMs: number): void {
    for (const [key, entry] of recent) {
      if (entry.expiresAtMs <= nowMs) {
        recent.delete(key);
      }
    }
  }

  return {
    async run(key: string, factory: () => Promise<T>, nowMs: number = Date.now()): Promise<T> {
      prune(nowMs);

      const cached = recent.get(key);
      if (cached && cached.expiresAtMs > nowMs) {
        return cached.value;
      }

      const existing = inflight.get(key);
      if (existing) {
        return existing;
      }

      const pending = factory()
        .then((value) => {
          recent.set(key, { value, expiresAtMs: nowMs + ttlMs });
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

    reset(): void {
      inflight.clear();
      recent.clear();
    },
  };
}

export type RefreshTokenExchangeResult = {
  idToken: string;
  accessToken: string;
  refreshToken: string;
};

/** Process-wide coalescer used by `tryRefreshAuthCookies()`. */
export const refreshTokenCoalescer = createRefreshCoalescer<RefreshTokenExchangeResult>();
