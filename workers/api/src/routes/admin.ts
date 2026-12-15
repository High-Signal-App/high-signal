/**
 * Admin write routes — bearer-token auth via env.ADMIN_TOKEN.
 *
 * Modal scorer POSTs forward-return rows to /admin/scores.
 * CI / local sync-signals.ts POSTs frontmatter+body to /admin/sync to keep D1 in step with the git-versioned signals/ tree.
 */
import {
  changeSourceTextStorage,
  SOURCE_TEXT_BATCH_SIZE,
  sourceDocumentText,
} from '../lib/source-document-text';
import { Hono } from 'hono';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  buildHistoricalClaimBackfill,
  canonicalSourceUrl,
  canTransition,
  judgePublishability,
  normalizeClaimTuple,
  publishability,
  rollupEvidence,
  type ClaimEvidenceRole,
  type ClaimSurface,
  type ClaimReviewStatus,
} from '@high-signal/shared';
export { canonicalSourceUrl } from '@high-signal/shared';
import { buildPatterns, matchEntity, type GazetteerEntity } from '../lib/gazetteer';
import { sha16 } from '../lib/ids';
import { loadSignalReviewEvidence } from '../lib/signal-review';
import { cftcReceiptRepairUrls, isSameCftcObservation } from '../lib/cftc-receipt-repair';
import { generateCommunityDigest } from '../lib/community-research';
import {
  isRedditPeriod,
  toCommunityDigestSnapshot,
  toTrackedCommunity,
} from '../lib/community-contracts';
import type { CommunitySummary } from '@high-signal/shared';
import { desc, eq as eqOp } from 'drizzle-orm';
import { db, schema } from '../db';
import { attentionHandoffRoute } from './admin-attention-handoff';
import { diggAdminRoute } from './admin-digg';
import { mtsAdminRoute } from './admin-mts';
import { newsReceiptAdminRoute } from './admin-news-receipts';
import { scheduledDataAdminRoute } from './admin-scheduled-data';
import { feedSourcesAdminRoute } from './admin-feed-sources';
import { communityReportingAdminRoute } from './admin-community-reporting';
import { stockDataAdminRoute } from './admin-stock-data';
import { precomputeBriefSnapshots } from './brief';
import {
  enrichSignals,
  serializeClaimEvidenceLink,
  sourceAwareEvidenceLinks,
} from '../lib/signal-quality';
import { retainedEvidenceCandidates } from '../lib/attention-admin';
import { syncSignal, type SignalUpsert } from '../lib/signal-sync';
import { loadSignalClaims } from './claims';
import {
  buildSignalMeasurementReceipt,
  SIGNAL_MEASUREMENT_INTENT,
  SIGNAL_MEASUREMENT_PUBLISHED,
} from '../lib/outcome-measurement';

type Env = {
  DB: D1Database;
  ADMIN_TOKEN?: string;
  FREE_AI?: Fetcher;
  // Community digest generation calls the free-AI gateway.
  HIGH_SIGNAL_AI_ENDPOINT_URL?: string;
  HIGH_SIGNAL_AI_API_KEY?: string;
  HIGH_SIGNAL_AI_MODEL?: string;
  OPENAI_API_KEY?: string;
};

export const adminRoute = new Hono<{ Bindings: Env }>();

adminRoute.use('*', async (c, next) => {
  const token = c.env.ADMIN_TOKEN;
  if (!token) return c.json({ error: 'admin_disabled' }, 503);
  const auth = c.req.header('Authorization') ?? '';
  if (auth !== `Bearer ${token}`) return c.json({ error: 'unauthorized' }, 401);
  await next();
});

adminRoute.route(
  '/attention-handoff',
  attentionHandoffRoute(async (path, payload, env) =>
    adminRoute.request(
      path,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      env
    )
  )
);
adminRoute.route('/digg', diggAdminRoute);
adminRoute.route('/mts', mtsAdminRoute);
adminRoute.route('/news-receipts', newsReceiptAdminRoute);
adminRoute.route('/scheduled-data', scheduledDataAdminRoute);
adminRoute.route('/feed-sources', feedSourcesAdminRoute);
adminRoute.route('/communities/research', communityReportingAdminRoute);
adminRoute.route('/stock-data', stockDataAdminRoute);

adminRoute.get('/source-text-storage', async (c) => {
  const through = await c.env.DB.prepare(
    'SELECT COALESCE(MAX(rowid), 0) AS through FROM source_documents'
  ).first<number>('through');
  return c.json({ through, batchSize: SOURCE_TEXT_BATCH_SIZE });
});

adminRoute.post('/source-text-storage', async (c) => {
  const body = await c.req
    .json<{ action?: unknown; after?: unknown; through?: unknown }>()
    .catch(() => null);
  if (!body) return c.json({ error: 'invalid_source_text_range' }, 400);
  const { action, after, through } = body;
  if (
    (action !== 'compact' && action !== 'rehydrate') ||
    typeof after !== 'number' ||
    !Number.isSafeInteger(after) ||
    after < 0 ||
    typeof through !== 'number' ||
    !Number.isSafeInteger(through) ||
    through <= after ||
    through - after > SOURCE_TEXT_BATCH_SIZE
  )
    return c.json({ error: 'invalid_source_text_range' }, 400);
  return c.json(await changeSourceTextStorage(c.env.DB, action, after, through));
});
/** Read-only, bounded corpus lookup for issuer-announcement verification. */
adminRoute.post('/evidence/related', async (c) => {
  const body = await c.req.json<{ title?: unknown }>().catch(() => null);
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (title.length < 20 || title.length > 400) {
    return c.json({ error: 'invalid_title' }, 400);
  }
  try {
    const evidence = await retainedEvidenceCandidates(
      c.env.DB,
      title,
      Math.floor(Date.now() / 1000),
      ['market:%', 'reddit:%', 'digg%', 'mts%', 'huggingface:%', 'github:%', 'nvd:%']
    );
    return c.json({ evidence });
  } catch {
    return c.json({ error: 'related_evidence_unavailable' }, 503);
  }
});

/** Rebuild the reader-facing brief immediately after the publication gate. */
adminRoute.post('/brief/precompute', async (c) => {
  const result = await precomputeBriefSnapshots(c.env);
  return c.json(result, result.globalPublished ? 200 : 409);
});

interface ScoreRunInput {
  signalId: string;
  windowDays: number;
  forwardReturn: number | null;
  outcome: 'hit' | 'miss' | 'push' | 'pending';
  notes?: string;
}

adminRoute.post('/scores', async (c) => {
  const body = (await c.req.json()) as { runs?: ScoreRunInput[] };
  const runs = body.runs ?? [];
  if (!Array.isArray(runs)) return c.json({ error: 'bad_payload' }, 400);

  const inserted: string[] = [];
  for (const r of runs) {
    if (!r.signalId || typeof r.windowDays !== 'number' || !r.outcome) continue;
    const id = await sha16(`${r.signalId}:${r.windowDays}:${Date.now()}:${Math.random()}`);
    await db(c.env.DB)
      .insert(schema.scoreRuns)
      .values({
        id,
        signalId: r.signalId,
        runAt: new Date(),
        windowDays: r.windowDays,
        forwardReturn: r.forwardReturn,
        outcome: r.outcome,
        notes: r.notes ?? null,
      });
    inserted.push(id);
  }
  return c.json({ inserted: inserted.length, ids: inserted });
});

adminRoute.post('/sync', async (c) => {
  const body = (await c.req.json()) as { signals?: SignalUpsert[] };
  const sigs = body.signals ?? [];
  if (!Array.isArray(sigs)) return c.json({ error: 'bad_payload' }, 400);
  let upserts = 0;
  let createdEntities = 0;
  let proofUpserts = 0;
  let skipped = 0;
  let failed = 0;
  for (const signal of sigs) {
    try {
      const result = await syncSignal(c.env.DB, signal);
      upserts += result.upserts;
      createdEntities += result.createdEntities;
      proofUpserts += result.proofUpserts;
      if (!result.upserts) skipped++;
    } catch {
      console.error('[admin/sync] transaction failed', signal.slug);
      failed++;
    }
  }
  return c.json({ upserts, createdEntities, proofUpserts, skipped, failed }, failed ? 503 : 200);
});

