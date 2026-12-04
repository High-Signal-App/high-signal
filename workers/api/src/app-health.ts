import {
  createRouteFailureSampler,
  createWorkerHealthBuffer,
} from '@high-signal/shared/worker-health-buffer.mjs';
import { createAppHealthClient, type AppHealthClient } from '@saas-maker/app-health';
import { createTrafficSummary } from '@high-signal/shared';
import { takeObservedStages } from './lib/server-timing';
import { observationContext } from '@high-signal/shared/observation-context.mjs';

const DEFAULT_ENDPOINT = 'https://ingest.sassmaker.com/v1/ingest';
const summarizeTraffic = createTrafficSummary();
const shouldReportFailure = createRouteFailureSampler();

export type AppHealthEnv = {
  APP_HEALTH_INGEST_KEY?: string;
  APP_HEALTH_INGEST_URL?: string;
  APP_HEALTH_ENVIRONMENT?: string;
  APP_HEALTH_RELEASE?: string;
  APP_HEALTH_DIAGNOSTICS?: string;
  APP_HEALTH_ENDPOINT_TELEMETRY?: string;
  /** Fraction (0..1) of measured cache misses that log stage timings. Default 1. */
  APP_HEALTH_STAGE_SAMPLE_RATE?: string;
  ENVIRONMENT?: string;
};

/** Routes whose cache misses report fixed-name stage timings (issue #198). */
const STAGE_TIMED_ROUTES = new Set(['/brief/daily', '/data/sources', '/data/sources/:id']);
const STAGE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

function stageSampleRate(env: AppHealthEnv): number {
  const raw = env?.APP_HEALTH_STAGE_SAMPLE_RATE?.trim();
  if (!raw) return 1;
  const rate = Number(raw);
  return Number.isFinite(rate) ? Math.min(Math.max(rate, 0), 1) : 1;
}

/**
 * Props for one `api.stage_timing` log: route template, per-stage elapsed ms,
 * cache outcomes, bounded route labels, colo, and status. Arbitrary path IDs,
 * query values, and response content are never included. Returns null when this request is not a
 * measured, Worker-executed, ordinary cache miss.
 */
export function stageTimingProps(
  request: Request,
  response: Response | null,
  route: string | null,
  totalMs: number,
  sampleRate = 1,
  random: () => number = Math.random,
  release?: unknown
): Record<string, string | number> | null {
  const observed = takeObservedStages(request);
  if (!route || !STAGE_TIMED_ROUTES.has(route) || request.method !== 'GET') return null;
  if (new URL(request.url).searchParams.get('timing') === '1') return null;
  const edge = response?.headers.get('x-edge-cache') ?? 'NONE';
  if (edge === 'API-HIT' || !observed) return null;
  if (sampleRate < 1 && random() >= sampleRate) return null;
  const props: Record<string, string | number> = {
    ...observationContext(request, { release }),
    route: `/api${route}`,
    edge_cache: edge.replace(/^API-/, ''),
    inner_cache: observed.innerCache ?? 'NONE',
    colo: String((request as Request & { cf?: { colo?: unknown } }).cf?.colo ?? 'unknown').slice(
      0,
      8
    ),
    status: response?.status ?? 500,
    total_ms: Math.max(0, Math.round(totalMs)),
  };
  if (route === '/brief/daily') {
    // The route treats only a syntactically valid date as a dated edition.
    // Report the branch, never the date or region value.
    props['request_variant'] = /^\d{4}-\d{2}-\d{2}$/.test(
      new URL(request.url).searchParams.get('date')?.trim() ?? ''
    )
      ? 'date_qualified'
      : 'current';
  }
  if (route === '/data/sources/:id' && observed.context) {
    const { sourceFamily, queryPlan, requestVariant, pageMode } = observed.context;
    if (sourceFamily) props['source_family'] = sourceFamily;
    if (queryPlan) props['query_plan'] = queryPlan;
    if (requestVariant) props['request_variant'] = requestVariant;
    if (pageMode) props['page_mode'] = pageMode;
  }
  for (const { name, durationMs } of observed.entries.slice(0, 20)) {
    if (!STAGE_NAME.test(name)) continue;
    const key = `${name.replace(/-/g, '_')}_ms`;
    props[key] = Math.round((Number(props[key]) || 0) + Math.max(0, durationMs));
  }
  return props;
}

