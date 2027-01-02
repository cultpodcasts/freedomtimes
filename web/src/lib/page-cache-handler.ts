/**
 * Anonymous reader page cache — request handler with injected dependencies.
 *
 * No `cloudflare:workers` import: src/emdash-outer-middleware.ts wires the
 * Workers Cache API, the KV epoch reader, env, waitUntil and page-view
 * analytics in; scripts/test-page-cache-handler.mts drives it with fakes.
 * Policy (what may be cached) lives in page-cache-policy.ts.
 */
import {
  decidePageCacheRequest,
  hasOnlyNonSessionCookies,
  isCompleteStorableBody,
  isSilentBypass,
  isStorableResponse,
  PAGE_CACHE_MAX_STORE_BYTES,
  pageCacheKeyUrl,
  pageCacheTtlSeconds,
  type PageCacheEnv,
} from './page-cache-policy';

/** Original Cache-Control of a stored page (the stored copy carries the edge TTL). */
export const ORIG_CACHE_CONTROL_HEADER = 'x-ft-orig-cache-control';

export type PageCacheStore = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

export type PageCacheDeps = {
  env: PageCacheEnv;
  /** `caches.default`, or null when unavailable. */
  cache: PageCacheStore | null;
  /** Current epoch, or null when KV is unavailable (cache then bypasses). */
  readEpoch: () => Promise<string | null>;
  /** `waitUntil` for the background cache.put. */
  waitUntil: (promise: Promise<unknown>) => void;
  /** Analytics for hits (the inner middleware that normally records is skipped). */
  recordPageView: (request: Request, response: Response) => void;
  now?: () => number;
};

export type PageCacheCall = {
  request: Request;
  url: URL;
  next: () => Promise<Response>;
  /** Astro attaches `context.cookies` Set-Cookie only after the chain; check it directly. */
  hasPendingCookies: () => boolean;
};

function withCacheHeader(response: Response, state: string): Response {
  const headers = new Headers(response.headers);
  headers.set('x-ft-cache', state);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Reads the cache copy to the end and stores it only when the body is complete (#123). The client
 * copy still streams; a render that fails after the 200 headers errors (or cuts off) both tee
 * branches, so that body is dropped here instead of being served from cache for the whole TTL.
 * The copy is capped at PAGE_CACHE_MAX_STORE_BYTES: past it the cache branch is
 * cancelled, which does not affect the client branch, and nothing is stored.
 */
async function storeIfComplete(
  cache: PageCacheStore,
  key: Request,
  body: ReadableStream<Uint8Array> | null,
  headers: Headers,
  pathname: string,
): Promise<void> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (body) {
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > PAGE_CACHE_MAX_STORE_BYTES) {
          console.warn('[ft-page-cache] body too large; not stored', JSON.stringify({ pathname, maxBytes: PAGE_CACHE_MAX_STORE_BYTES }));
          await reader.cancel().catch(() => undefined);
          return;
        }
        chunks.push(value);
      }
    } catch (error) {
      console.warn('[ft-page-cache] body stream failed; not stored', JSON.stringify({ pathname }), error);
      return;
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  chunks.length = 0;
  if (!isCompleteStorableBody(headers.get('content-type'), bytes)) {
    console.warn('[ft-page-cache] empty or incomplete body; not stored', JSON.stringify({ pathname, bytes: bytes.byteLength }));
    return;
  }
  try {
    await cache.put(key, new Response(bytes, { status: 200, headers }));
  } catch (error) {
    console.warn('[ft-page-cache] put failed', error);
  }
}

/**
 * Signed-in / credentialed reader HTML must not be shared at the edge (#187).
 * Cache API already bypasses on session cookies; Workers Caching would still store
 * the response unless it is `private` / `no-store` / `no-cache`. Never set
 * `Vary: Cookie` (bot-management churn).
 */
