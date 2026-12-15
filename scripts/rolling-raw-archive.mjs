// Owner-local preparation for seven-day retention. The D1 binding is read-only
// here. Any separate retire step must confirm current citation and row state.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { runArchiveCli } from './rolling-raw-archive-driver.mjs';

const tables = {
  events: {
    clock: 'ingested_at',
    index: 'events_ingested_at_idx',
    tie: 'id',
    dates: ['published_at', 'ingested_at'],
  },
  source_documents: {
    clock: 'fetched_at',
    index: 'source_documents_fetched_idx',
    tie: 'rowid',
    dates: ['published_at', 'fetched_at', 'created_at'],
  },
};
const FIELD = /^[a-z][a-z0-9_]*$/;
const digest = (v) => createHash('sha256').update(v).digest('hex');
const WEEK = 7 * 24 * 60 * 60;
const MAX_SEGMENT = 8 * 1024 * 1024;

export function initArchiveLedger(ledger, scope) {
  if (typeof scope !== 'string' || scope.length < 1)
    throw new Error('Pin the ledger to a database and bucket');
  const app = ledger.prepare('PRAGMA application_id').get().application_id;
  const expected = 0x48535241;
  if (app !== expected) {
    if (app !== 0 || ledger.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw new Error('Use a dedicated archive ledger');
    ledger.exec('PRAGMA application_id=1213420097');
  }
  ledger.exec(`
    CREATE TABLE IF NOT EXISTS archive_scope (singleton INTEGER PRIMARY KEY CHECK(singleton=1),scope TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archive_cursors (
      feed TEXT, phase TEXT, epoch INTEGER, tie, PRIMARY KEY(feed, phase)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS archive_deferred (
      feed TEXT,id TEXT,due INTEGER NOT NULL,PRIMARY KEY(feed,id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS archive_due ON archive_deferred(feed,due);
    CREATE TABLE IF NOT EXISTS archive_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, object_key TEXT NOT NULL, packed BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS archive_segments (
      object_key TEXT PRIMARY KEY, packed_sha TEXT NOT NULL, packed_bytes INTEGER NOT NULL,
      raw_bytes INTEGER NOT NULL, rows INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS archive_rows (
      feed TEXT, id TEXT, revision TEXT NOT NULL, object_key TEXT NOT NULL,
      slot INTEGER NOT NULL, PRIMARY KEY(feed,id)
    ) WITHOUT ROWID;
  `);
  ledger.prepare('INSERT OR IGNORE INTO archive_scope VALUES (1,?)').run(scope);
  if (ledger.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get().scope !== scope)
    throw new Error('Ledger belongs to different storage');
}

export async function verifyArchiveObject(bucket, key, packedHash, packedBytes, expected) {
  const object = await bucket.get(key);
  if (!object || object.size !== packedBytes || packedBytes > MAX_SEGMENT) {
    throw new Error('Archive object missing or outside its byte bound');
  }
  const bytes = new Uint8Array(packedBytes);
  let position = 0;
  for await (const part of object.body) {
    if (position + part.byteLength > packedBytes)
      throw new Error('Stored body exceeds its declared size');
    bytes.set(part, position);
    position += part.byteLength;
  }
  if (
    position !== packedBytes ||
    digest(bytes) !== packedHash ||
    !gunzipSync(bytes, { maxOutputLength: MAX_SEGMENT }).equals(expected)
  ) {
    throw new Error('Private archive readback mismatch');
  }
}

async function storeRows(ledger, bucket, feed, columns, rows, remainingBytes) {
  if (!rows.length) return 0;
  const raw = Buffer.from(
    JSON.stringify({
      version: 2,
      table: feed,
      columns,
      rows: rows.map((r) => r.values),
      linkedDocumentUrls: rows.map((r) => r.linkedDocumentUrl),
    })
  );
  if (raw.length > MAX_SEGMENT)
    throw new Error('Archive page too large; retry with a smaller page');
  const packed = gzipSync(raw),
    hash = digest(packed);
  if (packed.length > MAX_SEGMENT) throw new Error('Compressed archive page too large');
  if (packed.length > remainingBytes) return null;
  const key = `v2/segments/${feed}/${hash}.json.gz`;
  // The same bytes can already exist after a crash between R2 and the local commit.
  await bucket.put(key, packed, { onlyIf: { etagDoesNotMatch: '*' } });
  await verifyArchiveObject(bucket, key, hash, packed.length, raw);
  ledger
    .prepare('INSERT OR IGNORE INTO archive_segments VALUES (?,?,?,?,?)')
    .run(key, hash, packed.length, raw.length, rows.length);
  // Keep verified bytes until the publication-aware mover acknowledges this batch.
  ledger.prepare('INSERT INTO archive_outbox(object_key,packed) VALUES (?,?)').run(key, packed);
  const save = ledger.prepare('INSERT OR REPLACE INTO archive_rows VALUES(?,?,?,?,?)');
  rows.forEach((r, i) => save.run(feed, r.id, r.revision, key, i));
  return packed.length;
}

async function collectPage(ctx, feed, phase, columns, limit) {
  const { db, ledger, cutoff, fromEpoch } = ctx;
  const { clock, tie, index } = tables[feed];
  const body = ['rowid', ...columns].map((c) => `"${feed}"."${c}"`).join(',');
  const fields =
    feed === 'events'
      ? body +
        ', (SELECT canonical_url FROM source_documents d WHERE d.id=events.source_document_id)'
      : body;
  if (phase === 'due') {
    const keys = ledger
      .prepare('SELECT id FROM archive_deferred WHERE feed=? AND due<=? ORDER BY due,id LIMIT ?')
      .all(feed, cutoff, limit)
      .map((r) => r.id);
    if (!keys.length) return [];
    const rows = await db
      .prepare(
        `SELECT ${fields} FROM ${feed} WHERE id IN (SELECT value FROM json_each(?)) AND "${clock}">=?`
      )
      .bind(JSON.stringify(keys), fromEpoch)
      .raw();
    const clear = ledger.prepare('DELETE FROM archive_deferred WHERE feed=? AND id=?');
    for (const id of keys) clear.run(feed, id);
    return rows;
  }
  const start = ledger
    .prepare('SELECT epoch,tie FROM archive_cursors WHERE feed=? AND phase=?')
    .get(feed, phase);
  const cursor = start ? `AND ("${clock}","${tie}") > (?,?)` : '';
  const stmt =
    db.prepare(`SELECT ${fields} FROM ${feed} INDEXED BY "${index}" WHERE "${clock}" >= ? AND "${clock}" < ? ${cursor}
    ORDER BY "${clock}", "${tie}" LIMIT ?`);
  const rows = await stmt
    .bind(
      Math.max(fromEpoch, start?.epoch ?? fromEpoch),
      cutoff,
      ...(start ? [start.epoch, start.tie] : []),
      limit
    )
    .raw();
  if (rows.length) {
    const last = rows.at(-1);
    ledger
      .prepare('INSERT OR REPLACE INTO archive_cursors VALUES(?,?,?,?)')
      .run(
        feed,
        phase,
        last[1 + columns.indexOf(clock)],
        tie === 'rowid' ? last[0] : last[1 + columns.indexOf(tie)]
      );
  } else if (phase === 'repair') {
    ledger.prepare('DELETE FROM archive_cursors WHERE feed=? AND phase=?').run(feed, phase);
  }
  return rows;
}

async function archivePage(ctx, feed, phase, columns, limit) {
  const { ledger, bucket, cutoff } = ctx;
  // The caller owns this local ledger. A write transaction serializes any second runner.
  ledger.exec('BEGIN IMMEDIATE');
  try {
    const page = await collectPage(ctx, feed, phase, columns, limit);
    const prior = ledger.prepare('SELECT revision FROM archive_rows WHERE feed=? AND id=?');
    const defer = ledger.prepare('INSERT OR REPLACE INTO archive_deferred VALUES(?,?,?)');
    const batch = [];
    for (const values of page) {
      const linkedDocumentUrl = feed === 'events' ? values.pop() : null;
      if (linkedDocumentUrl !== null && typeof linkedDocumentUrl !== 'string')
        throw new Error('Invalid linked proof URL');
      // Both raw tables contain SQLite text, integral timestamps/keys and NULLs.
      // A new storage class needs an explicit lossless encoding before archival.
      if (
        values.length !== columns.length + 1 ||
        values.some((v) => v !== null && typeof v !== 'string' && !Number.isSafeInteger(v))
      ) {
        throw new Error('Unrepresentable source row');
      }
      const id = values[columns.indexOf('id') + 1];
      if (typeof id !== 'string' || !Number.isSafeInteger(values[0]))
        throw new Error('Invalid archive identity');
      const dates = tables[feed].dates
        .map((c) => values[columns.indexOf(c) + 1])
        .filter((v) => v !== null);
      if (!dates.length || dates.some((d) => !Number.isSafeInteger(d)))
        throw new Error('Invalid archive timestamp');
      const latest = Math.max(...dates);
      if (latest >= cutoff) {
        defer.run(feed, id, latest + 1);
        continue;
      }
      const revision = digest(JSON.stringify([columns, values, linkedDocumentUrl]));
      if (prior.get(feed, id)?.revision !== revision)
        batch.push({ id, revision, values, linkedDocumentUrl });
    }
    const packedBytes = await storeRows(
      ledger,
      bucket,
      feed,
      ['rowid', ...columns],
      batch,
      ctx.remainingBytes
    );
    if (packedBytes === null) {
      // Undo cursor advancement and deferred-row changes for the uncommitted page.
      ledger.exec('ROLLBACK');
      return null;
    }
    ledger.exec('COMMIT');
    return {
      examined: page.length,
      archived: batch.length,
      segments: Number(packedBytes > 0),
      packedBytes,
    };
  } catch (error) {
    ledger.exec('ROLLBACK');
    throw error;
  }
}

/** Read a verified segment for a guarded mover without another cloud request. */
export function nextRetirementBatch(ledger) {
  const entry = ledger
    .prepare(`SELECT q.sequence,q.object_key,q.packed,s.packed_sha,s.packed_bytes,s.raw_bytes
    FROM archive_outbox q JOIN archive_segments s USING(object_key) ORDER BY q.sequence LIMIT 1`)
    .get();
  if (!entry) return null;
  if (
    entry.packed.length !== entry.packed_bytes ||
    entry.packed.length > MAX_SEGMENT ||
    digest(entry.packed) !== entry.packed_sha
  )
    throw new Error('Queued archive checksum mismatch');
  const decoded = gunzipSync(entry.packed, { maxOutputLength: MAX_SEGMENT });
  if (decoded.length !== entry.raw_bytes) throw new Error('Queued archive length mismatch');
  const segment = JSON.parse(decoded);
  if (
    segment.version !== 2 ||
    !Object.hasOwn(tables, segment.table) ||
    segment.columns[0] !== 'rowid' ||
    segment.rows.length !== segment.linkedDocumentUrls.length
  )
    throw new Error('Invalid queued segment');
  const current = ledger.prepare(
    'SELECT revision,object_key,slot FROM archive_rows WHERE feed=? AND id=?'
  );
  const rows = [];
  segment.rows.forEach((values, slot) => {
    const row = Object.fromEntries(segment.columns.map((c, i) => [c, values[i]]));
    const latest = current.get(segment.table, row.id);
    if (latest?.object_key !== entry.object_key || latest.slot !== slot) return;
    const linkedDocumentUrl = segment.linkedDocumentUrls[slot];
    if (
      digest(JSON.stringify([segment.columns.slice(1), values, linkedDocumentUrl])) !==
      latest.revision
    )
      throw new Error('Queued row revision mismatch');
    rows.push({
      row,
      linkedDocumentUrl,
      requiresDocumentResolution: Boolean(row.source_document_id && !linkedDocumentUrl),
    });
  });
  return { sequence: entry.sequence, objectKey: entry.object_key, table: segment.table, rows };
}

/** Call after the consumer has durably processed or deferred all IDs. */
export function acknowledgeRetirementBatch(ledger, batch) {
  const changed = ledger
    .prepare(`DELETE FROM archive_outbox WHERE sequence=? AND object_key=?
    AND sequence=(SELECT min(sequence) FROM archive_outbox)`)
    .run(batch.sequence, batch.objectKey);
  if (changed.changes !== 1) throw new Error('Archive receipt is stale or out of order');
}

/** Each feed uses a forward indexed cursor, a deferred queue, and an independently bounded repair sweep. */
export async function archiveRollingHistory({
  db,
  bucket,
  ledger,
  scope,
  fromEpoch = Number.MIN_SAFE_INTEGER,
  maxPackedBytes = 16 * 1024 * 1024,
  now = Date.now(),
  pageSize = 128,
  pages = 64,
}) {
  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 128 ||
    !Number.isInteger(pages) ||
    pages < 1 ||
    pages > 100
  )
    throw new Error('Use 1–128 rows/page and 1–100 forward pages per feed');
  if (
    !Number.isSafeInteger(maxPackedBytes) ||
    maxPackedBytes < 1 ||
    maxPackedBytes > 128 * 1024 * 1024
  )
    throw new Error('Invalid run byte budget');
  if (!Number.isSafeInteger(fromEpoch)) throw new Error('Invalid archive start epoch');
  initArchiveLedger(ledger, scope);
  const cutoff = Math.floor(now / 1000) - WEEK;
  const total = { examined: 0, archived: 0, segments: 0, packedBytes: 0 };
  for (const [feed, policy] of Object.entries(tables)) {
    const info = await db.prepare(`PRAGMA table_info(${feed})`).all();
    const columns = info.results.map((r) => r.name);
    if (
      columns.includes('rowid') ||
      columns.some((c) => !FIELD.test(c)) ||
      !['id', ...policy.dates].every((c) => columns.includes(c))
    )
      throw new Error('Unsupported raw feed schema');
    for (const phase of ['due', 'forward', 'repair']) {
      const budgets = phase === 'forward' ? pages : 1;
      for (let i = 0; i < budgets; i++) {
        const result = await archivePage(
          {
            db,
            ledger,
            bucket,
            cutoff,
            fromEpoch,
            remainingBytes: maxPackedBytes - total.packedBytes,
          },
          feed,
          phase,
          columns,
          pageSize
        );
        if (!result) {
          if (!total.packedBytes) throw new Error('Compressed archive page too large');
          return { ...total, byteBudgetReached: true };
        }
        total.examined += result.examined;
        total.archived += result.archived;
        total.segments += result.segments;
        total.packedBytes += result.packedBytes;
        if (total.packedBytes === maxPackedBytes) return { ...total, byteBudgetReached: true };
        if (result.examined < pageSize) break;
      }
    }
  }
  return total;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runArchiveCli(archiveRollingHistory, initArchiveLedger);
}
