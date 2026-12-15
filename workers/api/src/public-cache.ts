import { convergenceOptions } from './lib/convergence-options';

const PUBLIC_CACHE_CONTROL = 'public, max-age=60, s-maxage=300';
const PRIVATE_CACHE_CONTROL = 'private, no-store';
const RETAINED_RECORD_CACHE_PARAM = '__hs_retained_record_cache';
const RETAINED_RECORD_CACHE_EPOCH = 'retained-record-v3';
const PROOF_CACHE_PARAM = '__hs_proof_cache';
const PROOF_CACHE_EPOCH = 'retained-origin-v2';

type PublicApiCache = Pick<Cache, 'match' | 'put'>;

type PublicApiCacheOptions = {
  cache?: PublicApiCache | null;
  waitUntil?: (promise: Promise<unknown>) => void;
};

// Autonomous search/index clients only. User-initiated assistants, feed
// readers, previews, monitoring and publisher jobs also call this public API.
const indexAgents =
  /\b(?:Googlebot|GoogleOther|bingbot|DuckDuckBot|Baiduspider|YandexBot|Applebot|PetalBot|OAI-SearchBot|GPTBot|ClaudeBot|Claude-SearchBot|PerplexityBot|CCBot|Amazonbot|meta-externalagent)\b/i;
const indexCategories = new Set(['Search Engine Crawler', 'AI Search', 'AI Crawler']);

export function publicApiCrawlerResponse(request: Request): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const { pathname } = new URL(request.url);
  if (pathname === '/robots.txt') {
    return new Response(request.method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n', {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }
  const category = request.cf?.['verifiedBotCategory'];
  const indexer =
    typeof category === 'string' && category
      ? indexCategories.has(category)
      : indexAgents.test(request.headers.get('user-agent') ?? '');
  if (
    !indexer ||
    pathname === '/health' ||
    pathname === '/mcp' ||
    pathname === '/mcp/server-card' ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/')
  )
    return null;
  return new Response(null, {
    status: 403,
    headers: { 'Cache-Control': 'private, no-store', 'x-high-signal-guard': 'api-index-crawler' },
  });
}

export function requestsCacheBypass(request: Request) {
  const directive = request.headers.get('cache-control')?.toLowerCase() ?? '';
  return directive.includes('no-cache') || directive.includes('no-store');
}

export function isPublicCacheRequest(request: Request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (request.headers.has('authorization') || request.headers.has('cookie')) return false;
  if (requestsCacheBypass(request)) return false;

  const url = new URL(request.url);
  if (
    (url.pathname === '/brief/daily' ||
      url.pathname === '/data/sources' ||
      /^\/data\/sources\/[^/]+$/.test(url.pathname)) &&
    url.searchParams.get('timing') === '1'
  ) {
    return false;
  }
  const path = url.pathname;
  return path !== '/health' && path !== '/admin' && !path.startsWith('/admin/');
}

function cacheKey(request: Request) {
  const url = new URL(request.url);
  if (url.pathname === '/convergence' || url.pathname === '/convergence/') {
    const { hours, minSources, limit } = convergenceOptions(url.searchParams);
    url.search = new URLSearchParams({
      hours: String(hours),
      min_sources: String(minSources),
      limit: String(limit),
    }).toString();
  }
  if (/^\/(brief\/daily|data\/daily|signals(?:\/.*)?|claims(?:\/.*)?)$/.test(url.pathname)) {
    // Recheck retained provenance instead of serving pre-fix proof credit.
    url.searchParams.set(PROOF_CACHE_PARAM, PROOF_CACHE_EPOCH);
  }
  if (/^\/data\/records\/[^/]+$/.test(url.pathname)) {
    // Bypass receipts cached before per-record source-document repair. Keep
    // this internal namespace out of the original request passed to the route.
    url.searchParams.set(RETAINED_RECORD_CACHE_PARAM, RETAINED_RECORD_CACHE_EPOCH);
  }
  return new Request(url, { method: 'GET' });
}

function withCacheStatus(response: Response, status: 'HIT' | 'MISS') {
  const headers = new Headers(response.headers);
  headers.set('x-edge-cache', `API-${status}`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function privateResponse(response: Response) {
  const current = response.headers.get('cache-control')?.toLowerCase() ?? '';
  if (current.includes('private') || current.includes('no-store')) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', PRIVATE_CACHE_CONTROL);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function cacheableResponse(response: Response, head = false) {
  if (response.status !== 200 || response.headers.has('set-cookie')) return null;
  const headers = new Headers(response.headers);
  const responsePolicy = headers.get('cache-control')?.toLowerCase() ?? '';
  if (responsePolicy.includes('private') || responsePolicy.includes('no-store')) return null;
  if (!headers.has('cache-control')) headers.set('Cache-Control', PUBLIC_CACHE_CONTROL);
  return new Response(head ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Cache anonymous successful API reads in Cloudflare's data-center-local cache.
 * This avoids repeating D1 and upstream work while keeping admin, authenticated,
 * mutation, health, and error responses out of shared storage.
 */
export async function handlePublicApiCache(
  request: Request,
  next: () => Promise<Response>,
  options: PublicApiCacheOptions = {}
) {
  if (!isPublicCacheRequest(request)) {
    return privateResponse(await next());
  }

  if (request.method === 'HEAD') {
    const cached = await options.cache?.match(cacheKey(request));
    if (cached) {
      const head = cacheableResponse(cached, true);
      if (head) return withCacheStatus(head, 'HIT');
    }
    const response = await next();
    return cacheableResponse(response, true) ?? privateResponse(response);
  }

  if (!options.cache) return privateResponse(await next());

  const key = cacheKey(request);
  const cached = await options.cache.match(key);
  if (cached) return withCacheStatus(cached, 'HIT');

  const response = await next();
  const cacheable = cacheableResponse(response);
  if (!cacheable) return privateResponse(response);
  const storedHeaders = new Headers(cacheable.headers);
  storedHeaders.delete('server-timing');
  const storedResponse = new Response(cacheable.clone().body, {
    status: cacheable.status,
    statusText: cacheable.statusText,
    headers: storedHeaders,
  });
  const write = Promise.resolve(options.cache.put(key, storedResponse)).catch((error) => {
    console.error('[cache] public API write failed', error);
  });
  if (options.waitUntil) options.waitUntil(write);
  else await write;

  return withCacheStatus(cacheable, 'MISS');
}

export const publicApiCachePolicy = {
  public: PUBLIC_CACHE_CONTROL,
  private: PRIVATE_CACHE_CONTROL,
} as const;