export function ensurePrivateCacheControl(response: Response): Response {
  const cc = (response.headers.get('cache-control') ?? '').toLowerCase();
  if (/(^|[\s,])(private|no-store|no-cache)([\s,=]|$)/.test(cc)) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Returns a Response on a hit; otherwise calls `next()` and stores an eligible
 * 200 whose body turns out complete (storeIfComplete). Reader-candidate
 * bypasses are labelled `x-ft-cache: BYPASS-<reason>`; anonymous /
 * non-credentialed disabled / method / path bypasses return `next()` untouched.
 * Credentialed requests still get `ensurePrivateCacheControl` on those silent
 * bypasses (#187).
 */
export async function handlePageCache(deps: PageCacheDeps, call: PageCacheCall): Promise<Response> {
  const { request, url, next } = call;
  const now = deps.now ?? (() => performance.now());
  const decision = decidePageCacheRequest(deps.env, {
    method: request.method,
    pathname: url.pathname,
    search: url.search,
    cookie: request.headers.get('cookie'),
    authorization: request.headers.get('authorization'),
    userAgent: request.headers.get('user-agent'),
  });
  if (!decision.cacheable) {
    const response = await next();
    // Personalized HTML (session cookie or Authorization) must be private even when the
    // page cache is disabled (staging PAGE_CACHE=off) — otherwise Workers Caching could
    // store this credentialed response as a shareable public edge object. Does not by
    // itself stop an anonymous public HIT from being served to Cookie requests. #187
    const credentialed =
      Boolean(request.headers.get('authorization'))
      || !hasOnlyNonSessionCookies(request.headers.get('cookie'));
    const gated = credentialed ? ensurePrivateCacheControl(response) : response;
    if (isSilentBypass(decision.reason)) return gated;
    return withCacheHeader(gated, `BYPASS-${decision.reason}`);
  }

  const cache = deps.cache;
  const lookupStart = now();
  let epoch: string | null = null;
  if (cache) {
    try {
      epoch = await deps.readEpoch();
    } catch (error) {
      console.warn('[ft-page-cache] epoch read failed', error);
    }
  }
  if (!cache || epoch === null) {
    return withCacheHeader(await next(), 'BYPASS-unavailable');
  }
  const key = new Request(pageCacheKeyUrl(url.origin, epoch, decision.keyPath), { method: 'GET' });

  let hit: Response | undefined;
  try {
    hit = await cache.match(key);
  } catch (error) {
    console.warn('[ft-page-cache] match failed', error);
  }
  if (hit) {
    const lookupMs = (now() - lookupStart).toFixed(1);
    const headers = new Headers(hit.headers);
    const original = headers.get(ORIG_CACHE_CONTROL_HEADER);
    headers.delete(ORIG_CACHE_CONTROL_HEADER);
    if (original) {
      headers.set('cache-control', original);
    } else {
      headers.delete('cache-control');
    }
    headers.set('x-ft-cache', 'HIT');
    headers.set('server-timing', `ftcache;desc="HIT";dur=${lookupMs}`);
    const response = new Response(request.method === 'HEAD' ? null : hit.body, { status: 200, headers });
    deps.recordPageView(request, response);
    return response;
  }

  const response = await next();
  if (request.method !== 'GET' || call.hasPendingCookies() || !isStorableResponse(response)) {
    return withCacheHeader(response, response.status === 200 ? 'BYPASS-response' : `BYPASS-${response.status}`);
  }

  const ttl = pageCacheTtlSeconds(deps.env);
  const [forClient, forCache] = response.body ? response.body.tee() : [null, null];
  const storeHeaders = new Headers(response.headers);
  const original = storeHeaders.get('cache-control');
  if (original) {
    storeHeaders.set(ORIG_CACHE_CONTROL_HEADER, original);
  }
  storeHeaders.set('cache-control', `public, max-age=${ttl}`);
  storeHeaders.delete('server-timing');
  deps.waitUntil(storeIfComplete(cache, key, forCache, storeHeaders, url.pathname));

  const clientHeaders = new Headers(response.headers);
  clientHeaders.set('x-ft-cache', 'MISS');
  return new Response(forClient, { status: response.status, statusText: response.statusText, headers: clientHeaders });
}
