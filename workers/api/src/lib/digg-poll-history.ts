import { sha16 } from './ids';

const RAW_LIMIT = 1_048_576;
const ENVELOPE_LIMIT = 1_048_576;

export interface Poll {
  feedKind: string;
  feedUrl: string;
  generatedAt: number | null;
  retrievedAt: number;
  rawPayloadHash: string;
  rawPayload: Record<string, unknown>;
}

export interface Observation {
  id: string;
  short_id: string;
  position: number | null;
  position_delta: number | null;
  peak_position: number | null;
  distinct_account_count: number;
  attention_metrics: string;
  raw_payload_hash: string;
  raw_payload: string;
}

type Archived = Omit<Observation, 'raw_payload'> & { source_index: number };

async function inflate(base64: unknown): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof base64 !== 'string' || base64.length > ENVELOPE_LIMIT) return null;
  try {
    const zipped = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const reader = new Response(zipped)
      .body!.pipeThrough(new DecompressionStream('gzip'))
      .getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > RAW_LIMIT) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function clustersFromEnvelope(
  poll: Poll
): Promise<{ clusters: unknown[]; sha256: string } | null> {
  if (!poll.rawPayload || typeof poll.rawPayload !== 'object' || Array.isArray(poll.rawPayload))
    return null;
  const { format, base64 } = poll.rawPayload;
  if (format !== 'high-signal-digg-gzip-v1') return null;
  const bytes = await inflate(base64);
  if (!bytes) return null;
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    // The producer's logical hash covers Python canonical JSON, which can differ
    // from the exact serialized bytes preserved inside an older gzip wrapper.
    const sha256 = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return Array.isArray(parsed?.clusters) ? { clusters: parsed.clusters, sha256 } : null;
  } catch {
    return null;
  }
}

type History = { source_sha256: string; rows_gzip: string };

async function historyRows(history: History): Promise<Archived[]> {
  const bytes = await inflate(history.rows_gzip);
  if (!bytes) throw new Error('Invalid archived Digg observations');
  const rows = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(rows)) throw new Error('Invalid archived Digg observations');
  return rows;
}

export async function archiveObservations(
  poll: Poll,
  rows: Observation[]
): Promise<{ history: History; ids: string[] } | null> {
  const source = await clustersFromEnvelope(poll);
  if (!source) return null;
  const positions = new Map(source.clusters.map((item, index) => [JSON.stringify(item), index]));
  const seen = new Set<string>();
  const archived: Archived[] = [];
  for (const { raw_payload, ...row } of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const index = positions.get(raw_payload);
    if (index !== undefined) archived.push({ ...row, source_index: index });
  }
  if (!archived.length) return null;
  const records = new TextEncoder().encode(JSON.stringify(archived));
  if (records.byteLength > RAW_LIMIT) return null;
  try {
    const zipped = await new Response(
      new Response(records).body!.pipeThrough(new CompressionStream('gzip'))
    ).arrayBuffer();
    const rows_gzip = btoa(
      Array.from(new Uint8Array(zipped), (byte) => String.fromCharCode(byte)).join('')
    );
    return {
      history: { source_sha256: source.sha256, rows_gzip },
      ids: archived.map((row) => row.id),
    };
  } catch {
    return null;
  }
}

/** Recover the original individual SQL row, including serialized JSON and derived rank delta. */
export async function restorePollObservations(poll: Poll) {
  const history = poll.rawPayload['cluster_history_v1'] as History | undefined;
  if (history === undefined || poll.rawPayload['format'] !== 'high-signal-digg-gzip-v1') return [];
  const source = await clustersFromEnvelope(poll);
  if (!source || source.sha256 !== history?.source_sha256)
    throw new Error('Invalid archived Digg source');
  return (await historyRows(history)).map((row: Archived) => {
    const { source_index, ...fields } = row;
    if (
      !Number.isInteger(source_index) ||
      source_index < 0 ||
      source_index >= source.clusters.length
    )
      throw new Error('Invalid archived Digg source index');
    return {
      ...fields,
      feed_kind: poll.feedKind,
      retrieved_at: poll.retrievedAt,
      generated_at: poll.generatedAt,
      raw_payload: JSON.stringify(source.clusters[source_index]),
    };
  });
}

