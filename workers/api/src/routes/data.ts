import { sourceDocumentText } from '../lib/source-document-text';
import { Hono, type Context } from 'hono';
import { and, desc, eq, gte, inArray, like, lt, or, type SQL, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { briefDiscussionUrl, canonicalSourceUrl, istDay, istDayRange } from '@high-signal/shared';
import { db, type DB, schema } from '../db';
import { BriefArchiveUnavailable } from '../lib/brief-history-archive';
import { encodeKeysetCursor, decodeKeysetCursor, type KeysetCursor } from '../lib/cursor';
import {
  sourceKeyPagePlan,
  sourcePageWorthResolving,
  type SourceEventPageRow,
} from '../lib/source-event-page';
import { eventsRollupIsReady } from '../lib/events-rollup';
import {
  readHistoricalRecord,
  type HistoricalRecordBindings,
  type RecordProofRow,
} from '../lib/historical-record';
import { newsListInput } from '../lib/news-input';
import { enrichPublishedSignals, partitionPublishable } from '../lib/signal-quality';
import sourceCatalog from '../lib/source-catalog.json';
import { buildDiggAttention, tryGetPrecomputedSnapshot } from './brief/query';
import {
  observeStages,
  setServerTiming,
  timeServerStage,
  type ServerTimingEntry,
} from '../lib/server-timing';

type Env = HistoricalRecordBindings & { DB: D1Database; BRIEF_CACHE?: KVNamespace };

export const dataRoute = new Hono<{ Bindings: Env }>();

const SOURCE_FAMILY_ALIASES: Record<string, string> = {
  market: 'markets',
  'regulations-gov': 'regulations',
  package: 'packages',
  osv: 'packages',
};

const SOURCE_QUERY_ALIASES: Record<string, string[]> = {
  edgar: ['edgar'],
  markets: ['markets', 'market'],
  packages: ['packages', 'package', 'osv'],
  regulations: ['regulations', 'regulations-gov'],
};

const NON_MATERIAL_EVIDENCE_FAMILIES = new Set([
  'gdelt',
  'google-trends',
  'hackernews',
  'lobsters',
  'markets',
  'producthunt',
  'reddit',
  'techmeme',
]);

// Collapse `legistar:phoenix` / `macro-rates:fred:dgs10` to the catalog family.
function family(source: string): string {
  if (source.startsWith('edgar_')) return 'edgar';
  if (source.startsWith('china-news:') || source.startsWith('news:china-news-'))
    return 'china-news';
  if (source.startsWith('scmp:') || source.startsWith('news:scmp-')) return 'scmp';
  const first = (source || 'unknown').split(':', 1)[0]!;
  return SOURCE_FAMILY_ALIASES[first] ?? first;
}

export function isMaterialEvidenceInputSource(source: string): boolean {
  // Digg retrieval is a discovery pool. It becomes evidence only after the
  // semantic/origin gates create a verified candidate, so rejected retrievals
  // must not make the Daily Brief freshness receipt look current.
  if (source.startsWith('news:digg-verification:') || source.startsWith('news:mts-verification:'))
    return false;
  return !NON_MATERIAL_EVIDENCE_FAMILIES.has(family(source));
}

interface EvidenceInputAggregate {
  source: string;
  count: number;
  latestIngestedAt: number | null;
}

export function materialEvidenceInputReceipt(rows: EvidenceInputAggregate[]) {
  let count = 0;
  let latestIngestedAt = 0;
  for (const row of rows) {
    if (!isMaterialEvidenceInputSource(row.source)) continue;
    count += Number(row.count) || 0;
    latestIngestedAt = Math.max(latestIngestedAt, Number(row.latestIngestedAt) || 0);
  }
  return { count, latestIngestedAt };
}

async function loadMaterialEvidenceInputReceipt(
  database: ReturnType<typeof db>,
  range: { start: Date; end: Date }
) {
  const rows = await database
    .select({
      source: schema.events.source,
      count: sql<number>`count(*)`,
      latestIngestedAt: sql<number | null>`max(${schema.events.ingestedAt})`,
    })
    .from(schema.events)
    .where(and(gte(schema.events.ingestedAt, range.start), lt(schema.events.ingestedAt, range.end)))
    .groupBy(schema.events.source);
  return materialEvidenceInputReceipt(rows);
}

/**
 * Matches one catalog family against a raw `source` value.
 *
 * The column is a parameter so the identical predicate can run against
 * `events.source` or against the rollup's copy of the same raw values. Keeping
 * one definition is what makes the rollup-backed answer provably the same
 * answer as the live aggregate rather than a re-derivation of it.
 */
function sourceMatch(id: string, column: SQLiteColumn | SQL = schema.events.source) {
  if (id === 'china-news') {
    return or(like(column, 'china-news:%'), like(column, 'news:china-news-%'));
  }
  if (id === 'scmp') {
    return or(like(column, 'scmp:%'), like(column, 'news:scmp-%'));
  }
  const aliases = SOURCE_QUERY_ALIASES[id] ?? [id];
  const conditions = aliases.flatMap((alias) => [
    sql`${column} = ${alias}`,
    like(column, `${alias}:%`),
    sql`${column} GLOB ${`${alias}_*`}`,
  ]);
  return or(...conditions);
}

/**
 * GDELT history can sit months behind the newest unrelated event. Find its
 * current maximum with index seeks before walking the publication index. Both
 * lookups share one SQLite snapshot, including new sources and future dates.
 * All spellings matched by this family start with ASCII G or g. Stop after
 * 257 distinct-name steps and use the global maximum if the budget fills.
 */
function gdeltPublicationCeiling() {
  const matchesName = sourceMatch('gdelt', sql`names.source`);
  return sql<number>`(
    WITH RECURSIVE initials(lo, hi) AS (VALUES ('G', 'H'), ('g', 'h')),
    names(source, hi) AS (
      SELECT (SELECT min(source) FROM events WHERE source >= lo AND source < hi), hi FROM initials
      UNION ALL
      SELECT (SELECT min(e.source) FROM events e WHERE e.source > names.source AND e.source < names.hi), hi
      FROM names WHERE source IS NOT NULL LIMIT 257
    )
    SELECT CASE WHEN count(*) = 257 THEN (SELECT max(published_at) FROM events)
      ELSE max(CASE WHEN ${matchesName}
        THEN (SELECT max(e.published_at) FROM events e WHERE e.source = names.source) END)
    END FROM names
  )`;
}

function dayRange(date: string | undefined) {
  return date ? istDayRange(date) : null;
}

interface SourceAggregateRow {
  source: string;
  n: number;
  lastObserved: number | null;
  lastIngested: number | null;
  futureCount: number;
}

/**
 * Whole-table per-source aggregate. This is the original `/data/sources`
 * query, kept verbatim as the fallback for a database where migration 0025's
 * rollup has not been populated yet.
 */
function loadSourceAggregatesLive(database: DB) {
  return (
    database
      .select({
        source: schema.events.source,
        n: sql<number>`count(*)`,
        lastObserved: sql<
          number | null
        >`max(case when ${schema.events.publishedAt} <= unixepoch() then ${schema.events.publishedAt} end)`,
        lastIngested: sql<number | null>`max(${schema.events.ingestedAt})`,
        futureCount: sql<number>`sum(case when ${schema.events.publishedAt} > unixepoch() then 1 else 0 end)`,
      })
      .from(schema.events)
      // d1-scan: reviewed-unbounded issue=#145 reason=emergency fallback only when the cron-maintained rollup is unavailable
      .groupBy(schema.events.source) as Promise<SourceAggregateRow[]>
  );
}

/** The same numbers, read from the rollup the cron materializes. */
function loadSourceAggregatesFromRollup(database: DB) {
  return database
    .select({
      source: schema.eventsSourceRollup.source,
      n: schema.eventsSourceRollup.eventCount,
      lastObserved: schema.eventsSourceRollup.latestObservedAt,
      lastIngested: schema.eventsSourceRollup.lastIngestedAt,
      futureCount: schema.eventsSourceRollup.futureCount,
    })
    .from(schema.eventsSourceRollup) as Promise<SourceAggregateRow[]>;
}

/**
 * Prefers the rollup and falls back to the live aggregate. An empty rollup
 * means "never refreshed" or "no events at all"; both are answered correctly
 * by running the live query, so no readiness probe is needed here.
 */
async function loadSourceAggregates(database: DB): Promise<SourceAggregateRow[]> {
  try {
    const rollup = await loadSourceAggregatesFromRollup(database);
    if (rollup.length > 0) return rollup;
  } catch (error) {
    console.error('[data/sources] rollup unavailable, using live aggregate', error);
  }
  return loadSourceAggregatesLive(database);
}

interface SourceTotals {
  n: number;
  latestObservedAt: number | null;
  lastIngestedAt: number | null;
  futureCount: number | null;
  /**
   * How many raw `source` values the family spans, when the rollup answered.
   * Free — it falls out of the same aggregate — and it is what lets the
   * listing skip resolving a family it is not going to seek on.
   */
  sourceCount?: number;
  allRows?: number;
  resolvedSources?: string[] | null;
}

/** One family's stored-row totals, computed over `events`. */
async function readSourceTotalsLive(database: DB, where: SQL | undefined) {
  const [row] = await database
    .select({
      n: sql<number>`count(*)`,
      latestObservedAt: sql<
        number | null
      >`max(case when ${schema.events.publishedAt} <= unixepoch() then ${schema.events.publishedAt} end)`,
      lastIngestedAt: sql<number | null>`max(${schema.events.ingestedAt})`,
      futureCount: sql<number>`sum(case when ${schema.events.publishedAt} > unixepoch() then 1 else 0 end)`,
    })
    .from(schema.events)
    .where(where);
  return row as SourceTotals | undefined;
}

/**
 * The same totals folded out of the rollup. `sourceMatch` is reused verbatim
 * against the rollup's copy of the raw `source` values, so family membership
 * is decided by exactly the same predicate as the live query.
 */
async function readSourceTotalsFromRollup(
  database: DB,
  id: string
): Promise<SourceTotals | undefined> {
  // Small families always need their current source values. Resolve them in
  // the same read as totals, including arrivals beyond the rollup watermark.
  const inlineSources = sql<string | null>`CASE
    WHEN coalesce(sum(${schema.eventsSourceRollup.eventCount}), 0) <= ${SEEK_PLAN_MAX_ROWS}
      AND count(*) <= ${SEEK_PLAN_MAX_SOURCES}
    THEN (SELECT json_group_array(source) FROM (
      SELECT DISTINCT source FROM (${familySourcesSql(id)}) LIMIT ${SEEK_PLAN_MAX_SOURCES + 1}
    )) END`;
  try {
    return await selectSourceRollup(database, id, inlineSources);
  } catch {
    // The combined statement cannot identify whether totals or the optional
    // source lookup failed. Recover the original scan path if totals can still
    // be read, without attempting the failed source lookup a second time.
    console.warn('[data/sources/:id] combined source read failed, using totals and scan');
    const row = await selectSourceRollup(database, id, sql`NULL`);
    return row && { ...row, resolvedSources: null };
  }
}

async function selectSourceRollup(database: DB, id: string, sources: SQL<string | null>) {
  const [row] = await database
    .select({
      n: sql<number>`coalesce(sum(${schema.eventsSourceRollup.eventCount}), 0)`,
      latestObservedAt: sql<number | null>`max(${schema.eventsSourceRollup.latestObservedAt})`,
      lastIngestedAt: sql<number | null>`max(${schema.eventsSourceRollup.lastIngestedAt})`,
      futureCount: sql<number>`coalesce(sum(${schema.eventsSourceRollup.futureCount}), 0)`,
      sourceCount: sql<number>`count(*)`,
      sources,
      allRows: sql<number>`(SELECT coalesce(sum(event_count), 0) FROM events_source_rollup)`,
    })
    .from(schema.eventsSourceRollup)
    .where(sourceMatch(id, schema.eventsSourceRollup.source));
  if (!row) return undefined;
  const { sources: encoded, ...totals } = row;
  const resolved: (string | null)[] | null = encoded === null ? null : JSON.parse(encoded);
  return resolved?.every((value): value is string => typeof value === 'string')
    ? { ...totals, resolvedSources: resolved }
    : totals;
}

// ─── Paginating the per-source event listing ──────────────────────────────
//
// `sourceMatch` cannot use an index on `source`, and that is not fixable in
// place. Its three arms are three different operator classes — `=`, `LIKE`,
// `GLOB` — OR'd together, and SQLite's OR-to-index optimization needs *every*
// arm to be index-usable. `=` and `GLOB` are (GLOB is case-sensitive, so a
// literal prefix becomes a range constraint); `LIKE` is not, because it is
// case-insensitive by default and a BINARY index cannot answer it. Rewriting
// the `LIKE` arm as `GLOB` would make the whole predicate index-usable, but it
// would also make family matching case-sensitive — a change to which rows a
// public endpoint returns, and a break in the live/rollup equivalence
// migration 0025 relies on. So the predicate stays exactly as it is.
//
// What is fixable is not needing it as the access path. The rollup already
// materializes every raw `source` value, so a family can be resolved to a
// concrete list of them and the listing can then seek on `source` instead of
// walking the whole table in `published_at` order looking for matches.

/**
 * Rows the seek plan will materialize and sort before the time-ordered scan
 * becomes the cheaper option.
 *
 * The two plans cost roughly:
 *
 *     seek ≈ familyRows                             (index seek, then sort)
 *     scan ≈ tableRows / familyRows × pageSize      (walk newest-first,
 *                                                    discarding non-matches)
 *
 * which cross at `familyRows ≈ sqrt(tableRows × pageSize)`. At production's
 * 440,246 rows and a 50-row page that is ~4,700. Rounded to 5,000 — the two
 * curves cross shallowly, so the exact value barely matters.
 */
const SEEK_PLAN_MAX_ROWS = 5000;

/**
 * D1 allows at most 100 bound parameters per statement, and the listing query
 * also binds the date range, cursor position, limit, and offset alongside the
 * `IN` list. Families spanning more raw `source` values than this (`news`,
 * `ir`, `reddit` in production) would overflow the cap and fail the request,
 * so they keep the scan plan — a `?date=` request is already bounded by the
 * `published_at` index range.
 */
const SEEK_PLAN_MAX_SOURCES = 90;

/**
 * The listing seeks only when the resolved family is both small enough to
 * bind into an `IN` list (see SEEK_PLAN_MAX_SOURCES) and small enough to beat
 * the time-ordered scan. A single-source family always seeks — SQLite walks
 * the index already ordered by `published_at` and needs only an incremental
 * sort for `id`. Anything wider or larger keeps the scan plan, which `null`
 * signals to the caller. An empty resolution still returns `[]` when the
 * family is small, so "resolves to nothing" stays distinguishable from
 * "declined to seek" and the listing can short-circuit on `1 = 0`.
 */
export function seekPlanCandidates(resolved: string[] | null, total: number): string[] | null {
  if (resolved === null || resolved.length > SEEK_PLAN_MAX_SOURCES) return null;
  if (resolved.length !== 1 && total > SEEK_PLAN_MAX_ROWS) return null;
  return resolved;
}

/**
 * Resolves one catalog family to the raw `source` values it covers, or `null`
 * when the rollup cannot answer and the caller must fall back to scanning.
 *
 * Two arms, because the rollup is up to one cron interval behind:
 *
 *  - the rollup itself, which is one row per raw `source` value (~97 rows in
 *    production);
 *  - every `source` seen since the rollup's own ingest watermark, so a source
 *    value that first appeared *after* the last rebuild is still found. That
 *    arm is pinned to `events_ingested_at_idx` with `INDEXED BY`: left to
 *    itself SQLite reads `SELECT DISTINCT source` and picks the source-leading
 *    index, which scans the whole table. Pinning it also means a dropped index
 *    fails loudly instead of silently costing 440k row reads.
 *
 * Both arms filter with the same `sourceMatch`, so membership is decided by
 * one definition rather than a re-derivation of it — the same discipline
 * migration 0025 established between the live aggregate and the rollup.
 */
function familySourcesSql(id: string) {
  return sql`
      WITH state AS (
        SELECT max_ingested_at, rebuilt_at
        FROM events_rollup_state
        WHERE id = 1
        LIMIT 1
      )
      SELECT source FROM events_source_rollup
      WHERE (SELECT rebuilt_at FROM state) > 0
        AND ${sourceMatch(id, schema.eventsSourceRollup.source)}
      UNION ALL
      SELECT DISTINCT events.source FROM events INDEXED BY events_ingested_at_idx
      WHERE (SELECT rebuilt_at FROM state) > 0
        AND events.ingested_at >= (SELECT max_ingested_at FROM state)
        AND ${sourceMatch(id, schema.events.source)}
      UNION ALL
      SELECT NULL AS source
      WHERE NOT EXISTS (SELECT 1 FROM state WHERE rebuilt_at > 0)`;
}

async function resolveFamilySources(database: DB, id: string): Promise<string[] | null> {
  try {
    // Keep the rollup and its post-watermark supplement in one D1 statement.
    // The previous three sequential statements spent two extra D1 round trips;
    // the state CTE lets both data arms share one readiness check and watermark.
    const rows = await database.all<{ source: string | null }>(familySourcesSql(id));
    if (rows.some((row) => row.source === null)) return null;
    return [...new Set(rows.map((row) => row.source!))];
  } catch (error) {
    console.error('[data/sources/:id] source resolution unavailable, scanning', error);
    return null;
  }
}

/**
 * `WHERE` fragment for "strictly after this cursor" under
 * `ORDER BY published_at DESC, id DESC`.
 *
 * The `id` comparison is the whole point: without it the boundary between two
 * pages falls inside a `published_at` tie block whose internal order is
 * undefined, and rows are silently dropped or repeated.
 */
function keysetAfter(cursor: KeysetCursor): SQL | undefined {
  const at = new Date(cursor.publishedAt * 1000);
  return or(
    lt(schema.events.publishedAt, at),
    and(eq(schema.events.publishedAt, at), lt(schema.events.id, cursor.id))
  );
}

interface Sample {
  title: string | null;
  url: string;
  publishedAt: number;
}

interface CatalogSource {
  id: string;
  cadence: 'daily' | 'context' | 'weekly' | 'monthly' | 'on_demand' | 'manual' | 'parked';
  expectedRunCadenceHours: number | null;
}

interface SourceRun {
  source: string;
  startedAt: Date;
  finishedAt: Date | null;
  eventsFetched: number | null;
  errors: number | null;
}

const CATALOG_SOURCES = sourceCatalog.sources as CatalogSource[];
const DIAGNOSTIC_SOURCE_FAMILIES = new Set(CATALOG_SOURCES.map((source) => source.id));
export function diagnosticSourceFamily(id: string): string {
  if (DIAGNOSTIC_SOURCE_FAMILIES.has(id)) return id;
  return id === 'digg' || id === 'mts' ? 'attention' : 'other';
}
const SOURCE_STATUS_CACHE_TTL_SECONDS = 6 * 60 * 60;

export function sourceStatusCacheKey(sampleLimit: number) {
  return `data:sources:v2:samples:${sampleLimit}`;
}

export function sourceRunStatus(
  cadence: CatalogSource['cadence'],
  run: SourceRun | undefined
):
  | 'parked'
  | 'manual'
  | 'on_demand'
  | 'unknown'
  | 'failed'
  | 'success_empty'
  | 'success_with_data' {
  if (cadence === 'parked') return 'parked';
  if (cadence === 'manual') return 'manual';
  if (cadence === 'on_demand' && !run) return 'on_demand';
  if (!run) return 'unknown';
  if ((run.errors ?? 0) > 0) return 'failed';
  return (run.eventsFetched ?? 0) > 0 ? 'success_with_data' : 'success_empty';
}

export function resolveDailyDate(value: string | undefined, now = new Date()): string | null {
  if (value === undefined) return istDay(now);
  return istDayRange(value) ? value : null;
}

export function dailyEvidenceEvents(
  rows: Array<typeof schema.evidence.$inferSelect>,
  signalSlugs: ReadonlyMap<string, string>
) {
  return rows.map((row) => ({
    id: row.id,
    signalId: row.signalId,
    signalSlug: signalSlugs.get(row.signalId) ?? null,
    url: row.url,
    sourceType: row.sourceType,
    excerpt: row.excerpt,
    publishedAt: row.publishedAt,
  }));
}

/**
 * GET /data/daily — complete public dump of one IST day's published signals
 * and the canonical evidence events linked to those signals.
 */
dataRoute.get('/daily', async (c) => {
  const date = resolveDailyDate(c.req.query('date'));
  if (!date) return c.json({ error: 'invalid_date', expected: 'YYYY-MM-DD' }, 400);

  const range = dayRange(date)!;
  const database = db(c.env.DB);
  const rows = await database
    .select()
    .from(schema.signals)
    .where(
      and(
        eq(schema.signals.reviewStatus, 'published'),
        sql`${schema.signals.bodyMd} NOT LIKE '> _backfill_%'`,
        gte(schema.signals.publishedAt, range.start),
        lt(schema.signals.publishedAt, range.end)
      )
    )
    .orderBy(desc(schema.signals.publishedAt));

  const { published: signals, withheldCount } = partitionPublishable(
    await enrichPublishedSignals(c.env.DB, rows)
  );

  const evidenceInputReceipt = await loadMaterialEvidenceInputReceipt(database, range);

  const signalIds = signals.map((signal) => signal.id);
  const evidenceRows = signalIds.length
    ? await database
        .select()
        .from(schema.evidence)
        .where(inArray(schema.evidence.signalId, signalIds))
        .orderBy(desc(schema.evidence.publishedAt))
    : [];
  const slugs = new Map(signals.map((signal) => [signal.id, signal.slug]));
  const evidenceEvents = dailyEvidenceEvents(evidenceRows, slugs);
  const isToday = date === istDay();
  const archivedBrief = isToday
    ? null
    : await tryGetPrecomputedSnapshot(database, date, 'global').catch((error: unknown) => {
        if (error instanceof BriefArchiveUnavailable) return null;
        throw error;
      });
  const attention = isToday
    ? await buildDiggAttention(database)
    : {
        attentionLeaders: archivedBrief?.attentionLeaders ?? [],
        emergingBeforeMainstream: archivedBrief?.emergingBeforeMainstream ?? [],
        attentionEvidenceGaps: archivedBrief?.attentionEvidenceGaps ?? [],
      };
  const attentionObservationCount =
    attention.attentionLeaders.length +
    attention.emergingBeforeMainstream.length +
    attention.attentionEvidenceGaps.length;

  return c.json(
    {
      schemaVersion: '1',
      generatedAt: new Date().toISOString(),
      date,
      evidenceInputCount: evidenceInputReceipt.count,
      latestEvidenceInputAt: evidenceInputReceipt.latestIngestedAt
        ? new Date(evidenceInputReceipt.latestIngestedAt * 1000).toISOString()
        : null,
      signalCount: signals.length,
      withheldCount,
      evidenceEventCount: evidenceEvents.length,
      attentionObservationCount,
      attentionAvailable: isToday || archivedBrief?.attentionLeaders !== undefined,
      signals,
      evidenceEvents,
      attention,
    },
    200,
    { 'Cache-Control': 'public, max-age=60, s-maxage=300' }
  );
});

/**
 * GET /data/sources — catalog-complete stored-data and adapter-run status.
 * Representative samples are opt-in (`?samples=1..10`) to keep the default
 * public directory read cost bounded.
 */
dataRoute.get('/sources', async (c) => {
  const timings: ServerTimingEntry[] = [];
  const diagnostics = c.req.query('timing') === '1';
  const observeCache = diagnostics && c.req.query('cache') === 'observe';
  const useSharedCache = !diagnostics || observeCache;
  const sharedCache = c.env.BRIEF_CACHE;
  const requestedSamples = Number(c.req.query('samples') ?? 0);
  const limit = Math.min(Math.max(Number.isFinite(requestedSamples) ? requestedSamples : 0, 0), 10);
  const cacheKey = sourceStatusCacheKey(limit);
  if (observeCache) c.header('X-Source-Cache', sharedCache ? 'MISS' : 'UNAVAILABLE');
  observeStages(
    c.req.raw,
    timings,
    !useSharedCache ? 'BYPASS' : sharedCache ? 'MISS' : 'UNAVAILABLE'
  );
  if (useSharedCache && sharedCache) {
    try {
      const cached = await timeServerStage(timings, 'kv_read', () =>
        sharedCache.get(cacheKey, 'json')
      );
      if (cached) {
        observeStages(c.req.raw, timings, 'HIT');
        if (observeCache) c.header('X-Source-Cache', 'HIT');
        setServerTiming(c, timings, diagnostics);
        return c.json(cached, 200, {
          'Cache-Control': diagnostics ? 'private, no-store' : 'public, max-age=60, s-maxage=3600',
        });
      }
    } catch (error) {
      observeStages(c.req.raw, timings, 'ERROR');
      if (observeCache) c.header('X-Source-Cache', 'ERROR');
      console.error('[data/sources] shared cache read failed', error);
    }
  }
  const database = db(c.env.DB);
  const generatedAt = new Date().toISOString();

  // Aggregate stored rows, observation time, and ingestion time separately.
  // `published_at` may be a future effective/due date, so it cannot by itself
  // prove that a source is fresh or determine the latest browsable source day.
  // Served from the cron-maintained rollup, so these counts are at most one
  // cron interval (30 minutes) behind `events`.
  let rows: SourceAggregateRow[] = [];
  try {
    rows = await timeServerStage(timings, 'source_rollup', () => loadSourceAggregates(database));
  } catch {
    setServerTiming(c, timings, diagnostics);
    return c.json(
      {
        schemaVersion: '2',
        generatedAt,
        sources: CATALOG_SOURCES.map((source) => ({
          id: source.id,
          count: 0,
          lastAt: 0,
          latestObservedAt: 0,
          lastIngestedAt: 0,
          futureCount: 0,
          lastRunAt: 0,
          lastRunFinishedAt: 0,
          lastRunEventsFetched: 0,
          lastRunErrors: 0,
          runStatus: sourceRunStatus(source.cadence, undefined),
          cadence: source.cadence,
          samples: [],
        })),
        total: 0,
        available: false,
        samplesAvailable: false,
        uncataloguedSources: [],
      },
      200,
      { 'Cache-Control': 'private, no-store' }
    );
  }

  // Rank within each raw source before normalizing to a family. This prevents
  // high-volume feeds such as markets/GDELT from crowding every other family
  // out of the representative sample set.
  let recent: Array<{ source: string; title: string | null; url: string; publishedAt: number }> =
    [];
  let samplesAvailable = true;
  if (limit > 0) {
    try {
      const result = await c.env.DB.prepare(
        `WITH ranked AS (
           SELECT source, title, source_url AS url, published_at AS publishedAt,
                  row_number() OVER (
                    PARTITION BY source
                    ORDER BY CASE WHEN published_at <= unixepoch() THEN 0 ELSE 1 END,
                             published_at DESC
                  ) AS source_rank
           FROM events
         )
         SELECT source, title, url, publishedAt
         FROM ranked
         WHERE source_rank <= ?
         ORDER BY publishedAt DESC`
      )
        .bind(limit)
        .all();
      recent = (result.results ?? []) as typeof recent;
    } catch {
      samplesAvailable = false;
    }
  }

  let runRows: SourceRun[] = [];
  try {
    runRows = await timeServerStage(timings, 'ingest_runs', () =>
      database
        .select({
          source: schema.ingestRuns.source,
          startedAt: schema.ingestRuns.startedAt,
          finishedAt: schema.ingestRuns.finishedAt,
          eventsFetched: schema.ingestRuns.eventsFetched,
          errors: schema.ingestRuns.errors,
        })
        .from(schema.ingestRuns)
        .where(
          inArray(
            schema.ingestRuns.source,
            CATALOG_SOURCES.map((source) => source.id)
          )
        )
        .orderBy(desc(schema.ingestRuns.startedAt))
        .limit(1000)
    );
  } catch {
    // Event inventory remains useful when run receipts are temporarily absent.
  }

  const counts = new Map<
    string,
    { count: number; latestObservedAt: number; lastIngestedAt: number; futureCount: number }
  >();
  for (const r of rows) {
    const fam = family(r.source);
    const cur = counts.get(fam) ?? {
      count: 0,
      latestObservedAt: 0,
      lastIngestedAt: 0,
      futureCount: 0,
    };
    cur.count += Number(r.n) || 0;
    cur.latestObservedAt = Math.max(cur.latestObservedAt, Number(r.lastObserved) || 0);
    cur.lastIngestedAt = Math.max(cur.lastIngestedAt, Number(r.lastIngested) || 0);
    cur.futureCount += Number(r.futureCount) || 0;
    counts.set(fam, cur);
  }

  const samples = new Map<string, Sample[]>();
  for (const r of recent) {
    const fam = family(r.source);
    const arr = samples.get(fam) ?? [];
    if (arr.length < limit) {
      arr.push({
        title: r.title,
        url: r.url,
        publishedAt: Number(r.publishedAt),
      });
      samples.set(fam, arr);
    }
  }

  const latestRun = new Map<string, SourceRun>();
  for (const run of runRows) {
    if (!latestRun.has(run.source)) latestRun.set(run.source, run);
  }

  const catalogIds = new Set(CATALOG_SOURCES.map((source) => source.id));
  const sources = CATALOG_SOURCES.map((source) => {
    const stored = counts.get(source.id) ?? {
      count: 0,
      latestObservedAt: 0,
      lastIngestedAt: 0,
      futureCount: 0,
    };
    const run = latestRun.get(source.id);
    return {
      id: source.id,
      count: stored.count,
      // `lastAt` remains as a compatibility alias for existing clients.
      lastAt: stored.latestObservedAt,
      latestObservedAt: stored.latestObservedAt,
      lastIngestedAt: stored.lastIngestedAt,
      futureCount: stored.futureCount,
      lastRunAt: run ? Math.floor(run.startedAt.getTime() / 1000) : 0,
      lastRunFinishedAt: run?.finishedAt ? Math.floor(run.finishedAt.getTime() / 1000) : 0,
      lastRunEventsFetched: run?.eventsFetched ?? 0,
      lastRunErrors: run?.errors ?? 0,
      runStatus: sourceRunStatus(source.cadence, run),
      cadence: source.cadence,
      samples: samples.get(source.id) ?? [],
    };
  });

  const attentionSources = await timeServerStage(timings, 'attention', () =>
    loadAttentionSourceStatus(c.env.DB, limit)
  );
  const payload = {
    schemaVersion: '2',
    generatedAt,
    sources: [...sources, ...attentionSources],
    total: [...counts.values()].reduce((sum, source) => sum + source.count, 0),
    available: true,
    samplesAvailable,
    uncataloguedSources: [...counts.keys()].filter((id) => !catalogIds.has(id)).sort(),
  };
  if (useSharedCache && sharedCache) {
    try {
      await sharedCache.put(cacheKey, JSON.stringify(payload), {
        expirationTtl: SOURCE_STATUS_CACHE_TTL_SECONDS,
      });
    } catch (error) {
      console.error('[data/sources] shared cache write failed', error);
    }
  }
  setServerTiming(c, timings, diagnostics);
  return c.json(payload, 200, {
    'Cache-Control': diagnostics ? 'private, no-store' : 'public, max-age=60, s-maxage=3600',
  });
});

/**
 * GET /data/sources/:id — paginated raw events for one source family, newest
 * first. Powers the /data/[source] drill-in ("click on data to view it").
 * Matches the family and any `family:variant` sub-source (e.g. legistar:phoenix).
 *
 * Pagination is keyset-first: `?cursor=` walks a total order over
 * `(published_at, id)`. `?offset=` still works unchanged for existing callers,
 * but it is the weaker mode — it re-walks everything it skips, and its window
 * is only well defined because the `ORDER BY` now carries the `id` tiebreaker.
 *
 * Filters (`date`, `source`) are applied in SQL, never to a broad result set
 * in JS.
 */
dataRoute.get('/sources/:id', async (c) => {
  const timings: ServerTimingEntry[] = [];
  const diagnostics = c.req.query('timing') === '1';
  // Always timed: ordinary misses report these fixed-name stages to App Health.
  const stage = <T>(name: string, work: () => Promise<T>) => timeServerStage(timings, name, work);
  const id = c.req.param('id');
  const requestedLimit = Number(c.req.query('limit') ?? 50);
  const requestedOffset = Number(c.req.query('offset') ?? 0);
  const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 50, 1), 200);
  const date = c.req.query('date');
  const range = dayRange(date);
  if (date !== undefined && range === null) {
    return c.json({ error: 'invalid_date', expected: 'YYYY-MM-DD' }, 400);
  }
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor === undefined ? null : decodeKeysetCursor(rawCursor);
  if (rawCursor !== undefined && cursor === null) {
    return c.json({ error: 'invalid_cursor', expected: 'a cursor from a previous response' }, 400);
  }
  // A cursor already encodes the position, so `offset` is ignored alongside it
  // rather than compounding with it.
  const offset = cursor ? 0 : Math.max(Number.isFinite(requestedOffset) ? requestedOffset : 0, 0);
  // Narrows to one raw `source` value inside the family. An equality on an
  // indexed column, so it is a seek rather than a filter over a wide scan.
  const sourceFilter = c.req.query('source');
  const sourceFamily = diagnosticSourceFamily(id);
  observeStages(c.req.raw, timings, undefined, {
    sourceFamily,
    requestVariant: range
      ? sourceFilter
        ? 'date_source'
        : 'date'
      : sourceFilter
        ? 'source'
        : 'unfiltered',
    pageMode: cursor ? 'cursor' : offset > 0 ? 'offset' : 'first',
  });

  if (id === 'digg' || id === 'mts') {
    observeStages(c.req.raw, timings, undefined, { queryPlan: 'attention' });
    const response = await stage('attention_events', () =>
      attentionSourceEvents(c, id, {
        limit,
        offset,
        date: range ? date : undefined,
      })
    );
    setServerTiming(c, timings, diagnostics);
    return response;
  }

  const database = db(c.env.DB);
  const match = sourceMatch(id);
  const filters = [
    ...(range
      ? [gte(schema.events.publishedAt, range.start), lt(schema.events.publishedAt, range.end)]
      : []),
    ...(sourceFilter ? [eq(schema.events.source, sourceFilter)] : []),
  ];
  // Totals describe the filtered set, so `?source=`/`?date=` narrow them too.
  const where = filters.length ? and(match, ...filters) : match;

  let total = 0;
  let latestObservedAt = 0;
  let lastIngestedAt = 0;
  let futureCount = 0;
  let sourceCount: number | null = null;
  let allRows: number | null = null;
  let resolvedSources: string[] | null | undefined;
  try {
    // Unfiltered totals come from the cron-maintained rollup (at most 30
    // minutes behind); a `?date=` or `?source=` request still asks `events`
    // directly, because the rollup carries no per-day breakdown and a
    // single-source total is already an index seek.
    const row = await stage('source_totals', async () =>
      filters.length === 0 && (await eventsRollupIsReady(database, c.env.DB))
        ? readSourceTotalsFromRollup(database, id)
        : readSourceTotalsLive(database, where)
    );
    resolvedSources = row?.resolvedSources;
    total = Number(row?.n ?? 0);
    latestObservedAt = Number(row?.latestObservedAt ?? 0);
    lastIngestedAt = Number(row?.lastIngestedAt ?? 0);
    futureCount = Number(row?.futureCount ?? 0);
    sourceCount = row?.sourceCount === undefined ? null : Number(row.sourceCount);
    allRows = row?.allRows === undefined ? null : Number(row.allRows);
  } catch {
    setServerTiming(c, timings, diagnostics);
    return c.json(
      {
        id,
        date: range ? date : undefined,
        total: 0,
        latestObservedAt: 0,
        lastIngestedAt: 0,
        futureCount: 0,
        events: [],
        hasMore: false,
        nextCursor: null,
        available: false,
      },
      200,
      { 'Cache-Control': 'private, no-store' }
    );
  }

  // Plan choice. `?source=` is already a `source = ?` equality, so SQLite can
  // seek on `events_source_rollup_idx` without any help. Otherwise the family
  // is worth resolving to concrete source values only when seeking would beat
  // walking `published_at` — see SEEK_PLAN_MAX_ROWS.
  //
  // Rollup counts let shallow, large-family requests skip the source probe.
  // Deep offsets also account for the matches the scan would have to skip.
  let candidates: string[] | null = null;
  let keyPage: ReturnType<typeof sourceKeyPagePlan> = null;
  // Offset changes the scan cost: it must walk past skipped matches too.
  // Global size comes from the same small rollup read, without another trip.
  const preferKeyPage =
    total > SEEK_PLAN_MAX_ROWS &&
    sourcePageWorthResolving(sourceCount, total, allRows, offset + limit + 1);
  const worthResolving =
    !sourceFilter &&
    (total <= SEEK_PLAN_MAX_ROWS || sourceCount === null || sourceCount === 1 || preferKeyPage);
  if (worthResolving) {
    const resolved =
      resolvedSources === undefined
        ? await stage('family_resolution', () => resolveFamilySources(database, id))
        : resolvedSources;
    keyPage = preferKeyPage ? sourceKeyPagePlan(resolved, { limit, offset, range, cursor }) : null;
    candidates = keyPage ? resolved : seekPlanCandidates(resolved, total);
  }
  const access =
    candidates === null
      ? where
      : candidates.length === 0
        ? // The family covers no source at all; `1 = 0` keeps the shape without
          // an `IN ()` that SQLite would reject.
          sql`1 = 0`
        : and(inArray(schema.events.source, candidates), ...filters);
  observeStages(c.req.raw, timings, undefined, {
    queryPlan: sourceFilter
      ? 'seek'
      : candidates === null
        ? 'scan'
        : candidates.length === 0
          ? 'empty'
          : 'seek',
  });

  const cursorFilter = cursor ? keysetAfter(cursor) : undefined;
  // Only a stale, unfiltered GDELT scan pays for the ceiling lookup. The
  // rollup selects the plan; it never bounds which live events can be read.
  const staleGdeltScan =
    id === 'gdelt' &&
    !SOURCE_QUERY_ALIASES[id] &&
    total > SEEK_PLAN_MAX_ROWS &&
    offset <= 500 &&
    candidates === null &&
    !range &&
    !sourceFilter &&
    !cursor &&
    futureCount === 0 &&
    latestObservedAt > 0 &&
    latestObservedAt < Math.floor(Date.now() / 1000) - 7 * 86400;
  // One extra row decides `hasMore` exactly, instead of inferring it from a
  // `total` the rollup may have computed up to 30 minutes ago.
  const rows = await stage<SourceEventPageRow[]>('event_page', async () =>
    keyPage
      ? c.env.DB.prepare(keyPage.query)
          .bind(...keyPage.params)
          .all<SourceEventPageRow>()
          .then((result) => result.results)
      : database
          .select({
            id: schema.events.id,
            title: schema.events.title,
            content: schema.events.content,
            url: schema.events.sourceUrl,
            source: schema.events.source,
            entity: schema.events.primaryEntityId,
            publishedAt: schema.events.publishedAt,
          })
          .from(schema.events)
          .where(
            and(
              access,
              cursorFilter,
              staleGdeltScan
                ? sql`${schema.events.publishedAt} <= ${gdeltPublicationCeiling()}`
                : undefined
            )
          )
          // `id` is the unique tiebreaker. Without it a `LIMIT` over `published_at`
          // alone is not a well-defined window and pages overlap inside tie blocks.
          .orderBy(desc(schema.events.publishedAt), desc(schema.events.id))
          .limit(limit + 1)
          .offset(offset)
  );

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const events = page.map((r) => ({
    // `id` also feeds the keyset cursor and is the permalink key for
    // `/data/records/:id`, so a listed row can be inspected directly.
    id: r.id,
    title: r.title,
    content: r.content,
    url: r.url,
    source: r.source,
    entity: r.entity,
    publishedAt:
      r.publishedAt instanceof Date
        ? Math.floor(r.publishedAt.getTime() / 1000)
        : Number(r.publishedAt),
  }));

  const last = page.at(-1);
  setServerTiming(c, timings, diagnostics);
  return c.json({
    id,
    date: range ? date : undefined,
    total,
    latestObservedAt,
    lastIngestedAt,
    futureCount,
    events,
    hasMore,
    nextCursor:
      hasMore && last
        ? encodeKeysetCursor({
            publishedAt:
              last.publishedAt instanceof Date
                ? Math.floor(last.publishedAt.getTime() / 1000)
                : Number(last.publishedAt),
            id: last.id,
          })
        : null,
    available: true,
  });
});