adminRoute.get('/signals-review', async (c) => {
  const status = c.req.query('status') ?? 'draft';
  if (!['draft', 'published', 'corrected', 'killed'].includes(status)) {
    return c.json({ error: 'invalid_status' }, 400);
  }
  const rows = await db(c.env.DB)
    .select()
    .from(schema.signals)
    .where(
      eq(schema.signals.reviewStatus, status as 'draft' | 'published' | 'corrected' | 'killed')
    )
    .orderBy(desc(schema.signals.publishedAt))
    .limit(500);
  return c.json({ signals: enrichSignals(rows) });
});

/** Historical drafts need operator reads, not a reader's temporary history grant. */
adminRoute.get('/signals-review/:slug', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const database = db(c.env.DB);
  const [signal] = await database
    .select()
    .from(schema.signals)
    .where(eq(schema.signals.slug, c.req.param('slug')))
    .limit(1);
  if (!signal) return c.json({ error: 'not_found' }, 404);
  const claims = await loadSignalClaims(c.env.DB, signal.id);
  return c.json({
    signal: enrichSignals([signal])[0],
    claims,
    ...(await loadSignalReviewEvidence(c.env.DB, signal.id, claims)),
  });
});

adminRoute.patch('/signals/:slug', async (c) => {
  const slug = c.req.param('slug');
  const body = (await c.req.json()) as {
    reviewStatus?: 'draft' | 'published' | 'corrected' | 'killed';
    supersedesSignalId?: string | null;
  };
  const updates: Record<string, unknown> = {};
  if (body.reviewStatus) updates['reviewStatus'] = body.reviewStatus;
  if ('supersedesSignalId' in body) updates['supersedesSignalId'] = body.supersedesSignalId;
  if (body.reviewStatus === 'corrected') updates['measurementEligible'] = false;
  if (Object.keys(updates).length === 0) {
    return c.json({ error: 'no_updates' }, 400);
  }
  if (body.reviewStatus === 'published') {
    const [signal] = await db(c.env.DB)
      .select()
      .from(schema.signals)
      .where(eq(schema.signals.slug, slug))
      .limit(1);
    if (!signal) return c.json({ error: 'not_found' }, 404);
    const peers = await db(c.env.DB)
      .select()
      .from(schema.signals)
      .where(
        and(
          eq(schema.signals.primaryEntityId, signal.primaryEntityId),
          inArray(schema.signals.reviewStatus, ['draft', 'published'])
        )
      );
    const candidates = signal.reviewStatus === 'killed' ? [...peers, signal] : peers;
    const enriched = enrichSignals(candidates).find((candidate) => candidate.id === signal.id);
    if (!enriched?.publishable) {
      return c.json(
        {
          error: 'publishability_failed',
          reason: enriched?.qualityReasons.at(-1) ?? 'quality_gate_failed',
        },
        409
      );
    }
    const claims = await db(c.env.DB)
      .select({
        id: schema.claimRecords.id,
        assertion: schema.claimRecords.assertion,
        reviewStatus: schema.claimRecords.reviewStatus,
      })
      .from(schema.claimRecords)
      .where(eq(schema.claimRecords.signalId, signal.id));
    const claimIds = claims
      .filter((claim) => claim.reviewStatus === 'published')
      .map((claim) => claim.id);
    const links = claimIds.length
      ? await db(c.env.DB)
          .select()
          .from(schema.claimEvidenceLinks)
          .where(inArray(schema.claimEvidenceLinks.claimId, claimIds))
      : [];
    const sourceAwareLinks = await sourceAwareEvidenceLinks(db(c.env.DB), links);
    const claimVerdicts = claimIds.map((claimId) => ({
      claimId,
      verdict: judgePublishability(
        rollupEvidence(
          sourceAwareLinks
            .filter((link) => link.claimId === claimId)
            .map(serializeClaimEvidenceLink)
        )
      ),
    }));
    const eligibleClaim = claimVerdicts.find(({ verdict }) => verdict.publishable);
    const claimVerdict =
      eligibleClaim?.verdict ??
      claimVerdicts[0]?.verdict ??
      ({ publishable: false, reason: 'no_structured_claim' } as const);
    const mandatory = publishability({
      evidenceUrls: signal.evidenceUrls as string[],
      direction: signal.direction,
      publishedAt: signal.publishedAt,
      unresolvedContradictions: claimVerdict.publishable ? 0 : 1,
    });
    if (!claimVerdict.publishable || !mandatory.publishable) {
      return c.json(
        { error: 'publishability_failed', reason: claimVerdict.reason || mandatory.reason },
        409
      );
    }

    const measurementCandidate = signal.measurementEligible && !signal.measurementFirstPublishedAt;
    const intentEligibleClaimIds = measurementCandidate
      ? claims
          .filter(
            (claim) =>
              claim.reviewStatus === 'published' &&
              claimVerdicts.some(
                ({ claimId, verdict }) => claimId === claim.id && verdict.publishable
              )
          )
          .map((claim) => claim.id)
      : [];
    const intent = intentEligibleClaimIds.length
      ? await db(c.env.DB)
          .select({
            id: schema.claimTimelineEvents.id,
            claimId: schema.claimTimelineEvents.claimId,
          })
          .from(schema.claimTimelineEvents)
          .where(
            and(
              inArray(schema.claimTimelineEvents.claimId, intentEligibleClaimIds),
              eq(schema.claimTimelineEvents.kind, SIGNAL_MEASUREMENT_INTENT)
            )
          )
          .orderBy(asc(schema.claimTimelineEvents.createdAt), asc(schema.claimTimelineEvents.id))
          .limit(1)
      : [];
    const measurementClaim = intent[0]
      ? claims.find((claim) => claim.id === intent[0]!.claimId)
      : undefined;
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const receipt =
      measurementCandidate && intent.length && measurementClaim
        ? await buildSignalMeasurementReceipt({
            signalId: signal.id,
            claimId: measurementClaim.id,
            claimAssertion: measurementClaim.assertion,
            direction: signal.direction,
            windowDays: signal.predictedWindowDays,
            firstPublishedAt: now,
          })
        : null;
    if (measurementCandidate && intent.length && !receipt) {
      return c.json({ error: 'measurement_contract_unavailable' }, 409);
    }

    const writeNow = receipt ? new Date(receipt.firstPublishedAt) : new Date();
    const assignments: string[] = [];
    const values: (string | number | null)[] = [];
    if (body.reviewStatus) {
      assignments.push('review_status = ?');
      values.push(body.reviewStatus);
    }
    if (body.reviewStatus === 'published' && signal.measurementEligible) {
      assignments.push(
        'measurement_first_published_at = COALESCE(measurement_first_published_at, ?)'
      );
      values.push(Math.floor(now.getTime() / 1000));
      assignments.push('measurement_eligible = 0');
    }
    if ('supersedesSignalId' in body) {
      assignments.push('supersedes_signal_id = ?');
      values.push(body.supersedesSignalId ?? null);
    }
    const writes: D1PreparedStatement[] = [
      c.env.DB.prepare(`UPDATE signals SET ${assignments.join(', ')} WHERE id = ?`).bind(
        ...values,
        signal.id
      ),
    ];
    if (receipt && measurementClaim) {
      const receiptId = await sha16(`signal-measurement:${signal.id}:v1`);
      writes.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO claim_timeline_events
            (id, claim_id, kind, payload, actor, created_at)
           SELECT ?, ?, ?, ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM signals
             WHERE id = ? AND review_status = 'published'
               AND measurement_first_published_at = ? AND measurement_eligible = 0
           )
             AND EXISTS (
               SELECT 1 FROM claim_timeline_events WHERE id = ? AND kind = ?
             )
             AND changes() > 0`
        ).bind(
          receiptId,
          measurementClaim.id,
          SIGNAL_MEASUREMENT_PUBLISHED,
          JSON.stringify(receipt),
          actorFromHeaders(c),
          Math.floor(writeNow.getTime() / 1000),
          signal.id,
          Math.floor(writeNow.getTime() / 1000),
          intent[0]!.id,
          SIGNAL_MEASUREMENT_INTENT
        )
      );
    }
    await c.env.DB.batch(writes);
    const [updated] = await db(c.env.DB)
      .select({
        id: schema.signals.id,
        slug: schema.signals.slug,
        reviewStatus: schema.signals.reviewStatus,
      })
      .from(schema.signals)
      .where(eq(schema.signals.id, signal.id))
      .limit(1);
    if (!updated) return c.json({ error: 'not_found' }, 404);
    return c.json({ updated });
  }
  const result = await db(c.env.DB)
    .update(schema.signals)
    .set(updates as Partial<typeof schema.signals.$inferInsert>)
    .where(eq(schema.signals.slug, slug))
    .returning({
      id: schema.signals.id,
      slug: schema.signals.slug,
      reviewStatus: schema.signals.reviewStatus,
    });
  if (result.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ updated: result[0] });
});

adminRoute.delete('/signals/:slug', async (c) => {
  const slug = c.req.param('slug');
  const [row] = await db(c.env.DB)
    .select({ id: schema.signals.id })
    .from(schema.signals)
    .where(eq(schema.signals.slug, slug))
    .limit(1);
  if (!row) return c.json({ error: 'not_found' }, 404);
  await db(c.env.DB).delete(schema.evidence).where(eq(schema.evidence.signalId, row.id));
  await db(c.env.DB).delete(schema.scoreRuns).where(eq(schema.scoreRuns.signalId, row.id));
  await db(c.env.DB).delete(schema.signals).where(eq(schema.signals.id, row.id));
  return c.json({ deleted: row.id });
});

// Audit ingest — bulk-insert raw events, llm_runs, ingest_runs from Modal.

export interface EventInput {
  source: string;
  sourceUrl: string;
  publishedAt: string;
  title?: string;
  content?: string;
  primaryEntityId?: string | null;
  rawHash: string;
  fetchRunId?: string | null;
  sourceDocument?: SourceDocumentInput | null;
}

export interface SourceDocumentInput {
  canonicalUrl?: string | null;
  documentKey?: string | null;
  fetchedAt?: string | null;
  publishedAt?: string | null;
  rawHash?: string | null;
  rawText?: string | null;
  rawJson?: unknown;
  parsedFields?: unknown;
}

adminRoute.post('/events', async (c) => {
  const body = (await c.req.json()) as { events?: EventInput[] };
  const events = body.events ?? [];
  let inserted = 0;
  const sourceDocuments: Array<{ rawHash: string; documentKey: string }> = [];
  const entityCache = new Map<string, string | null>();
  for (const e of events) {
    const id = await sha16(e.rawHash);
    const sourceDocument = normalizeSourceDocument(e);
    const sourceDocumentId = await sha16(`source-document:${sourceDocument.documentKey}`);
    const parsedFields = JSON.stringify(sourceDocument.parsedFields);
    // Carry forward discovery context when a refresh omits it.
    let parsedFieldsUpdate = sql`case
      when json_valid(${schema.sourceDocuments.parsedFields})
        and ${schema.sourceDocuments.canonicalUrl} = ${sourceDocument.canonicalUrl}
      then case when json_type(${parsedFields}) = 'object' then
        json_patch(json_patch('{}', json_object(
          'discussionUrl', json_extract(${schema.sourceDocuments.parsedFields}, '$.discussionUrl'),
          'discussionUrls', json_extract(${schema.sourceDocuments.parsedFields}, '$.discussionUrls')
        )), ${parsedFields})
      else ${parsedFields} end
      else ${parsedFields} end`;
    try {
      const legacyUrls = cftcReceiptRepairUrls(e);
      if (e.source === 'us-gov-api:cftc-cot') {
        if (e.sourceDocument && !legacyUrls) {
          inserted++;
          continue;
        }
        const [existing] = await db(c.env.DB)
          .select()
          .from(schema.events)
          .where(eq(schema.events.rawHash, e.rawHash))
          .limit(1);
        if (existing && !isSameCftcObservation(e, existing)) {
          // A conflicting replay cannot mutate an already associated receipt either.
          inserted++;
          continue;
        }
      }
      const primaryEntityId = await resolveEventEntity(c.env.DB, e.primaryEntityId, entityCache);
      if (e.primaryEntityId && !primaryEntityId) {
        const parsedFields = {
          ...(sourceDocument.parsedFields && typeof sourceDocument.parsedFields === 'object'
            ? sourceDocument.parsedFields
            : { sourceParsedFields: sourceDocument.parsedFields }),
          unresolvedPrimaryEntityId: e.primaryEntityId,
        };
        sourceDocument.parsedFields = parsedFields;
        parsedFieldsUpdate = sql`excluded.parsed_fields`;
      }
      const updatesMetadata = sourceDocument.explicit || (e.primaryEntityId && !primaryEntityId);
      const [writtenDocument] = await db(c.env.DB)
        .insert(schema.sourceDocuments)
        .values({
          id: sourceDocumentId,
          source: e.source,
          canonicalUrl: sourceDocument.canonicalUrl,
          documentKey: sourceDocument.documentKey,
          fetchedAt: sourceDocument.fetchedAt,
          publishedAt: sourceDocument.publishedAt,
          rawHash: sourceDocument.rawHash,
          rawText: sourceDocument.rawText,
          rawJson: sourceDocument.rawJson,
          parsedFields: sourceDocument.parsedFields,
          createdAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.sourceDocuments.documentKey,
          set: {
            canonicalUrl: sourceDocument.canonicalUrl,
            ...(sourceDocument.explicit
              ? {
                  fetchedAt: sourceDocument.fetchedAt,
                  publishedAt: sourceDocument.publishedAt,
                  rawHash: sourceDocument.rawHash,
                  rawText: sql`CASE WHEN ${sourceDocumentText} IS excluded.raw_text
              THEN ${schema.sourceDocuments.rawText} ELSE excluded.raw_text END`,
                  rawTextEventId: sql`CASE WHEN ${sourceDocumentText} IS excluded.raw_text
              THEN ${schema.sourceDocuments.rawTextEventId} ELSE NULL END`,
                  rawJson: sourceDocument.rawJson,
                }
              : {}),
            ...(updatesMetadata ? { parsedFields: parsedFieldsUpdate } : {}),
          },
          setWhere: sql`${schema.sourceDocuments.canonicalUrl} IS NOT excluded.canonical_url${
            sourceDocument.explicit
              ? sql`
                OR ${schema.sourceDocuments.fetchedAt} IS NOT excluded.fetched_at
                OR ${schema.sourceDocuments.publishedAt} IS NOT excluded.published_at
                OR ${schema.sourceDocuments.rawHash} IS NOT excluded.raw_hash
                OR ${sourceDocumentText} IS NOT excluded.raw_text
                OR ${schema.sourceDocuments.rawJson} IS NOT excluded.raw_json
              `
              : sql.empty()
          }${
            updatesMetadata
              ? sql` OR ${schema.sourceDocuments.parsedFields} IS NOT ${parsedFieldsUpdate}`
              : sql.empty()
          }`,
        })
        .returning({
          id: schema.sourceDocuments.id,
          documentKey: schema.sourceDocuments.documentKey,
        });
      const persistedDocument =
        writtenDocument ??
        (
          await db(c.env.DB)
            .select({
              id: schema.sourceDocuments.id,
              documentKey: schema.sourceDocuments.documentKey,
            })
            .from(schema.sourceDocuments)
            .where(eq(schema.sourceDocuments.documentKey, sourceDocument.documentKey))
            .limit(1)
        )[0];
      if (!persistedDocument) throw new Error('source_document_upsert_returned_no_row');
      const eventInsert = db(c.env.DB)
        .insert(schema.events)
        .values({
          id,
          source: e.source,
          sourceUrl: e.sourceUrl,
          publishedAt: new Date(e.publishedAt),
          title: e.title ?? null,
          content: e.content ?? null,
          primaryEntityId,
          rawHash: e.rawHash,
          sourceDocumentId: persistedDocument.id,
          fetchRunId: e.fetchRunId ?? null,
        });
      if (legacyUrls) {
        // Same immutable observation, corrected per-contract receipt/link.
        // Never update event copy, identity, dates or generation associations.
        await eventInsert.onConflictDoUpdate({
          target: schema.events.rawHash,
          set: { sourceUrl: e.sourceUrl, sourceDocumentId: persistedDocument.id },
          setWhere: and(
            eq(schema.events.source, e.source),
            inArray(schema.events.sourceUrl, legacyUrls),
            eq(schema.events.title, e.title ?? ''),
            eq(schema.events.content, e.content ?? ''),
            eq(schema.events.publishedAt, new Date(e.publishedAt))
          ),
        });
      } else {
        await eventInsert.onConflictDoNothing({ target: schema.events.rawHash });
      }
      inserted++;
      sourceDocuments.push({ rawHash: e.rawHash, documentKey: persistedDocument.documentKey });
    } catch (err) {
      // Log the actual error so silent D1 insert failures are debuggable.
      // The raw_hash unique constraint guards dedup; other errors (FK miss,
      // schema mismatch) should surface, not vanish.
      console.error(
        `events insert failed: source=${e.source} rawHash=${e.rawHash?.slice(0, 12)} err=${String(err).slice(0, 200)}`
      );
    }
  }
  return c.json({ inserted, sourceDocuments });
});

async function resolveEventEntity(
  binding: D1Database,
  entityId: string | null | undefined,
  cache: Map<string, string | null>
): Promise<string | null> {
  if (!entityId) return null;
  if (cache.has(entityId)) return cache.get(entityId) ?? null;
  const found = await db(binding)
    .select({ id: schema.entities.id })
    .from(schema.entities)
    .where(eq(schema.entities.id, entityId))
    .limit(1);
  const resolved = found[0]?.id ?? null;
  cache.set(entityId, resolved);
  return resolved;
}

export function normalizeSourceDocument(e: EventInput) {
  const doc = e.sourceDocument ?? {};
  const publishedAt = doc.publishedAt ?? e.publishedAt;
  const canonicalUrl = canonicalSourceUrl(doc.canonicalUrl ?? e.sourceUrl);
  return {
    explicit: e.sourceDocument != null,
    canonicalUrl,
    documentKey: doc.documentKey ?? sourceDocumentKey(e.source, canonicalUrl),
    fetchedAt: doc.fetchedAt ? new Date(doc.fetchedAt) : new Date(),
    publishedAt: publishedAt ? new Date(publishedAt) : null,
    rawHash: doc.rawHash ?? e.rawHash,
    rawText: doc.rawText ?? e.content ?? null,
    rawJson: doc.rawJson ?? null,
    parsedFields: doc.parsedFields ?? {
      eventId: e.rawHash,
      sourceUrl: e.sourceUrl,
      title: e.title ?? null,
      primaryEntityId: e.primaryEntityId ?? null,
      fetchRunId: e.fetchRunId ?? null,
    },
  };
}

export function sourceDocumentKey(source: string, canonicalUrl: string) {
  return `${source}:${canonicalUrl}`.toLowerCase();
}

interface LlmRunInput {
  signalSlug?: string | null;
  model: string;
  promptVersion?: string;
  accepted: boolean;
  reason?: string;
  requestJson: unknown;
  responseJson?: unknown;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
}

adminRoute.post('/llm-runs', async (c) => {
  const body = (await c.req.json()) as { runs?: LlmRunInput[] };
  const runs = body.runs ?? [];
  for (const r of runs) {
    const id = await sha16(`llm:${r.signalSlug ?? ''}:${Date.now()}:${Math.random()}`);
    await db(c.env.DB)
      .insert(schema.llmRuns)
      .values({
        id,
        signalSlug: r.signalSlug ?? null,
        model: r.model,
        promptVersion: r.promptVersion ?? null,
        accepted: r.accepted,
        reason: r.reason ?? null,
        requestJson: r.requestJson,
        responseJson: r.responseJson ?? null,
        tokensIn: r.tokensIn ?? null,
        tokensOut: r.tokensOut ?? null,
        latencyMs: r.latencyMs ?? null,
        createdAt: new Date(),
      });
  }
  return c.json({ inserted: runs.length });
});

interface IngestRunInput {
  source: string;
  startedAt: string;
  finishedAt?: string;
  days?: number;
  eventsFetched?: number;
  eventsDroppedNoEntity?: number;
  eventsDroppedLowCluster?: number;
  signalsDrafted?: number;
  errors?: number;
  errorSample?: string;
  notes?: string;
}

adminRoute.post('/ingest-runs', async (c) => {
  const body = (await c.req.json()) as IngestRunInput;
  const id = await sha16(`run:${body.source}:${body.startedAt}:${crypto.randomUUID()}`);
  await db(c.env.DB)
    .insert(schema.ingestRuns)
    .values({
      id,
      source: body.source,
      startedAt: new Date(body.startedAt),
      finishedAt: body.finishedAt ? new Date(body.finishedAt) : null,
      days: body.days ?? null,
      eventsFetched: body.eventsFetched ?? 0,
      eventsDroppedNoEntity: body.eventsDroppedNoEntity ?? 0,
      eventsDroppedLowCluster: body.eventsDroppedLowCluster ?? 0,
      signalsDrafted: body.signalsDrafted ?? 0,
      errors: body.errors ?? 0,
      errorSample: body.errorSample ?? null,
      notes: body.notes ?? null,
    });
  return c.json({ id });
});

adminRoute.post('/ingest-runs/bulk', async (c) => {
  const body = (await c.req.json()) as { runs?: IngestRunInput[] };
  const runs = body.runs ?? [];
  if (!Array.isArray(runs)) return c.json({ error: 'bad_payload' }, 400);
  if (runs.length === 0) return c.json({ inserted: 0 });
  if (runs.length > 100) return c.json({ error: 'too_many_runs', max: 100 }, 400);
  if (
    runs.some(
      (run) =>
        !run.source ||
        !run.startedAt ||
        Number.isNaN(new Date(run.startedAt).getTime()) ||
        (run.finishedAt !== undefined && Number.isNaN(new Date(run.finishedAt).getTime()))
    )
  ) {
    return c.json({ error: 'bad_payload' }, 400);
  }

  const values = await Promise.all(
    runs.map(async (run) => ({
      id: await sha16(`run:${run.source}:${run.startedAt}:${crypto.randomUUID()}`),
      source: run.source,
      startedAt: new Date(run.startedAt),
      finishedAt: run.finishedAt ? new Date(run.finishedAt) : null,
      days: run.days ?? null,
      eventsFetched: run.eventsFetched ?? 0,
      eventsDroppedNoEntity: run.eventsDroppedNoEntity ?? 0,
      eventsDroppedLowCluster: run.eventsDroppedLowCluster ?? 0,
      signalsDrafted: run.signalsDrafted ?? 0,
      errors: run.errors ?? 0,
      errorSample: run.errorSample ?? null,
      notes: run.notes ?? null,
    }))
  );

  // Twelve bound columns per row; eight rows keeps each D1 statement below
  // the conservative 100-parameter ceiling.
  const rowsPerInsert = 8;
  for (let offset = 0; offset < values.length; offset += rowsPerInsert) {
    await db(c.env.DB)
      .insert(schema.ingestRuns)
      .values(values.slice(offset, offset + rowsPerInsert));
  }
  return c.json({ inserted: values.length });
});

interface QuoteInput {
  source: 'polymarket' | 'manifold' | 'kalshi';
  marketId: string;
  entityId?: string | null;
  question: string;
  outcome: 'yes' | 'no' | 'binary';
  prob: number;
  volume?: number | null;
  resolved?: boolean;
  resolvedOutcome?: string | null;
  marketUrl: string;
  fetchedAt: string; // ISO
}

adminRoute.post('/quotes', async (c) => {
  const body = (await c.req.json()) as { quotes?: QuoteInput[] };
  const quotes = body.quotes ?? [];
  if (!Array.isArray(quotes)) return c.json({ error: 'bad_payload' }, 400);

  let inserted = 0;
  let skipped = 0;
  for (const q of quotes) {
    if (
      !q.source ||
      !q.marketId ||
      !q.question ||
      !q.outcome ||
      typeof q.prob !== 'number' ||
      !q.marketUrl ||
      !q.fetchedAt
    ) {
      skipped++;
      continue;
    }
    const fetchedAt = new Date(q.fetchedAt);
    if (Number.isNaN(fetchedAt.getTime())) {
      skipped++;
      continue;
    }
    // Idempotency: bucket fetchedAt to the hour so re-runs in the same window dedupe.
    const hourBucket = Math.floor(fetchedAt.getTime() / 3_600_000);
    const id = await sha16(`quote:${q.source}:${q.marketId}:${hourBucket}`);
    try {
      await db(c.env.DB)
        .insert(schema.marketQuotes)
        .values({
          id,
          source: q.source,
          marketId: q.marketId,
          entityId: q.entityId ?? null,
          question: q.question,
          outcome: q.outcome,
          prob: q.prob,
          volume: q.volume ?? null,
          resolved: q.resolved ?? false,
          resolvedOutcome: q.resolvedOutcome ?? null,
          fetchedAt,
          marketUrl: q.marketUrl,
        })
        .onConflictDoNothing({ target: schema.marketQuotes.id });
      inserted++;
    } catch (err) {
      console.error('[admin/quotes] insert failed', q.source, q.marketId, String(err));
      skipped++;
    }
  }
  return c.json({ inserted, skipped });
});

adminRoute.get('/audit/summary', async (c) => {
  const days = Number(c.req.query('days') ?? 7);
  const since = Math.floor(Date.now() / 1000) - days * 86400;

  const events = (await c.env.DB.prepare(
    `SELECT source, count(*) as n FROM events WHERE ingested_at >= ? GROUP BY source ORDER BY n DESC`
  )
    .bind(since)
    .all()) as { results: Array<{ source: string; n: number }> };

  const llm = (await c.env.DB.prepare(
    `SELECT model, accepted, count(*) as n, avg(latency_ms) as avg_ms
     FROM llm_runs WHERE created_at >= ? GROUP BY model, accepted`
  )
    .bind(since)
    .all()) as {
    results: Array<{ model: string; accepted: number; n: number; avg_ms: number | null }>;
  };

  const runs = (await c.env.DB.prepare(
    `SELECT source, count(*) as n,
            sum(events_fetched) as fetched, sum(signals_drafted) as drafted,
            sum(errors) as errors
     FROM ingest_runs WHERE started_at >= ? GROUP BY source`
  )
    .bind(since)
    .all()) as {
    results: Array<{
      source: string;
      n: number;
      fetched: number;
      drafted: number;
      errors: number;
    }>;
  };

  return c.json({
    sinceDays: days,
    eventsBySource: events.results ?? [],
    llmRuns: llm.results ?? [],
    ingestRuns: runs.results ?? [],
  });
});

adminRoute.get('/pending-scores', async (c) => {
  // Keyset pagination lets a run traverse temporary data gaps without starving later signals.
  const after = c.req.query('after') ?? '';
  if (after.length > 128) return c.json({ error: 'invalid_cursor' }, 400);
  const rows = (await c.env.DB.prepare(
    `WITH measurement AS (
       SELECT json_extract(payload, '$.signalId') AS signal_id,
              unixepoch(json_extract(payload, '$.firstPublishedAt')) AS published_at,
              unixepoch(json_extract(payload, '$.dueAt')) AS due_at
       FROM claim_timeline_events
       WHERE kind = '${SIGNAL_MEASUREMENT_PUBLISHED}'
     )
     SELECT s.id, s.slug, s.primary_entity_id, s.direction, s.confidence, s.predicted_window_days,
            COALESCE(m.published_at, s.measurement_first_published_at, s.published_at) AS published_at
     FROM signals s
     LEFT JOIN measurement m ON m.signal_id = s.id
     WHERE s.review_status = 'published' AND s.id > ?
       AND COALESCE(
         m.due_at,
         s.measurement_first_published_at + s.predicted_window_days * 86400,
         s.published_at + s.predicted_window_days * 86400
       ) <= unixepoch()
       AND NOT EXISTS (
         SELECT 1 FROM score_runs sr
         WHERE sr.signal_id = s.id AND sr.window_days = s.predicted_window_days AND (sr.outcome != 'pending' OR sr.notes LIKE 'no ticker for entity %')
       )
     ORDER BY s.id
     LIMIT 200`
  )
    .bind(after)
    .all()) as {
    results: Array<{
      id: string;
      slug: string;
      primary_entity_id: string;
      direction: string;
      confidence: string;
      predicted_window_days: number;
      published_at: number;
    }>;
  };
  const pending = rows.results ?? [];
  return c.json({
    pending,
    nextCursor: pending.length === 200 ? pending[pending.length - 1]!.id : null,
  });
});

// ─── Claim provenance writes (plan 0008) ──────────────────────────────────
// Read side lives in routes/claims.ts. Writes go through the session-fronted
// /api/admin proxy so the actor is identified.

interface CreateClaimInput {
  surface: ClaimSurface;
  assertion: string;
  signalSlug?: string;
  signalId?: string;
  briefItemId?: string;
  agentEvalResponseId?: string;
  confidenceBand?: 'low' | 'medium' | 'high';
  claimTuple?: {
    entity: string;
    event: string;
    amount?: string | number | null;
    date: string;
    direction: 'up' | 'down' | 'neutral';
  };
  evidence?: Array<{
    url: string;
    role: ClaimEvidenceRole;
    notes?: string;
    sourceDocumentId?: string;
    originatingEvidenceId?: string;
    semanticAlignment?: 'unverified' | 'verified' | 'rejected';
  }>;
}

async function resolveSignalId(
  d1: D1Database,
  input: Pick<CreateClaimInput, 'signalId' | 'signalSlug'>
): Promise<string | null> {
  // claim_records.signalId has no FK (it's nullable plain text). Validate
  // explicitly here so callers can't dangle a claim to a non-existent signal.
  const lookup = async (
    col: typeof schema.signals.id | typeof schema.signals.slug,
    val: string
  ) => {
    const [row] = await db(d1)
      .select({ id: schema.signals.id })
      .from(schema.signals)
      .where(eq(col, val))
      .limit(1);
    return row?.id ?? null;
  };
  if (input.signalId) return lookup(schema.signals.id, input.signalId);
  if (input.signalSlug) return lookup(schema.signals.slug, input.signalSlug);
  return null;
}

function actorFromHeaders(c: {
  req: { header: (k: string) => string | undefined };
}): string | null {
  return c.req.header('X-Admin-Email') ?? null;
}

adminRoute.post('/claims', async (c) => {
  const body = (await c.req.json()) as CreateClaimInput;
  if (!body.surface || !body.assertion) {
    return c.json({ error: 'missing_surface_or_assertion' }, 400);
  }
  const signalId = await resolveSignalId(c.env.DB, body);
  if (body.surface === 'signal' && !signalId) {
    return c.json({ error: 'signal_not_found' }, 404);
  }
  const id = await sha16(
    `claim:${body.surface}:${signalId ?? body.briefItemId ?? body.agentEvalResponseId ?? ''}:${body.assertion}:${Date.now()}:${Math.random()}`
  );
  const now = new Date();
  const actor = actorFromHeaders(c);
  const [signal] = signalId
    ? await db(c.env.DB)
        .select()
        .from(schema.signals)
        .where(eq(schema.signals.id, signalId))
        .limit(1)
    : [];
  const tuple = normalizeClaimTuple(
    body.claimTuple ?? {
      entity: signal?.primaryEntityId ?? 'unscoped',
      event: signal?.signalType ?? body.surface,
      amount: null,
      date: signal?.publishedAt ?? now,
      direction: signal?.direction ?? 'neutral',
    }
  );

  await db(c.env.DB)
    .insert(schema.claimRecords)
    .values({
      id,
      signalId,
      briefItemId: body.briefItemId ?? null,
      agentEvalResponseId: body.agentEvalResponseId ?? null,
      surface: body.surface,
      assertion: body.assertion,
      confidenceBand: body.confidenceBand ?? 'medium',
      reviewStatus: 'draft',
      parentClaimId: null,
      version: 1,
      createdAt: now,
      claimEntityId: tuple.entity,
      claimEvent: tuple.event,
      claimAmount: tuple.amount,
      claimDate: tuple.date,
      claimDirection: tuple.direction,
      claimTupleKey: tuple.key,
    });

  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${id}:created:${now.getTime()}`),
      claimId: id,
      kind: 'created',
      payload: { surface: body.surface, assertion: body.assertion },
      actor,
      createdAt: now,
    });

  for (const link of body.evidence ?? []) {
    if (!link.url || !link.role) continue;
    const linkId = await sha16(`link:${id}:${link.url}:${Date.now()}:${Math.random()}`);
    await db(c.env.DB)
      .insert(schema.claimEvidenceLinks)
      .values({
        id: linkId,
        claimId: id,
        evidenceUrl: link.url,
        sourceDocumentId: link.sourceDocumentId ?? null,
        originatingEvidenceId: link.originatingEvidenceId ?? link.sourceDocumentId ?? null,
        semanticAlignment: link.semanticAlignment ?? 'unverified',
        role: link.role,
        weight: 1,
        notes: link.notes ?? null,
        addedAt: now,
        addedBy: actor,
      });
    await db(c.env.DB)
      .insert(schema.claimTimelineEvents)
      .values({
        id: await sha16(`tl:${id}:add:${linkId}`),
        claimId: id,
        kind: 'evidence_added',
        payload: { linkId, url: link.url, role: link.role },
        actor,
        createdAt: now,
      });
  }

  return c.json({ id });
});

