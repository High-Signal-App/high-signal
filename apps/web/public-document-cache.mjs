import {
  cacheKeyForRequest,
  clientCacheControlForRequest,
  edgeCacheStatus,
  isCacheableDocumentRequest,
} from './worker-cache-policy.mjs';

export async function lookupPublicDocument(request, cache, buildId) {
  if (!isCacheableDocumentRequest(request)) return { kind: 'ineligible' };
  const key = cacheKeyForRequest(request, buildId);
  const cached = await cache.match(key);
  if (!cached) return { kind: 'miss', request, key };
  const response = new Response(cached.body, cached);
  response.headers.set('Cache-Control', clientCacheControlForRequest(request));
  response.headers.set('x-edge-cache', edgeCacheStatus(request, 'HIT'));
  return { kind: 'hit', response };
}