const NEWS_FAMILIES = ['news', 'guardian', 'china-news', 'scmp', 'substack', 'ir', 'hkex', 'gdelt'];
const NEWS_SCAN_SIZE = 2_000;

interface NewsPageRow {
  id: string | null;
  source: string;
  url: string;
  title: string | null;
  entity: string | null;
  publishedAt: number;
  ingestedAt: number;
  canonicalUrl: string | null;
  documentFetchedAt: number | null;
  documentHash: string | null;
  scanId: string | null;
  scanPublishedAt: number;
}

dataRoute.get('/news', async (c) => {
  const params = c.req.query();
  const parsed = newsListInput.safeParse({
    ...params,
    limit: params['limit'] === undefined ? undefined : Number(params['limit']),
  });
  if (!parsed.success) return c.json({ error: 'invalid_news_filters' }, 400);
  const { since, until, source, query, cursor: rawCursor, limit } = parsed.data;
  const startMs = since === undefined ? null : Date.parse(since);
  const endMs = until === undefined ? null : Date.parse(until);
  if (startMs !== null && endMs !== null && startMs >= endMs) {
    return c.json({ error: 'invalid_date_range' }, 400);
  }
  const cursor = rawCursor ? decodeKeysetCursor(rawCursor) : null;
  if (rawCursor && !cursor) return c.json({ error: 'invalid_cursor' }, 400);
  if (
    source &&
    !NEWS_FAMILIES.some(
      (id) => source === id || source.startsWith(`${id}:`) || source.startsWith(`${id}_`)
    )
  ) {
    return c.json({ error: 'unsupported_news_source' }, 400);
  }

  const matchingFamilies = source && NEWS_FAMILIES.includes(source) ? [source] : NEWS_FAMILIES;
  const exactSource = source && !NEWS_FAMILIES.includes(source) ? source : undefined;
  const scope = or(...matchingFamilies.map((id) => sourceMatch(id, schema.events.source)));
  // Keep the ordered index walk bounded even when a term has no matches across
  // the archive. A sparse page can resume after the last inspected record.
  const dateAndSource = and(
    startMs === null ? undefined : sql`published_at >= ${Math.ceil(startMs / 1000)}`,
    endMs === null ? undefined : sql`published_at < ${Math.ceil(endMs / 1000)}`,
    cursor ? sql`(published_at, id) < (${cursor.publishedAt}, ${cursor.id})` : undefined,
    exactSource ? sql`source = ${exactSource}` : undefined
  );
  const search = query
    ? sql`AND (
        instr(lower(events.title), lower(${query})) > 0
        OR instr(lower(events.content), lower(${query})) > 0
        OR instr(lower(events.primary_entity_id), lower(${query})) > 0
        OR EXISTS (
          SELECT 1 FROM entities
          WHERE entities.id = events.primary_entity_id
            AND instr(lower(entities.name), lower(${query})) > 0
        )
      )`
    : sql.empty();

  let rows: NewsPageRow[];
  try {
    rows = await db(c.env.DB).all<NewsPageRow>(sql`
      WITH scanned AS MATERIALIZED (
        SELECT id, published_at FROM events
        ${dateAndSource ? sql`WHERE ${dateAndSource}` : sql.empty()}
        ORDER BY published_at DESC, id DESC LIMIT ${NEWS_SCAN_SIZE + 1}
      ),
      tail AS (
        SELECT id, published_at FROM scanned
        ORDER BY published_at DESC, id DESC LIMIT 2 OFFSET ${NEWS_SCAN_SIZE - 1}
      ),
      page AS MATERIALIZED (
        SELECT events.id, events.source, events.source_url AS url, events.title,
          events.primary_entity_id AS entity, events.published_at AS publishedAt,
          events.ingested_at AS ingestedAt, events.source_document_id
        FROM scanned CROSS JOIN events ON events.id = scanned.id
        WHERE ${scope}
          AND scanned.id IS NOT (
            SELECT id FROM tail ORDER BY published_at DESC, id DESC LIMIT 1 OFFSET 1
          )
          ${search}
        ORDER BY scanned.published_at DESC, scanned.id DESC LIMIT ${limit + 1}
      )
      SELECT page.id, page.source, page.url, page.title, page.entity, page.publishedAt, page.ingestedAt,
        source_documents.canonical_url AS canonicalUrl,
        source_documents.fetched_at AS documentFetchedAt, source_documents.raw_hash AS documentHash,
        checkpoint.id AS scanId, checkpoint.published_at AS scanPublishedAt
      FROM (SELECT 1)
      LEFT JOIN (
        SELECT id, published_at FROM tail WHERE (SELECT count(*) FROM tail) = 2
        ORDER BY published_at DESC, id DESC LIMIT 1
      ) AS checkpoint ON true
      LEFT JOIN page ON true
      LEFT JOIN source_documents ON source_documents.id = page.source_document_id
      ORDER BY page.publishedAt DESC, page.id DESC
    `);
  } catch (error) {
    console.error('[data/news] archive unavailable', error);
    return c.json({ error: 'news_unavailable' }, 503, { 'Cache-Control': 'private, no-store' });
  }

  const checkpoint = rows[0];
  const items = rows
    .filter((row) => row.id !== null)
    .slice(0, limit)
    .map(({ scanId: _scanId, scanPublishedAt: _scanPublishedAt, ...item }) => ({
      ...item,
      storyKey: canonicalSourceUrl(item.canonicalUrl ?? item.url),
    }));
  const last = items.at(-1);
  const next =
    rows.length > limit && last?.id
      ? { id: last.id, publishedAt: last.publishedAt }
      : checkpoint?.scanId
        ? { id: checkpoint.scanId, publishedAt: checkpoint.scanPublishedAt }
        : null;
  return c.json(
    { items, hasMore: next !== null, nextCursor: next ? encodeKeysetCursor(next) : null },
    200,
    { 'Cache-Control': 'private, no-store' }
  );
});

