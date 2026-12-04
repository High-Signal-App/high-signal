import { classifyTraffic } from '../../packages/shared/src/traffic.ts';
import { robotsText } from './src/lib/robots-policy.ts';

const BLOCKED_CLIENT_IPS = new Set([
  // Sustained scanner: ~166k random historical/page requests per day since 2026-07-03.
  '93.123.109.102',
]);

const REQUEST_LIMIT = 120;
const WINDOW_MS = 60_000;
const MAX_CLIENTS = 4096;

// Provider categories also include operational monitors and subscribed feed readers.
const CRAWLER_AGENT =
  /bingpreview|meta-externalagent|google-extended|google-inspectiontool|googleother|google-cloudvertexbot|lightpanda|anthropic-ai|claude-user|perplexity-user/i;

function crawlerResponse(request, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (url.pathname === '/robots.txt') {
    return new Response(request.method === 'HEAD' ? null : robotsText, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }
  const category = request.cf?.verifiedBotCategory;
  if (!category) {
    const traffic = classifyTraffic(request);
    if (
      traffic !== 'verified_bot' &&
      traffic !== 'declared_bot' &&
      !CRAWLER_AGENT.test(request.headers.get('user-agent') ?? '')
    )
      return null;
  }
  // The apex static mount handles /daily before this Worker. Fail closed if that route is absent.
  if (
    url.hostname === 'www.highsignal.app' &&
    (url.pathname === '/daily' || url.pathname.startsWith('/daily/'))
  ) {
    url.hostname = 'highsignal.app';
    return Response.redirect(url, 308);
  }
  if (category === 'Feed Fetcher' && /^\/(?:signals|entities\/[^/]+)\/rss\/?$/.test(url.pathname))
    return null;
  if (category === 'Monitoring & Analytics' && url.pathname === '/api/reader-build') return null;
  if (
    /^\/(?:admin|review|api\/admin)(?:\/|$)/.test(url.pathname) &&
    request.headers.has('cf-access-jwt-assertion')
  )
    return null;

  const headers = {
    'Cache-Control': 'private, no-store',
    'x-high-signal-guard': 'static-only-crawler',
  };
  if (url.pathname === '/' || url.pathname === '/brief' || url.pathname === '/brief/') {
    const destination = new URL('https://highsignal.app/daily/');
    for (const key of ['day', 'region', 'news_page']) {
      if (url.searchParams.has(key)) destination.searchParams.set(key, url.searchParams.get(key));
    }
    return new Response(null, { status: 307, headers: { ...headers, Location: destination.href } });
  }
  return new Response(null, { status: 403, headers });
}

// Best-effort burst protection before OpenNext. Counters contain no request
// bodies or I/O handles and are bounded per isolate; this is not an account
// spend cap or a replacement for provider-side rate limiting.
export function createPublicRequestGuard(now = Date.now) {
  const clients = new Map();
  return function guard(request) {
    const clientIp = request.headers.get('cf-connecting-ip');
    if (clientIp && BLOCKED_CLIENT_IPS.has(clientIp)) {
      return new Response('Forbidden', {
        status: 403,
        headers: {
          'cache-control': 'no-store',
          'content-type': 'text/plain; charset=utf-8',
          'x-high-signal-guard': 'blocked-client',
        },
      });
    }

    const url = new URL(request.url);

    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }

    const crawler = crawlerResponse(request, url);
    if (crawler) return crawler;

    // Operator APIs, mutations and static files keep their own contracts.
    if (
      clientIp &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      (!url.pathname.startsWith('/api/') ||
        /^\/api\/(?:md|public-markdown)(?:\/|$)/.test(url.pathname)) &&
      !url.pathname.startsWith('/_next/') &&
      !/\.(?:css|js|png|jpg|jpeg|webp|svg|ico|woff2?)$/i.test(url.pathname)
    ) {
      const time = now();
      let window = clients.get(clientIp);
      if (!window || time >= window.resetAt) {
        clients.delete(clientIp);
        if (clients.size >= MAX_CLIENTS) clients.delete(clients.keys().next().value);
        window = { requests: 0, resetAt: time + WINDOW_MS };
        clients.set(clientIp, window);
      }
      window.requests += 1;
      if (window.requests > REQUEST_LIMIT) {
        const retryAfter = Math.max(1, Math.ceil((window.resetAt - time) / 1000));
        return new Response('Too many requests. Please retry shortly.', {
          status: 429,
          headers: {
            'cache-control': 'no-store',
            'content-type': 'text/plain; charset=utf-8',
            'retry-after': String(retryAfter),
            'ratelimit-limit': String(REQUEST_LIMIT),
            'ratelimit-remaining': '0',
            'ratelimit-reset': String(retryAfter),
            'x-high-signal-guard': 'rate-limit',
          },
        });
      }
    }

    return null;
  };
}

export const guardPublicRequest = createPublicRequestGuard();
