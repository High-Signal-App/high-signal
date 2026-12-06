import { createAppHealthClient } from '@saas-maker/app-health';
import { createTrafficSummary } from '@high-signal/shared';
import {
  createRouteFailureSampler,
  createWorkerHealthBuffer,
} from '@high-signal/shared/worker-health-buffer.mjs';
import { publicRouteDescriptor } from './public-route-registry.mjs';
import { cacheSummaryProps } from './cache-summary.mjs';

const ENDPOINT = 'https://ingest.sassmaker.com/v1/ingest';
const summarizeTraffic = createTrafficSummary();
const shouldReportFailure = createRouteFailureSampler();
const buffer = createWorkerHealthBuffer(createAppHealthClient);
export function normalizeWebRoute(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  const descriptor = publicRouteDescriptor(path);
  if (descriptor) {
    return descriptor.type === 'static'
      ? `/web${path}`
      : `/web${descriptor.route.html.replace(/\{[^}]+\}/g, ':param')}`;
  }
  if (['/health', '/api/ai', '/llms.txt', '/sitemap.xml'].includes(path)) return `/web${path}`;
  if (path === '/api/history/access') return '/web/api/history/access';
  if (path === '/api/company-universe/lookup') return '/web/api/company-universe/lookup';
  if (/^\/api\/admin\/[^/]+$/.test(path)) return '/web/api/admin/:route';
  return null;
}

function webRouteObservation(request, response, env) {
  const status = response?.status ?? 500;
  const measure = env.APP_HEALTH_ENDPOINT_TELEMETRY === '1';
  if (response?.headers.has('x-high-signal-guard') || (!measure && status < 500))
    return { endpoint: null, failure: null, status };
  const route = normalizeWebRoute(new URL(request.url).pathname);
  return {
    endpoint: measure ? route : null,
    failure: status >= 500 && shouldReportFailure(route) ? route : null,
    status,
  };
}

export function observeWebRequest(request, response, startedAt, env, ctx, cacheSummary = null) {
  if (response?.headers.get('x-high-signal-guard') === 'static-only-crawler') return;
  const diagnostics = env?.APP_HEALTH_DIAGNOSTICS === '1';
  const summary = diagnostics ? summarizeTraffic(request) : null;
  const cache = diagnostics ? cacheSummaryProps(cacheSummary) : null;
  const key =
    typeof env?.APP_HEALTH_INGEST_KEY === 'string' ? env.APP_HEALTH_INGEST_KEY.trim() : '';
  if (!key) return;
  const { endpoint, failure, status } = webRouteObservation(request, response, env);
  if (!endpoint && !summary && !cache && !failure) return;
  try {
    const client = buffer.client(env, {
      key,
      endpoint: env.APP_HEALTH_INGEST_URL || ENDPOINT,
      environment: env.APP_HEALTH_ENVIRONMENT || 'production',
      release: env.APP_HEALTH_RELEASE,
      runtime: 'worker',
      maxQueueSize: 100,
      maxBatchSize: 100,
      maxRetries: 0,
      requestTimeoutMs: 1000,
      disableTimer: true,
    });
    if (failure)
      client.log('request.failed', { level: 'error', props: { route: failure, status } });
    if (endpoint)
      client.record({
        method: request.method,
        route: endpoint,
        status_code: status,
        duration_ms: Math.max(0, Math.round(Date.now() - startedAt)),
      });
    if (summary)
      client.log('traffic.summary', { level: 'info', props: { ...summary, surface: 'web' } });
    if (cache) client.log('web.cache.summary', { level: 'debug', props: cache });
    ctx.waitUntil(client.flush().catch(() => undefined));
  } catch {
    // Health delivery is fail-open and must never affect the product response.
  }
}