/** Cap the retained text included in a public record response. */
const RETAINED_TEXT_MAX = 12_000;

function epochSeconds(value: Date | number | null): number | null {
  if (value == null) return null;
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  return Number(value);
}

function recordSourceReferences(
  source: string,
  sourceUrl: string,
  canonicalUrl: string | null,
  discussionUrl: string | null
) {
  const references = [{ url: sourceUrl, source, role: 'source' }];
  if (canonicalUrl && canonicalUrl !== sourceUrl) {
    references.push({ url: canonicalUrl, source, role: 'canonical' });
  }
  if (discussionUrl && discussionUrl !== sourceUrl && discussionUrl !== canonicalUrl) {
    const source = new URL(discussionUrl).hostname === 'x.com' ? 'x' : 'hackernews';
    references.push({ url: discussionUrl, source, role: 'discussion' });
  }
  return references.filter(
    ({ url }) => URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
  );
}

function mismatchedWeatherReceipt(row: {
  source: string;
  url: string;
  content: string | null;
  retainedText: string | null;
}): boolean {
  // Older weather records shared a document even when they described separate alerts.
  return (
    row.source === 'us-gov-api:noaa-weather' &&
    /^https?:\/\/(?:www\.)?weather\.gov\/?$/i.test(row.url) &&
    row.content !== null &&
    row.retainedText !== null &&
    row.content.trim().length > 0 &&
    row.retainedText.trim().length > 0 &&
    row.content.replace(/\s+/g, ' ').trim() !== row.retainedText.replace(/\s+/g, ' ').trim()
  );
}