const feedInsert = `INSERT INTO digg_feed_snapshots
  (id,feed_kind,feed_url,generated_at,retrieved_at,raw_payload_hash,raw_payload)
  VALUES(?,?,?,?,?,?,`;

/** Keep the first committed history for a slot and use individual rows for any uncovered IDs. */
export async function persistPollHistory(db: D1Database, poll: Poll, rows: Observation[]) {
  const id = await sha16(`digg-feed:${poll.feedKind}:${poll.retrievedAt}:${poll.rawPayloadHash}`);
  const values = [
    id,
    poll.feedKind,
    poll.feedUrl,
    poll.generatedAt,
    poll.retrievedAt,
    poll.rawPayloadHash,
  ];
  // The gzip wrapper contains transport metadata. Its source is the inner gzip bytes.
  // Never accept a sender-supplied history as content we have verified and stored.
  const clean = { ...poll.rawPayload };
  if (clean['format'] === 'high-signal-digg-gzip-v1') delete clean['cluster_history_v1'];
  const raw = JSON.stringify(clean);
  const archive = await archiveObservations(poll, rows);
  const withHistory = archive
    ? JSON.stringify({ ...clean, cluster_history_v1: archive.history })
    : null;
  // Two concurrent writers can observe the same slot. Only the first feed holds a sidecar.
  const statement = db.prepare(`${feedInsert}CASE WHEN ? IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM digg_feed_snapshots WHERE feed_kind=? AND retrieved_at=?
    ) THEN ? ELSE ? END) ON CONFLICT DO NOTHING
    RETURNING (json_extract(raw_payload,'$.format')='high-signal-digg-gzip-v1' AND json_type(raw_payload,'$.cluster_history_v1.rows_gzip')='text') AS packed`);
  const candidate =
    withHistory && new TextEncoder().encode(withHistory).length <= ENVELOPE_LIMIT
      ? withHistory
      : null;
  const inserted = await statement
    .bind(...values, candidate !== null ? 1 : null, poll.feedKind, poll.retrievedAt, candidate, raw)
    .first<{ packed: number | null }>();
  let covered: Set<string>;
  if (inserted?.packed === 1) {
    covered = new Set(archive?.ids);
  } else {
    // A retry can follow the committed feed before its normalized cluster writes finish.
    const existing = await db
      .prepare(`SELECT json_extract(raw_payload,'$.cluster_history_v1') AS history
      FROM digg_feed_snapshots WHERE feed_kind=? AND retrieved_at=? AND json_extract(raw_payload,'$.format')='high-signal-digg-gzip-v1' AND json_type(raw_payload,'$.cluster_history_v1.rows_gzip')='text' LIMIT 1`)
      .bind(poll.feedKind, poll.retrievedAt)
      .first<string>('history');
    covered = new Set();
    if (existing) {
      try {
        const stored = await historyRows(JSON.parse(existing));
        for (const row of stored) covered.add(row.id);
      } catch {
        // A damaged or pre-existing untrusted wrapper cannot prove coverage.
        // Preserve the submitted observations through the individual-row path.
        covered.clear();
      }
    }
  }
  return rows
    .filter((row) => !covered.has(row.id))
    .map((row) =>
      db
        .prepare(`INSERT INTO digg_cluster_snapshots
      (id, short_id, feed_kind, generated_at, retrieved_at, position, position_delta,
       peak_position, distinct_account_count, attention_metrics, raw_payload_hash, raw_payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .bind(
          row.id,
          row.short_id,
          poll.feedKind,
          poll.generatedAt,
          poll.retrievedAt,
          row.position,
          row.position_delta,
          row.peak_position,
          row.distinct_account_count,
          row.attention_metrics,
          row.raw_payload_hash,
          row.raw_payload
        )
    );
}
