import { loadPublishedBriefMarkdown } from './reader-artifacts.mjs';
import { READER_BUILD } from './.open-next/reader-build.mjs';
import { handleSourceDiscovery } from './source-discovery.mjs';
// worker.mjs — wraps OpenNext with guarded public HTML and agent-surface caching.

import openNext from './.open-next/worker.js';
import { CACHE_BUILD_ID } from './.open-next/cache-build-id.mjs';
import { guardPublicRequest } from './abuse-guard.mjs';
import { withTiming } from './timing.mjs';
import {
  agentDiscoveryLinkHeader,
  handleAgentEdge,
  handleCachedCrawlerMarkdown,
  handleCachedRenderedMarkdown,
  RATE_LIMIT_HEADERS,
  wantsMarkdown,
} from './agent-edge.mjs';
import {
  cacheControlForRequest,
  cacheKeyForRequest,
  clientCacheControlForRequest,
  edgeCacheStatus,
  hasAuthCookie,
  isCacheableDocumentRequest,
  isCacheableDocumentResponse,
  qualifyPublicQueryResponse,
} from './worker-cache-policy.mjs';
import { isPublicHtmlPath, normalizePublicPath } from './public-route-registry.mjs';
import { createCacheSummary } from './cache-summary.mjs';
import { observeWebRequest } from './app-health.mjs';

export {
  DOQueueHandler,
  DOShardedTagCache,
  BucketCachePurge,
} from './.open-next/worker.js';

const PRIVATE_ASSET_PREFIX = '/_private/';

/**
 * Post-process OpenNext responses for agent-friendliness:
 * - Unknown /api/* paths get JSON error bodies instead of HTML 404s.
 * - 404 responses with Accept: text/markdown get a markdown body.
 * - 200 HTML responses for public pages with markdown alternates get Vary: Accept.
 */