/**
 * GET /data/records/:id — one retained `events` row with the text retained in
 * `source_documents`, its catalog family, and its resolved entity. This is the
 * permalink the Daily Brief's ranked stories and the source-browser rows point
 * at, so a reader can inspect the record behind a citation rather than only
 * the external URL.
 */
dataRoute.get('/records/:id', async (c) => {
  const id = c.req.param('id');
  const database = db(c.env.DB);
  let row: RecordProofRow | undefined;
  try {
    [row] = await database
      .select({
        id: schema.events.id,
        source: schema.events.source,
        url: schema.events.sourceUrl,
        title: schema.events.title,
        content: schema.events.content,
        entity: schema.events.primaryEntityId,
        entityName: schema.entities.name,
        publishedAt: schema.events.publishedAt,
        ingestedAt: schema.events.ingestedAt,
        retainedText: sourceDocumentText,
        documentFetchedAt: schema.sourceDocuments.fetchedAt,
        documentHash: schema.sourceDocuments.rawHash,
        discussionUrl: sql<unknown>`case when json_valid(${schema.sourceDocuments.parsedFields})
          then json_extract(${schema.sourceDocuments.parsedFields}, '$.discussionUrl') end`,
        canonicalUrl: schema.sourceDocuments.canonicalUrl,
      })
      .from(schema.events)
      .leftJoin(schema.entities, eq(schema.events.primaryEntityId, schema.entities.id))
      .leftJoin(
        schema.sourceDocuments,
        eq(schema.events.sourceDocumentId, schema.sourceDocuments.id)
      )
      .where(eq(schema.events.id, id))
      .limit(1);
    if (!row) row = await readHistoricalRecord(c.env, id);
  } catch {
    return c.json({ id, available: false }, 200, { 'Cache-Control': 'private, no-store' });
  }
  const cacheControl =
    c.env.HISTORICAL_RECORD_GENERATION && c.env.HISTORICAL_RECORD_OBJECTS
      ? 'private, no-store'
      : 'public, max-age=60, s-maxage=300';
  if (!row)
    return c.json(
      { error: 'not_found', id },
      404,
      cacheControl === 'private, no-store' ? { 'Cache-Control': cacheControl } : {}
    );
  const sharedWeatherMismatch = mismatchedWeatherReceipt(row);
  const retainedText = sharedWeatherMismatch ? null : row.retainedText;
  const canonicalUrl = sharedWeatherMismatch ? null : row.canonicalUrl;
  const discussionUrl = sharedWeatherMismatch ? null : briefDiscussionUrl(row.discussionUrl);
  return c.json(
    {
      id: row.id,
      source: row.source,
      family: family(row.source),
      url: row.url,
      canonicalUrl,
      storyKey: canonicalSourceUrl(canonicalUrl ?? row.url),
      sourceReferences: recordSourceReferences(row.source, row.url, canonicalUrl, discussionUrl),
      title: row.title,
      content: row.content,
      retainedText: retainedText ? retainedText.slice(0, RETAINED_TEXT_MAX) : null,
      retainedTextTruncated: retainedText !== null && retainedText.length > RETAINED_TEXT_MAX,
      ...(sharedWeatherMismatch
        ? { retainedTextUnavailableReason: 'legacy_shared_document_mismatch' }
        : {}),
      entity: row.entity,
      entityName: row.entityName,
      publishedAt: epochSeconds(row.publishedAt),
      ingestedAt: epochSeconds(row.ingestedAt),
      documentFetchedAt: sharedWeatherMismatch ? null : epochSeconds(row.documentFetchedAt),
      documentHash: sharedWeatherMismatch ? null : row.documentHash,
      available: true,
    },
    200,
    { 'Cache-Control': cacheControl }
  );
});