// Lazy historical import. This is deliberately an authenticated write rather
// than a side effect on GET /claims/by-signal/:slug. Repeated opens are safe:
// an existing signal claim wins, while deterministic IDs make concurrent
// retries converge on the same rows.
adminRoute.post('/claims/backfill', async (c) => {
  const body = (await c.req.json()) as { signalSlug?: string };
  const signalSlug = body.signalSlug?.trim();
  if (!signalSlug) return c.json({ error: 'missing_signal_slug' }, 400);

  const [signal] = await db(c.env.DB)
    .select()
    .from(schema.signals)
    .where(eq(schema.signals.slug, signalSlug))
    .limit(1);
  if (!signal) return c.json({ error: 'signal_not_found' }, 404);

  const [existing] = await db(c.env.DB)
    .select({ id: schema.claimRecords.id })
    .from(schema.claimRecords)
    .where(eq(schema.claimRecords.signalId, signal.id))
    .limit(1);
  if (existing) return c.json({ id: existing.id, backfilled: false });

  const derived = buildHistoricalClaimBackfill({
    bodyMd: signal.bodyMd,
    fallbackAssertion: signal.slug.replaceAll('-', ' '),
    evidenceUrls: Array.isArray(signal.evidenceUrls) ? signal.evidenceUrls.map(String) : [],
  });
  const now = new Date();
  const actor = actorFromHeaders(c);
  const claimId = await sha16(`claim:backfill:${signal.id}`);
  const isPublished = signal.reviewStatus === 'published';
  const tuple = normalizeClaimTuple({
    entity: signal.primaryEntityId,
    event: signal.signalType,
    amount: null,
    date: signal.publishedAt,
    direction: signal.direction,
  });

  await db(c.env.DB)
    .insert(schema.claimRecords)
    .values({
      id: claimId,
      signalId: signal.id,
      surface: 'signal',
      assertion: derived.assertion,
      confidenceBand: signal.confidence,
      reviewStatus: isPublished ? 'published' : 'draft',
      publishReason: isPublished ? 'historical_signal_backfill' : null,
      version: 1,
      createdAt: now,
      publishedAt: isPublished ? signal.publishedAt : null,
      claimEntityId: tuple.entity,
      claimEvent: tuple.event,
      claimAmount: tuple.amount,
      claimDate: tuple.date,
      claimDirection: tuple.direction,
      claimTupleKey: tuple.key,
    })
    .onConflictDoNothing({ target: schema.claimRecords.id });

  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${claimId}:backfill`),
      claimId,
      kind: 'created',
      payload: { source: 'historical_signal_backfill', signalSlug },
      actor,
      createdAt: now,
    })
    .onConflictDoNothing({ target: schema.claimTimelineEvents.id });

  for (const link of derived.evidence) {
    const linkId = await sha16(`link:${claimId}:${link.url}`);
    await db(c.env.DB)
      .insert(schema.claimEvidenceLinks)
      .values({
        id: linkId,
        claimId,
        evidenceUrl: link.url,
        role: link.role,
        weight: 1,
        addedAt: now,
        addedBy: actor,
      })
      .onConflictDoNothing({ target: schema.claimEvidenceLinks.id });
    await db(c.env.DB)
      .insert(schema.claimTimelineEvents)
      .values({
        id: await sha16(`tl:${claimId}:backfill:${linkId}`),
        claimId,
        kind: 'evidence_added',
        payload: {
          linkId,
          url: link.url,
          role: link.role,
          source: 'historical_signal_backfill',
          // Corroboration here is source independence (a different publisher),
          // not a read-and-confirmed semantic match. Record which it was so a
          // later judge — or an operator demoting the link — can tell.
          ...(link.role === 'corroboration' ? { basis: 'independent_publisher' } : {}),
        },
        actor,
        createdAt: now,
      })
      .onConflictDoNothing({ target: schema.claimTimelineEvents.id });
  }

  return c.json({ id: claimId, backfilled: true, evidenceCount: derived.evidence.length });
});

adminRoute.post('/claims/:id/evidence', async (c) => {
  const claimId = c.req.param('id');
  const body = (await c.req.json()) as {
    url: string;
    role: ClaimEvidenceRole;
    notes?: string;
    sourceDocumentId?: string;
    originatingEvidenceId?: string;
    semanticAlignment?: 'unverified' | 'verified' | 'rejected';
  };
  if (!body.url || !body.role) {
    return c.json({ error: 'missing_url_or_role' }, 400);
  }
  const [claim] = await db(c.env.DB)
    .select()
    .from(schema.claimRecords)
    .where(eq(schema.claimRecords.id, claimId))
    .limit(1);
  if (!claim) return c.json({ error: 'not_found' }, 404);
  if (claim.reviewStatus === 'published' || claim.reviewStatus === 'corrected') {
    return c.json({ error: 'claim_frozen' }, 409);
  }
  const now = new Date();
  const actor = actorFromHeaders(c);
  const linkId = await sha16(`link:${claimId}:${body.url}:${now.getTime()}:${Math.random()}`);
  await db(c.env.DB)
    .insert(schema.claimEvidenceLinks)
    .values({
      id: linkId,
      claimId,
      evidenceUrl: body.url,
      sourceDocumentId: body.sourceDocumentId ?? null,
      originatingEvidenceId: body.originatingEvidenceId ?? body.sourceDocumentId ?? null,
      semanticAlignment: body.semanticAlignment ?? 'unverified',
      role: body.role,
      weight: 1,
      notes: body.notes ?? null,
      addedAt: now,
      addedBy: actor,
    });
  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${claimId}:add:${linkId}`),
      claimId,
      kind: 'evidence_added',
      payload: { linkId, url: body.url, role: body.role },
      actor,
      createdAt: now,
    });
  return c.json({ id: linkId });
});