const EXACT = new Set([
  '/',
  '/health',
  '/mcp',
  '/mcp/server-card',
  '/signals',
  '/signals/facets',
  '/entities',
  '/track-record',
  '/track-record/cohorts',
  '/track-record/series',
  '/track-record/source-accuracy',
  '/track-record/workbench',
  '/track-record/labels',
  '/communities/reddit-mentions',
  '/communities/discover',
  '/sectors',
  '/markets',
  '/brief/daily',
  '/brief/dates',
  '/convergence',
  '/unmapped',
  '/enrich/ticker',
  '/attention',
  '/claims',
  '/data/daily',
  '/data/sources',
  '/company-universe',
  '/company-universe/lookup',
  '/history/access',
]);
const TEMPLATES: Array<[RegExp, string]> = [
  [/^\/signals\/by-entity\/[^/]+$/, '/signals/by-entity/:entityId'],
  [/^\/signals\/[^/]+\/evidence$/, '/signals/:slug/evidence'],
  [/^\/signals\/[^/]+$/, '/signals/:slug'],
  [/^\/entities\/[^/]+$/, '/entities/:id'],
  [/^\/communities\/reddit\/[^/]+$/, '/communities/reddit/:subreddit'],
  [
    /^\/products\/communities\/[^/]+\/[^/]+\/digests$/,
    '/products/communities/:subreddit/:period/digests',
  ],
  [/^\/claims\/by-signal\/[^/]+$/, '/claims/by-signal/:slug'],
  [/^\/claims\/[^/]+$/, '/claims/:id'],
  [/^\/data\/sources\/[^/]+$/, '/data/sources/:id'],
  [/^\/attention\/[^/]+$/, '/attention/:article'],
  [/^\/company-universe\/[^/]+$/, '/company-universe/:slug'],
  [/^\/admin\/signals\/[^/]+$/, '/admin/signals/:slug'],
  [/^\/admin\/claims\/[^/]+\/evidence$/, '/admin/claims/:id/evidence'],
  [/^\/admin\/claims\/[^/]+\/evidence\/[^/]+$/, '/admin/claims/:id/evidence/:linkId'],
  [/^\/admin\/claims\/[^/]+\/status$/, '/admin/claims/:id/status'],
  [/^\/admin\/claims\/[^/]+\/corrections$/, '/admin/claims/:id/corrections'],
  [/^\/admin\/communities\/tracked\/[^/]+(?:\/digests)?$/, '/admin/communities/tracked/:id'],
  [/^\/admin\/communities\/tracked$/, '/admin/communities/tracked'],
];

/** Return the allowlisted API template, without retaining dynamic values. */
export function normalizeApiRoute(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (EXACT.has(path)) return path;
  return TEMPLATES.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}

const healthBuffer = createWorkerHealthBuffer(createAppHealthClient);

function clientFor(env: AppHealthEnv): Pick<AppHealthClient, 'record' | 'log' | 'flush'> | null {
  const key = env?.APP_HEALTH_INGEST_KEY?.trim();
  if (!key) return null;
  try {
    return healthBuffer.client(env, {
      key,
      endpoint: env.APP_HEALTH_INGEST_URL ?? DEFAULT_ENDPOINT,
      environment: env.APP_HEALTH_ENVIRONMENT ?? env.ENVIRONMENT ?? 'production',
      release: env.APP_HEALTH_RELEASE,
      runtime: 'worker',
      // Cross-request buffer owns values; each drain creates its own SDK client.
      maxQueueSize: 100,
      maxBatchSize: 100,
      maxRetries: 0,
      requestTimeoutMs: 1_000,
      disableTimer: true,
    });
  } catch {
    return null;
  }
}

function apiObservationPolicy(response: Response | null, env: AppHealthEnv) {
  const status = response?.status ?? 500;
  const diagnostics = env?.APP_HEALTH_DIAGNOSTICS === '1';
  const endpointTelemetry = env?.APP_HEALTH_ENDPOINT_TELEMETRY === '1';
  const failed = status >= 500 && !response?.headers.has('x-high-signal-guard');
  if (!diagnostics && !endpointTelemetry && !failed) return null;
  if (!env?.APP_HEALTH_INGEST_KEY?.trim()) return null;
  return { status, diagnostics, endpointTelemetry, failed };
}

/** Record one completed gateway request and attach delivery to this request. */
export function observeApiRequest(
  request: Request,
  response: Response | null,
  startedAt: number,
  env: AppHealthEnv,
  ctx: ExecutionContext
): void {
  const policy = apiObservationPolicy(response, env);
  if (!policy) return;
  const { status, diagnostics, endpointTelemetry, failed } = policy;
  const summary = diagnostics ? summarizeTraffic(request) : null;
  const route = normalizeApiRoute(new URL(request.url).pathname);
  const endpoint = endpointTelemetry ? route : null;
  const durationMs = Math.max(0, Math.round(Date.now() - startedAt));
  const stages = diagnostics
    ? stageTimingProps(
        request,
        response,
        route,
        durationMs,
        stageSampleRate(env),
        Math.random,
        env.APP_HEALTH_RELEASE
      )
    : null;
  const failure = failed && shouldReportFailure(route);
  if (!endpoint && !summary && !stages && !failure) return;
  const client = clientFor(env);
  if (!client) return;
  if (failure)
    client.log('request.failed', { level: 'error', props: { route: `/api${route}`, status } });
  if (endpoint) {
    client.record({
      method: request.method,
      route: `/api${endpoint}`,
      status_code: status,
      duration_ms: durationMs,
    });
  }
  if (summary) {
    client.log('traffic.summary', { level: 'info', props: { ...summary, surface: 'api' } });
  }
  if (stages) {
    // `debug` keeps these in the Logs store and out of the default Slack route.
    client.log('api.stage_timing', { level: 'debug', props: stages });
  }
  try {
    ctx.waitUntil(client.flush().catch(() => undefined));
  } catch {
    // Local tests and non-Worker callers may not have an execution context.
    void client.flush().catch(() => undefined);
  }
}