async function loadAttentionSourceStatus(d1: D1Database, sampleLimit: number) {
  type AttentionSourceStatus = {
    id: 'digg' | 'mts';
    count: number;
    lastAt: number;
    latestObservedAt: number;
    lastIngestedAt: number;
    futureCount: number;
    lastRunAt: number;
    lastRunFinishedAt: number;
    lastRunEventsFetched: number;
    lastRunErrors: number;
    runStatus: 'unknown' | 'success_empty' | 'success_with_data';
    cadence: 'half_hourly';
    samples: Sample[];
  };
  const definitions = [
    {
      id: 'digg' as const,
      table: 'digg_clusters',
      idColumn: 'short_id',
      titleColumn: 'title',
      urlColumn: 'canonical_digg_url',
    },
    {
      id: 'mts' as const,
      table: 'mts_situations',
      idColumn: 'situation_id',
      titleColumn: 'title',
      urlColumn: 'canonical_mts_url',
    },
  ];
  return Promise.all(
    definitions.map(async (definition): Promise<AttentionSourceStatus> => {
      try {
        const aggregate = await d1
          .prepare(
            `SELECT COUNT(*) n, COALESCE(MAX(first_seen_at), 0) latest_observed_at,
                  COALESCE(MAX(retrieved_at), 0) last_ingested_at
           FROM ${definition.table}`
          )
          .first<{ n: number; latest_observed_at: number; last_ingested_at: number }>();
        const samples =
          sampleLimit > 0
            ? await d1
                .prepare(
                  `SELECT ${definition.titleColumn} title, ${definition.urlColumn} url,
                        first_seen_at publishedAt
                 FROM ${definition.table}
                 ORDER BY first_seen_at DESC, ${definition.idColumn} DESC LIMIT ?`
                )
                .bind(sampleLimit)
                .all<Sample>()
            : { results: [] };
        const count = Number(aggregate?.n ?? 0);
        const latestObservedAt = Number(aggregate?.latest_observed_at ?? 0);
        const lastIngestedAt = Number(aggregate?.last_ingested_at ?? 0);
        return {
          id: definition.id,
          count,
          lastAt: latestObservedAt,
          latestObservedAt,
          lastIngestedAt,
          futureCount: 0,
          lastRunAt: lastIngestedAt,
          lastRunFinishedAt: lastIngestedAt,
          lastRunEventsFetched: count,
          lastRunErrors: 0,
          runStatus: count > 0 ? 'success_with_data' : 'success_empty',
          cadence: 'half_hourly',
          samples: samples.results ?? [],
        };
      } catch {
        return {
          id: definition.id,
          count: 0,
          lastAt: 0,
          latestObservedAt: 0,
          lastIngestedAt: 0,
          futureCount: 0,
          lastRunAt: 0,
          lastRunFinishedAt: 0,
          lastRunEventsFetched: 0,
          lastRunErrors: 0,
          runStatus: 'unknown',
          cadence: 'half_hourly',
          samples: [],
        };
      }
    })
  );
}

