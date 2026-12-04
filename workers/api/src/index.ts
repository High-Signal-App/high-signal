import { WorkerEntrypoint } from 'cloudflare:workers';
import { app, type Env } from './app';
import { db } from './db';
import { handleHighSignalMcpCardRequest, handleHighSignalMcpRequest } from './mcp';
import { handlePublicApiCache, isPublicCacheRequest } from './public-cache';
import { refreshEventsSourceRollup } from './lib/events-rollup';
import { dispatchDueWorkflows, workflowsDueAt } from './lib/workflow-scheduler';
import { ensureBriefSnapshotForValidation } from './routes/brief';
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
    if (isPublicCacheRequest(request) && ctx?.exports?.PublicApi) {
      return ctx.exports.PublicApi.fetch(request);
    }
    return handleApiRequest(request, env, ctx);
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // The daily publishing workflow rebuilds the Brief after ingest. The
    // validator gets one recovery attempt if the publisher missed the edition.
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
    ctx.waitUntil(
      (async () => {
        if (workflowsDueAt(scheduledAt).some((workflow) => workflow.purpose === 'validate')) {
          try {
            await ensureBriefSnapshotForValidation(env);
          } catch (error) {
            console.error('[cron] daily Brief recovery failed:', error);
          }
        }
        return dispatchDueWorkflows(env, scheduledAt);
      })()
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