adminRoute.delete('/claims/:id/evidence/:linkId', async (c) => {
  const claimId = c.req.param('id');
  const linkId = c.req.param('linkId');
  const [claim] = await db(c.env.DB)
    .select()
    .from(schema.claimRecords)
    .where(eq(schema.claimRecords.id, claimId))
    .limit(1);
  if (!claim) return c.json({ error: 'not_found' }, 404);
  if (claim.reviewStatus === 'published' || claim.reviewStatus === 'corrected') {
    return c.json({ error: 'claim_frozen' }, 409);
  }
  const now = new Date();
  const actor = actorFromHeaders(c);
  const [link] = await db(c.env.DB)
    .select()
    .from(schema.claimEvidenceLinks)
    .where(eq(schema.claimEvidenceLinks.id, linkId))
    .limit(1);
  if (!link) return c.json({ error: 'link_not_found' }, 404);
  await db(c.env.DB)
    .delete(schema.claimEvidenceLinks)
    .where(eq(schema.claimEvidenceLinks.id, linkId));
  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${claimId}:rm:${linkId}:${now.getTime()}`),
      claimId,
      kind: 'evidence_removed',
      payload: { linkId, url: link.evidenceUrl, role: link.role },
      actor,
      createdAt: now,
    });
  return c.json({ deleted: linkId });
});

adminRoute.post('/claims/:id/status', async (c) => {
  const claimId = c.req.param('id');
  const body = (await c.req.json()) as { status: ClaimReviewStatus; reason?: string };
  const [claim] = await db(c.env.DB)
    .select()
    .from(schema.claimRecords)
    .where(eq(schema.claimRecords.id, claimId))
    .limit(1);
  if (!claim) return c.json({ error: 'not_found' }, 404);
  const t = canTransition(claim.reviewStatus, body.status);
  if (!t.ok) return c.json({ error: t.reason ?? 'invalid_transition' }, 409);

  // Re-check cite-or-kill at publish time using structured links.
  if (body.status === 'published') {
    const links = await db(c.env.DB)
      .select()
      .from(schema.claimEvidenceLinks)
      .where(eq(schema.claimEvidenceLinks.claimId, claimId));
    const rollup = rollupEvidence(
      (await sourceAwareEvidenceLinks(db(c.env.DB), links)).map(serializeClaimEvidenceLink)
    );
    const verdict = judgePublishability(rollup);
    if (!verdict.publishable) {
      return c.json({ error: 'cite_or_kill', reason: verdict.reason }, 409);
    }
  }

  const now = new Date();
  const actor = actorFromHeaders(c);
  const publishedAt = Math.floor(now.getTime() / 1000);
  const priorPublishedAt = claim.publishedAt
    ? Math.floor(claim.publishedAt.getTime() / 1000)
    : null;
  const priorPublishReason = claim.publishReason ?? null;
  const statusEventId = await sha16(
    `tl:${claimId}:status:${body.status}:${now.getTime()}:${crypto.randomUUID()}`
  );
  const writes: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE claim_records
       SET review_status = ?, published_at = ?, publish_reason = ?
       WHERE id = ? AND review_status = ?`
    ).bind(
      body.status,
      body.status === 'published' ? publishedAt : priorPublishedAt,
      body.status === 'published' ? (body.reason ?? null) : priorPublishReason,
      claimId,
      claim.reviewStatus
    ),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO claim_timeline_events
         (id, claim_id, kind, payload, actor, created_at)
       SELECT ?, ?, 'status_change', ?, ?, ?
       WHERE changes() > 0
         AND EXISTS (
           SELECT 1 FROM claim_records
           WHERE id = ? AND review_status = ? AND published_at IS ?
         )`
    ).bind(
      statusEventId,
      claimId,
      JSON.stringify({ from: claim.reviewStatus, to: body.status, reason: body.reason ?? null }),
      actor,
      publishedAt,
      claimId,
      body.status,
      body.status === 'published' ? publishedAt : priorPublishedAt
    ),
  ];
  const [signal] =
    claim.surface === 'signal' && claim.signalId
      ? await db(c.env.DB)
          .select({
            id: schema.signals.id,
            reviewStatus: schema.signals.reviewStatus,
            measurementEligible: schema.signals.measurementEligible,
            measurementFirstPublishedAt: schema.signals.measurementFirstPublishedAt,
          })
          .from(schema.signals)
          .where(eq(schema.signals.id, claim.signalId))
          .limit(1)
      : [];
  if (
    body.status === 'published' &&
    (signal?.reviewStatus === 'draft' || signal?.reviewStatus === 'killed') &&
    signal.measurementEligible &&
    !signal.measurementFirstPublishedAt
  ) {
    const intentId = await sha16(`signal-measurement-intent:${claimId}:v1`);
    writes.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO claim_timeline_events
           (id, claim_id, kind, payload, actor, created_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM claim_timeline_events WHERE id = ? AND kind = 'status_change'
         )
           AND EXISTS (
             SELECT 1 FROM claim_records
             WHERE id = ? AND review_status = 'published' AND published_at = ?
           )
           AND EXISTS (
             SELECT 1 FROM signals
             WHERE id = ? AND review_status IN ('draft', 'killed')
               AND measurement_eligible = 1 AND measurement_first_published_at IS NULL
           )`
      ).bind(
        intentId,
        claimId,
        SIGNAL_MEASUREMENT_INTENT,
        JSON.stringify({ schemaVersion: 1, signalId: signal.id }),
        actor,
        publishedAt,
        statusEventId,
        claimId,
        publishedAt,
        signal.id
      )
    );
  }
  const results = await c.env.DB.batch(writes);
  if ((results[0]?.meta.changes ?? 0) !== 1) {
    return c.json({ error: 'status_changed_concurrently' }, 409);
  }
  return c.json({ id: claimId, status: body.status });
});