function postProcessResponse(request, url, response) {
  const pathname = url.pathname;
  const normalizedPath = normalizePublicPath(pathname);
  if (normalizedPath === '/' && request.headers.get('rsc') === '1') {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  // JSON error for unknown /api/* paths
  if (pathname.startsWith('/api/') && response.status === 404) {
    return new Response(
      JSON.stringify({
        error: 'not_found',
        message: `No API endpoint exists at ${pathname}.`,
        path: pathname,
        docs: `${url.origin}/api/ai`,
      }) + '\n',
      {
        status: 404,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...RATE_LIMIT_HEADERS,
        },
      }
    );
  }

  // Agent-friendly 404 with markdown body
  if (response.status === 404 && wantsMarkdown(request)) {
    return new Response(
      `# Not found\n\nThe page at \`${pathname}\` does not exist on High Signal.\n\n## Available surfaces\n\n- [Agent catalog](${url.origin}/api/ai)\n- [LLM index](${url.origin}/llms.txt)\n- [OpenAPI spec](${url.origin}/openapi.json)\n- [Sitemap](${url.origin}/sitemap.xml)\n`,
      {
        status: 404,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          Vary: 'Accept',
        },
      }
    );
  }

  // Add Vary: Accept for HTML pages that have markdown alternates
  const contentType = response.headers.get('content-type') ?? '';
  if (
    response.status === 200 &&
    contentType.includes('text/html') &&
    isPublicHtmlPath(normalizedPath)
  ) {
    const headers = new Headers(response.headers);
    headers.set('Link', agentDiscoveryLinkHeader(url.origin, normalizedPath));
    const existingVary = headers.get('Vary');
    if (existingVary === '*') {
      headers.set('Vary', '*');
    } else if (existingVary) {
      if (!existingVary.toLowerCase().includes('accept')) {
        headers.set('Vary', `${existingVary}, Accept`);
      }
    } else {
      headers.set('Vary', 'Accept');
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  return response;
}

const markdownTitlePattern = /^# (.+)$/m;
const markdownDescriptionPattern = /^> (.+)$/m;

async function renderPublishedSource(sourceRequest, env, ctx) {
  if (new URL(sourceRequest.url).pathname === '/api/public-markdown') {
    const markdown = await loadPublishedBriefMarkdown(
      sourceRequest,
      env,
      ctx,
      READER_BUILD,
      caches.default
    );
    if (markdown !== undefined)
      return Response.json(
        {
          path: '/',
          url: 'https://highsignal.app/',
          title: markdown.match(markdownTitlePattern)?.[1],
          description: markdown.match(markdownDescriptionPattern)?.[1] ?? '',
          markdown,
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
  }
  return openNext.fetch(sourceRequest, env, ctx);
}

const timedFetch = withTiming(async function fetch(request, env, ctx, options = {}) {
  const url = new URL(request.url);
  if (url.pathname.startsWith(PRIVATE_ASSET_PREFIX)) {
    return new Response('Not found', { status: 404 });
  }
  // Agent / LLM indexing surfaces (fleet GEO standard)
  {
    const agent = handleAgentEdge(request);
    if (agent) return agent;
  }
  const guarded = options.guardHandled ? null : guardPublicRequest(request);
  if (guarded) return guarded;

  const renderPublicSource = (sourceRequest) => renderPublishedSource(sourceRequest, env, ctx);

  const discovery = await handleSourceDiscovery(request, renderPublicSource, {
    assets: env.ASSETS,
    cache: caches.default,
    buildId: CACHE_BUILD_ID,
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
  if (discovery) return discovery;

  const crawlerMarkdown = await handleCachedCrawlerMarkdown(request, renderPublicSource, {
    cache: caches.default,
    cacheBuildId: CACHE_BUILD_ID,
    cacheEnabled: !request.headers.has('authorization') && !hasAuthCookie(request),
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
  if (crawlerMarkdown) return crawlerMarkdown;

  const markdown = await handleCachedRenderedMarkdown(request, renderPublicSource, {
    cache: caches.default,
    cacheBuildId: CACHE_BUILD_ID,
    cacheEnabled: !request.headers.has('authorization') && !hasAuthCookie(request),
    waitUntil: (promise) => ctx.waitUntil(promise),
  });
  if (markdown) return markdown;

  if (!isCacheableDocumentRequest(request)) {
    const response = await openNext.fetch(request, env, ctx);
    return postProcessResponse(request, url, response);
  }

  const cache = caches.default;
  const cacheKey = cacheKeyForRequest(request, CACHE_BUILD_ID);
  const cached = await cache.match(cacheKey);
  if (cached) {
    const hit = new Response(cached.body, cached);
    hit.headers.set('Cache-Control', clientCacheControlForRequest(request));
    hit.headers.set('x-edge-cache', edgeCacheStatus(request, 'HIT'));
    return hit;
  }

  const response = await qualifyPublicQueryResponse(
    request,
    await openNext.fetch(request, env, ctx)
  );
  if (!isCacheableDocumentResponse(request, response)) {
    return postProcessResponse(request, url, response);
  }

  const headers = new Headers(response.headers);
  headers.set('Cache-Control', cacheControlForRequest(request));
  // Add Accept negotiation without replacing OpenNext's RSC routing Vary
  // headers. RSC payloads have their own URL-keyed cache entries.
  const normalizedPath = normalizePublicPath(url.pathname);
  const contentType = headers.get('content-type') ?? '';
  if (contentType.includes('text/html') && isPublicHtmlPath(normalizedPath)) {
    headers.set('Link', agentDiscoveryLinkHeader(url.origin, normalizedPath));
    const existingVary = headers.get('Vary');
    if (existingVary === '*') {
      headers.set('Vary', '*');
    } else if (existingVary) {
      if (!existingVary.toLowerCase().includes('accept')) {
        headers.set('Vary', `${existingVary}, Accept`);
      }
    } else {
      headers.set('Vary', 'Accept');
    }
  }

  const cacheable = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  ctx.waitUntil(cache.put(cacheKey, cacheable.clone()));
  cacheable.headers.set('Cache-Control', clientCacheControlForRequest(request));
  cacheable.headers.set('x-edge-cache', edgeCacheStatus(request, 'MISS'));
  return cacheable;
});

const summarizeCache = createCacheSummary();

const worker = {
  async fetch(request, env, ctx, options = {}) {
    const startedAt = Date.now();
    let response = null;
    try {
      response = await timedFetch(request, env, ctx, options);
      return response;
    } catch (error) {
      observeWebRequest(request, null, startedAt, env, ctx);
      throw error;
    } finally {
      if (response) {
        const cacheSummary =
          env?.APP_HEALTH_DIAGNOSTICS === '1'
            ? summarizeCache(response, isCacheableDocumentRequest(request), request, {
                release: env?.APP_HEALTH_RELEASE,
                cacheBuild: CACHE_BUILD_ID,
              })
            : null;
        observeWebRequest(request, response, startedAt, env, ctx, cacheSummary);
      }
    }
  },
};

export default worker;
