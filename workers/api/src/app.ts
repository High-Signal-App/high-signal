import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { adminRoute } from './routes/admin';
import { attentionRoute } from './routes/attention';
import { briefRoute } from './routes/brief';
import { claimsRoute } from './routes/claims';
import { communitiesRoute } from './routes/communities';
import { companyUniverseRoute } from './routes/company-universe';
import { convergenceRoute } from './routes/convergence';
import { dataRoute } from './routes/data';
import { enrichRoute } from './routes/enrich';
import { entitiesRoute } from './routes/entities';
import { historyRoute } from './routes/history';
import { marketsRoute } from './routes/markets';
import { productsRoute } from './routes/products';
import { sectorsRoute } from './routes/sectors';
import { signalsRoute } from './routes/signals';
import { trackRecordRoute } from './routes/track-record';
import { unmappedRoute } from './routes/unmapped';
import { stockDataRoute } from './routes/stock-data';

import type { HistoricalRecordBindings } from './lib/historical-record';

export type Env = HistoricalRecordBindings & {
  DB: D1Database;
  ENVIRONMENT: string;
  ADMIN_TOKEN?: string;
  API_BASE?: string;
  BRIEF_CACHE?: KVNamespace;
  GITHUB_WORKFLOW_TOKEN?: string;
  LOCAL_ATTENTION_HANDOFF?: string;
  TURNSTILE_HOSTNAMES?: string;
  TURNSTILE_SECRET?: string;
  APP_HEALTH_INGEST_KEY?: string;
  APP_HEALTH_INGEST_URL?: string;
  APP_HEALTH_ENVIRONMENT?: string;
  APP_HEALTH_RELEASE?: string;
  APP_HEALTH_DIAGNOSTICS?: string;
  APP_HEALTH_ENDPOINT_TELEMETRY?: string;
  APP_HEALTH_STAGE_SAMPLE_RATE?: string;
};

export const app = new Hono<{ Bindings: Env }>();
const publicCors = cors({ origin: '*' });

app.use('*', async (c, next) => {
  const path = c.req.path;
  const isMeasuredPath =
    path === '/brief/daily' || path === '/data/sources' || /^\/data\/sources\/[^/]+$/.test(path);
  if (c.req.method !== 'GET' || !isMeasuredPath || c.req.query('timing') !== '1') {
    return next();
  }

  // This measures Hono middleware, route work, and JSON response construction.
  // It intentionally excludes the Worker cache/index wrapper, network time, and
  // response transfer, which are outside this app boundary.
  const startedAt = performance.now();
  await next();
  const duration = Math.max(0, performance.now() - startedAt).toFixed(1);
  const currentTiming = c.res.headers.get('Server-Timing');
  c.header('Cache-Control', 'private, no-store');
  c.header('Server-Timing', [currentTiming, `route;dur=${duration}`].filter(Boolean).join(', '));
});

app.use('*', async (c, next) => {
  const isAdminPath = c.req.path === '/admin' || c.req.path.startsWith('/admin/');
  if (!isAdminPath) return publicCors(c, next);
  if (c.req.method === 'OPTIONS') return c.json({ error: 'cors_not_allowed' }, 403);
  return next();
});

app.get('/', (c) => c.json({ name: 'high-signal-api', env: c.env.ENVIRONMENT }));
app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }));

app.route('/signals', signalsRoute);
app.route('/v1/stock-data', stockDataRoute);
app.route('/entities', entitiesRoute);
app.route('/track-record', trackRecordRoute);
app.route('/admin', adminRoute);
app.route('/sectors', sectorsRoute);
app.route('/markets', marketsRoute);
app.route('/communities', communitiesRoute);
app.route('/products', productsRoute);
app.route('/brief', briefRoute);
app.route('/convergence', convergenceRoute);
app.route('/unmapped', unmappedRoute);
app.route('/enrich', enrichRoute);
app.route('/attention', attentionRoute);
app.route('/claims', claimsRoute);
app.route('/data', dataRoute);
app.route('/company-universe', companyUniverseRoute);
app.route('/history', historyRoute);

app.onError((error, c) => {
  console.error(`[error] ${c.req.method} ${c.req.path}:`, error.message, error.stack);
  return c.json({ error: 'Internal Server Error' }, 500);
});