adminRoute.post('/claims/:id/corrections', async (c) => {
  const parentId = c.req.param('id');
  const body = (await c.req.json()) as { assertion: string; reason?: string };
  if (!body.assertion) return c.json({ error: 'missing_assertion' }, 400);
  const [parent] = await db(c.env.DB)
    .select()
    .from(schema.claimRecords)
    .where(eq(schema.claimRecords.id, parentId))
    .limit(1);
  if (!parent) return c.json({ error: 'not_found' }, 404);
  if (parent.reviewStatus !== 'published') {
    return c.json({ error: 'only_published_can_be_corrected' }, 409);
  }
  const now = new Date();
  const actor = actorFromHeaders(c);
  const newId = await sha16(
    `claim:correction:${parentId}:${body.assertion}:${now.getTime()}:${Math.random()}`
  );
  await db(c.env.DB)
    .insert(schema.claimRecords)
    .values({
      id: newId,
      signalId: parent.signalId ?? null,
      briefItemId: parent.briefItemId ?? null,
      agentEvalResponseId: parent.agentEvalResponseId ?? null,
      surface: parent.surface,
      assertion: body.assertion,
      confidenceBand: parent.confidenceBand,
      reviewStatus: 'draft',
      parentClaimId: parentId,
      version: parent.version + 1,
      createdAt: now,
    });
  await db(c.env.DB)
    .update(schema.claimRecords)
    .set({ reviewStatus: 'corrected', correctedAt: now })
    .where(eq(schema.claimRecords.id, parentId));
  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${parentId}:correction:${newId}`),
      claimId: parentId,
      kind: 'correction_filed',
      payload: { newClaimId: newId, reason: body.reason ?? null },
      actor,
      createdAt: now,
    });
  await db(c.env.DB)
    .insert(schema.claimTimelineEvents)
    .values({
      id: await sha16(`tl:${newId}:created:${now.getTime()}`),
      claimId: newId,
      kind: 'created',
      payload: { parentClaimId: parentId, assertion: body.assertion },
      actor,
      createdAt: now,
    });
  return c.json({ id: newId, parentId, version: parent.version + 1 });
});

// ─── /admin/backfill-entities ─────────────────────────────────────────────
// One-shot repair: re-runs the regex-word-boundary gazetteer match on events
// with primary_entity_id NULL that were ingested before the Python matcher
// was fixed to handle $TICKER. Mirrors python/.../extract/entities.py.

adminRoute.post('/backfill-entities', async (c) => {
  const hours = Math.min(Math.max(Number(c.req.query('hours') ?? 7 * 24), 1), 90 * 24);
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 2000), 1), 20000);
  const dryRun = c.req.query('dry_run') === '1';
  const since = Math.floor(Date.now() / 1000) - hours * 3600;

  const entities =
    (
      await c.env.DB.prepare(
        'SELECT id, name, ticker, metadata FROM entities'
      ).all<GazetteerEntity>()
    ).results ?? [];
  const patterns = buildPatterns(entities);

  const events =
    (
      await c.env.DB.prepare(
        `SELECT id, title, content
     FROM events
     WHERE primary_entity_id IS NULL
       AND published_at >= ?
     ORDER BY published_at DESC
     LIMIT ?`
      )
        .bind(since, limit)
        .all<{ id: string; title: string | null; content: string | null }>()
    ).results ?? [];

  const matches: Array<{ id: string; eid: string }> = [];
  for (const ev of events) {
    const haystack = `${ev.title ?? ''} ${ev.content ?? ''}`;
    const eid = matchEntity(haystack, patterns);
    if (eid) matches.push({ id: ev.id, eid });
  }

  if (!dryRun) {
    const stmts = matches.map((m) =>
      c.env.DB.prepare(
        'UPDATE events SET primary_entity_id = ? WHERE id = ? AND primary_entity_id IS NULL'
      ).bind(m.eid, m.id)
    );
    if (stmts.length > 0) {
      // D1 batch — single round-trip
      await c.env.DB.batch(stmts);
    }
  }

  return c.json({
    scannedEntities: entities.length,
    patternsCompiled: patterns.length,
    scannedEvents: events.length,
    matched: matches.length,
    stillNull: events.length - matches.length,
    dryRun,
  });
});

// ─── Tracked communities (operator curation registry) ─────────────────────
// Moved here from routes/products.ts when per-user accounts were removed.
// These are NOT user data: the registry decides which subreddits get digested,
// and the public Daily Brief's "Behavior & Culture" section reads the resulting
// digests (routes/brief/query.ts). The `*` middleware above applies the
// ADMIN_TOKEN bearer check to every route in this file.
//
// Reads deliberately do not filter on owner_id — rows created before accounts
// accounts were removed carry a legacy user id and must stay editable.

type NewCommunityBody = Partial<{
  subreddit: string;
  prompt: string | null;
  period: 'day' | 'week' | 'month';
  isPublic: boolean;
}>;

type NewDigestBody = Partial<{
  summaryText: string;
  summary: CommunitySummary | null;
  promptUsed: string;
  sourceCount: number;
  snapshotDate: string;
}>;

/** Owner stamped on rows this operator creates. */
const OPERATOR_OWNER = 'operator';

async function adminSafeJson<T extends object>(request: { text(): Promise<string> }): Promise<T> {
  const raw = await request.text();
  if (!raw.trim()) return {} as T;
  return JSON.parse(raw) as T;
}

async function getTrackedCommunity(d1: D1Database, id: string) {
  const [row] = await db(d1)
    .select()
    .from(schema.trackedCommunities)
    .where(eqOp(schema.trackedCommunities.id, id))
    .limit(1);
  return row ?? null;
}

function parseTrackedCommunityInput(
  body: NewCommunityBody,
  existing?: typeof schema.trackedCommunities.$inferSelect
): { values: typeof schema.trackedCommunities.$inferInsert } | { error: string } {
  const subreddit = (body.subreddit ?? existing?.subreddit ?? '').replace(/^r\//i, '').trim();
  if (!subreddit) return { error: 'missing_subreddit' };
  const period = body.period ?? existing?.period ?? 'week';
  if (!isRedditPeriod(period)) return { error: 'invalid_period' };
  return {
    values: {
      id: existing?.id ?? crypto.randomUUID(),
      ownerId: existing?.ownerId ?? OPERATOR_OWNER,
      subreddit,
      prompt: body.prompt === undefined ? (existing?.prompt ?? null) : body.prompt,
      period,
      isPublic: body.isPublic ?? existing?.isPublic ?? false,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    },
  };
}

adminRoute.get('/communities/tracked', async (c) => {
  const database = db(c.env.DB);
  // Recent digests ship alongside the registry so the operator view renders in
  // one round trip. Unlike the public reads, this is not filtered on is_public.
  const [rows, digests] = await Promise.all([
    database
      .select()
      .from(schema.trackedCommunities)
      .orderBy(desc(schema.trackedCommunities.updatedAt)),
    database
      .select()
      .from(schema.communityDigestSnapshots)
      .orderBy(desc(schema.communityDigestSnapshots.snapshotDate))
      .limit(50),
  ]);
  return c.json({
    communities: rows.map(toTrackedCommunity),
    latestDigests: digests.map(toCommunityDigestSnapshot),
  });
});

adminRoute.post('/communities/tracked', async (c) => {
  const body = await adminSafeJson<NewCommunityBody>(c.req);
  const parsed = parseTrackedCommunityInput(body);
  if ('error' in parsed) return c.json({ error: parsed.error }, 400);

  const [row] = await db(c.env.DB)
    .insert(schema.trackedCommunities)
    .values(parsed.values)
    .returning();
  return c.json({ community: toTrackedCommunity(row) }, 201);
});

adminRoute.patch('/communities/tracked/:id', async (c) => {
  const existing = await getTrackedCommunity(c.env.DB, c.req.param('id'));
  if (!existing) return c.json({ error: 'not_found' }, 404);

  const body = await adminSafeJson<NewCommunityBody>(c.req);
  const parsed = parseTrackedCommunityInput(body, existing);
  if ('error' in parsed) return c.json({ error: parsed.error }, 400);

  const [row] = await db(c.env.DB)
    .update(schema.trackedCommunities)
    .set({ ...parsed.values, id: existing.id, updatedAt: new Date() })
    .where(eqOp(schema.trackedCommunities.id, existing.id))
    .returning();
  return c.json({ community: toTrackedCommunity(row) });
});

adminRoute.delete('/communities/tracked/:id', async (c) => {
  const existing = await getTrackedCommunity(c.env.DB, c.req.param('id'));
  if (!existing) return c.json({ error: 'not_found' }, 404);

  const database = db(c.env.DB);
  await database
    .delete(schema.communityDigestSnapshots)
    .where(eqOp(schema.communityDigestSnapshots.trackedCommunityId, existing.id));
  await database
    .delete(schema.trackedCommunities)
    .where(eqOp(schema.trackedCommunities.id, existing.id));
  return c.json({ ok: true });
});

adminRoute.post('/communities/tracked/:id/digests', async (c) => {
  const tracked = await getTrackedCommunity(c.env.DB, c.req.param('id'));
  if (!tracked) return c.json({ error: 'not_found' }, 404);

  const body = await adminSafeJson<NewDigestBody>(c.req);
  const summaryText = body.summaryText?.trim();
  if (!summaryText) {
    const row = await generateCommunityDigest({
      database: db(c.env.DB),
      env: c.env,
      tracked,
    });
    return c.json({ digest: toCommunityDigestSnapshot(row) }, 201);
  }
  const promptUsed = body.promptUsed?.trim() || tracked.prompt || '';
  if (!promptUsed) return c.json({ error: 'missing_prompt_used' }, 400);

  const [row] = await db(c.env.DB)
    .insert(schema.communityDigestSnapshots)
    .values({
      id: crypto.randomUUID(),
      trackedCommunityId: tracked.id,
      ownerId: tracked.ownerId,
      subreddit: tracked.subreddit,
      period: tracked.period,
      snapshotDate: body.snapshotDate ? new Date(body.snapshotDate) : new Date(),
      summaryText,
      summary: body.summary ?? null,
      promptUsed,
      sourceCount: Math.max(0, Math.floor(body.sourceCount ?? 0)),
      createdAt: new Date(),
    })
    .returning();

  return c.json({ digest: toCommunityDigestSnapshot(row) }, 201);
});