async function attentionSourceEvents(
  c: Context<{ Bindings: Env }>,
  id: 'digg' | 'mts',
  options: { limit: number; offset: number; date?: string }
) {
  const definition =
    id === 'digg'
      ? {
          table: 'digg_clusters',
          idColumn: 'short_id',
          titleColumn: 'title',
          urlColumn: 'canonical_digg_url',
        }
      : {
          table: 'mts_situations',
          idColumn: 'situation_id',
          titleColumn: 'title',
          urlColumn: 'canonical_mts_url',
        };
  const dateFilter = options.date
    ? `WHERE first_seen_at >= unixepoch(?) AND first_seen_at < unixepoch(?, '+1 day')`
    : '';
  const dateBindings = options.date ? [options.date, options.date] : [];
  try {
    const aggregate = await c.env.DB.prepare(
      `SELECT COUNT(*) n, COALESCE(MAX(first_seen_at), 0) latest_observed_at,
              COALESCE(MAX(retrieved_at), 0) last_ingested_at
       FROM ${definition.table} ${dateFilter}`
    )
      .bind(...dateBindings)
      .first<{ n: number; latest_observed_at: number; last_ingested_at: number }>();
    const rows = await c.env.DB.prepare(
      `SELECT ${definition.idColumn} id, ${definition.titleColumn} title,
              ${definition.urlColumn} url, primary_entity_id entity,
              first_seen_at published_at
       FROM ${definition.table} ${dateFilter}
       ORDER BY first_seen_at DESC, ${definition.idColumn} DESC LIMIT ? OFFSET ?`
    )
      .bind(...dateBindings, options.limit + 1, options.offset)
      .all<{
        id: string;
        title: string;
        url: string;
        entity: string | null;
        published_at: number;
      }>();
    const page = rows.results ?? [];
    const hasMore = page.length > options.limit;
    const visible = hasMore ? page.slice(0, options.limit) : page;
    return c.json({
      id,
      date: options.date,
      total: Number(aggregate?.n ?? 0),
      latestObservedAt: Number(aggregate?.latest_observed_at ?? 0),
      lastIngestedAt: Number(aggregate?.last_ingested_at ?? 0),
      futureCount: 0,
      events: visible.map((row) => ({
        title: row.title,
        content: null,
        url: row.url,
        source: id,
        entity: row.entity,
        publishedAt: Number(row.published_at),
      })),
      hasMore,
      nextCursor: null,
      available: true,
    });
  } catch {
    return c.json(
      {
        id,
        date: options.date,
        total: 0,
        latestObservedAt: 0,
        lastIngestedAt: 0,
        futureCount: 0,
        events: [],
        hasMore: false,
        nextCursor: null,
        available: false,
      },
      200,
      { 'Cache-Control': 'private, no-store' }
    );
  }
}
