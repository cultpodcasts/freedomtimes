/**
 * In-isolate coalescing for Auth0 rotating refresh tokens.
 *
 * Concurrent requests (admin HTML + `/api/admin/*`, two tabs, a retry) often present
 * the same `ft_refresh` value. Rotation invalidates that value on first use, so a
 * second Auth0 exchange can fail. Share one **in-flight** exchange per presented
 * token so overlapping callers reuse that single result.
 *
 * Do **not** reuse a completed exchange after it settles. A late `Set-Cookie` of
 * an older rotated refresh token can overwrite a newer one, and a cached result
 * can sign the browser back in after `/auth/logout`.
 *
 * Cross-isolate races still need Auth0 `refresh_token.leeway` (Terraform).
 */

export const REFRESH_COALESCE_MAX_INFLIGHT = 256;

export type RefreshCoalescer<T> = {
  run: (key: string, factory: () => Promise<T>) => Promise<T>;
  reset: () => void;
  inflightCount: () => number;
};

/** SHA-256 hex digest so the in-flight map is not keyed by the raw refresh secret. */
export async function digestRefreshTokenKey(refreshToken: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(refreshToken));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createRefreshCoalescer<T>(
  maxInflight: number = REFRESH_COALESCE_MAX_INFLIGHT,
): RefreshCoalescer<T> {
  const inflight = new Map<string, Promise<T>>();

  return {
    async run(key: string, factory: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key);
      if (existing) {
        return existing;
      }

      // Bound memory if a burst of distinct tokens arrives; skip sharing rather than fail refresh.
      if (inflight.size >= maxInflight) {
        return factory();
      }

      const pending = factory().finally(() => {
        if (inflight.get(key) === pending) {
          inflight.delete(key);
        }
      });

      inflight.set(key, pending);
      return pending;
    },

    reset(): void {
      inflight.clear();
    },

    inflightCount(): number {
      return inflight.size;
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
