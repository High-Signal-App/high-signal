import { WorkerEntrypoint } from 'cloudflare:workers';
import { app, type Env } from './app';
import { db } from './db';
import { handleHighSignalMcpCardRequest, handleHighSignalMcpRequest } from './mcp';
import {
  handlePublicApiCache,
  isPublicCacheRequest,
  publicApiCrawlerResponse,
} from './public-cache';
import { refreshEventsSourceRollup } from './lib/events-rollup';
import { dispatchDueWorkflows, workflowsDueAt } from './lib/workflow-scheduler';
import { ensureBriefSnapshotForValidation, precomputeUnpublishedBrief } from './routes/brief';
import { planBriefRecovery } from './lib/brief-recovery';
import { observeApiRequest } from './app-health';

async function handleApiRequest(request: Request, env: Env, ctx: ExecutionContext) {
  const startedAt = Date.now();
  let response: Response | null = null;
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/mcp/server-card') {
      response = await handleHighSignalMcpCardRequest(request);
      return response;
    }
    if (pathname === '/mcp') {
      response = await handleHighSignalMcpRequest(request, env, ctx);
      return response;
    }
    // A revoked record grant must not be bypassed by a pre-cutover edge cache entry.
    if (
      env?.HISTORICAL_RECORD_OBJECTS &&
      env.HISTORICAL_RECORD_GENERATION &&
      /^\/data\/records\/[^/]+\/?$/.test(pathname)
    ) {
      response = await app.fetch(request, env, ctx);
      return response;
    }
    const cache =
      typeof caches === 'undefined' ? null : (caches as CacheStorage & { default: Cache }).default;
    response = await handlePublicApiCache(request, async () => app.fetch(request, env, ctx), {
      cache,
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
    return response;
  } catch (error) {
    observeApiRequest(request, null, startedAt, env, ctx);
    throw error;
  } finally {
    if (response) observeApiRequest(request, response, startedAt, env, ctx);
  }
}

export class PublicApi extends WorkerEntrypoint<Env> {
  override async fetch(request: Request) {
    return handleApiRequest(request, this.env, this.ctx);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const crawlerResponse = publicApiCrawlerResponse(request);
    if (crawlerResponse) return crawlerResponse;
    if (isPublicCacheRequest(request) && ctx?.exports?.PublicApi) {
      return ctx.exports.PublicApi.fetch(request);
    }
    return handleApiRequest(request, env, ctx);
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    const scheduledAt = new Date(event.scheduledTime);
    // Keeps `/data/sources` and `/data/sources/:id` off the whole-table
    // aggregate they used to recompute per cache miss. The rebuild is skipped
    // whenever it would produce the identical answer, so a quiet half hour
    // costs two bounded probes rather than a 440k-row scan.
    ctx.waitUntil(
      refreshEventsSourceRollup(env, db(env.DB), scheduledAt)
        .then((result) => {
          if (result.rebuilt) console.log('[cron] events rollup rebuilt', result);
        })
        .catch((err) => console.error('[cron] events rollup refresh failed:', err))
    );
    const due = workflowsDueAt(scheduledAt);
    // API candidates are local. Only the dispatch step requires a GitHub token.
    const workflows = planBriefRecovery(
      scheduledAt,
      due,
      () => ensureBriefSnapshotForValidation(env, scheduledAt),
      () => env.BRIEF_CACHE?.get('brief:verified-static-day:v1') ?? Promise.resolve(null),
      () => precomputeUnpublishedBrief(env, scheduledAt),
      new Date()
    );
    ctx.waitUntil(
      workflows
        .then((workflows) => dispatchDueWorkflows(env, scheduledAt, { workflows }))
        .then((results) => {
          for (const result of results) {
            if (result.status === 'failed')
              console.error('[cron] workflow dispatch failed', result);
          }
        })
        .catch((err) => console.error('[cron] workflow scheduler failed:', err))
    );
  },
};
