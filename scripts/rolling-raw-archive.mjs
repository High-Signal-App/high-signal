// Owner-local preparation for seven-day retention. The D1 binding is read-only
// here. Any separate retire step must confirm current citation and row state.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { chmodSync, readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const tables = {
  events: { clock: 'ingested_at', tie: 'id', dates: ['published_at', 'ingested_at'] },
  source_documents: {
    clock: 'fetched_at',
    tie: 'rowid',
    dates: ['published_at', 'fetched_at', 'created_at'],
  },
};
const FIELD = /^[a-z][a-z0-9_]*$/;
const digest = (v) => createHash('sha256').update(v).digest('hex');
const WEEK = 7 * 24 * 60 * 60;
const MAX_SEGMENT = 8 * 1024 * 1024;

function init(ledger, scope) {
  if (typeof scope !== 'string' || scope.length < 1)
    throw Error('Pin the ledger to a database and bucket');
  const app = ledger.prepare('PRAGMA application_id').get().application_id;
  const expected = 0x48535241;
  if (app !== expected) {
    if (app !== 0 || ledger.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw Error('Use a dedicated archive ledger');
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
    throw Error('Ledger belongs to different storage');
}

async function verifyObject(bucket, key, packedHash, packedBytes, expected) {
  const object = await bucket.get(key);
  if (!object || object.size !== packedBytes || packedBytes > MAX_SEGMENT) {
    throw Error('Archive object missing or outside its byte bound');
  }
  const bytes = new Uint8Array(packedBytes);
  let position = 0;
  for await (const part of object.body) {
    if (position + part.byteLength > packedBytes)
      throw Error('Stored body exceeds its declared size');
    bytes.set(part, position);
    position += part.byteLength;
  }
  if (
    position !== packedBytes ||
    digest(bytes) !== packedHash ||
    !gunzipSync(bytes, { maxOutputLength: MAX_SEGMENT }).equals(expected)
  ) {
    throw Error('Private archive readback mismatch');
  }
}

async function storeRows(ledger, bucket, feed, columns, rows, remainingBytes) {
  if (!rows.length) return 0;
  const raw = Buffer.from(
    JSON.stringify({ version: 1, table: feed, columns, rows: rows.map((r) => r.values) })
  );
  if (raw.length > MAX_SEGMENT) throw Error('Archive page too large; retry with a smaller page');
  const packed = gzipSync(raw),
    hash = digest(packed);
  if (packed.length > MAX_SEGMENT || packed.length > remainingBytes)
    throw Error('Compressed archive page too large');
  const key = `v2/segments/${feed}/${hash}.json.gz`;
  // The same bytes can already exist after a crash between R2 and the local commit.
  await bucket.put(key, packed, { onlyIf: { etagDoesNotMatch: '*' } });
  await verifyObject(bucket, key, hash, packed.length, raw);
  ledger
    .prepare('INSERT OR IGNORE INTO archive_segments VALUES (?,?,?,?,?)')
    .run(key, hash, packed.length, raw.length, rows.length);
  const save = ledger.prepare('INSERT OR REPLACE INTO archive_rows VALUES(?,?,?,?,?)');
  rows.forEach((r, i) => save.run(feed, r.id, r.revision, key, i));
  return packed.length;
}

async function collectPage(db, ledger, feed, phase, columns, cutoff, limit) {
  const { clock, tie } = tables[feed];
  const fields = ['rowid', ...columns].map((c) => `"${c}"`).join(',');
  if (phase === 'due') {
    const keys = ledger
      .prepare('SELECT id FROM archive_deferred WHERE feed=? AND due<=? ORDER BY due,id LIMIT ?')
      .all(feed, cutoff, limit)
      .map((r) => r.id);
    if (!keys.length) return [];
    const rows = await db
      .prepare(`SELECT ${fields} FROM ${feed} WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(keys))
      .raw();
    const clear = ledger.prepare('DELETE FROM archive_deferred WHERE feed=? AND id=?');
    for (const id of keys) clear.run(feed, id);
    return rows;
  }
  const start = ledger
    .prepare('SELECT epoch,tie FROM archive_cursors WHERE feed=? AND phase=?')
    .get(feed, phase);
  const cursor = start ? `AND ("${clock}","${tie}") > (?,?)` : '';
  const stmt = db.prepare(`SELECT ${fields} FROM ${feed} WHERE "${clock}" < ? ${cursor}
    ORDER BY "${clock}", "${tie}" LIMIT ?`);
  const rows = await stmt.bind(cutoff, ...(start ? [start.epoch, start.tie] : []), limit).raw();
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
  const { db, ledger, bucket, cutoff } = ctx;
  // The caller owns this local ledger. A write transaction serializes any second runner.
  ledger.exec('BEGIN IMMEDIATE');
  try {
    const page = await collectPage(db, ledger, feed, phase, columns, cutoff, limit);
    const prior = ledger.prepare('SELECT revision FROM archive_rows WHERE feed=? AND id=?');
    const defer = ledger.prepare('INSERT OR REPLACE INTO archive_deferred VALUES(?,?,?)');
    const batch = [];
    for (const values of page) {
      // Both raw tables contain SQLite text, integral timestamps/keys and NULLs.
      // A new storage class needs an explicit lossless encoding before archival.
      if (
        values.length !== columns.length + 1 ||
        values.some((v) => v !== null && typeof v !== 'string' && !Number.isSafeInteger(v))
      ) {
        throw Error('Unrepresentable source row');
      }
      const id = values[columns.indexOf('id') + 1];
      if (typeof id !== 'string' || !Number.isSafeInteger(values[0]))
        throw Error('Invalid archive identity');
      const dates = tables[feed].dates
        .map((c) => values[columns.indexOf(c) + 1])
        .filter((v) => v !== null);
      if (!dates.length || dates.some((d) => !Number.isSafeInteger(d)))
        throw Error('Invalid archive timestamp');
      const latest = Math.max(...dates);
      if (latest >= cutoff) {
        defer.run(feed, id, latest + 1);
        continue;
      }
      const revision = digest(JSON.stringify([columns, values]));
      if (prior.get(feed, id)?.revision !== revision) batch.push({ id, revision, values });
    }
    const packedBytes = await storeRows(
      ledger,
      bucket,
      feed,
      ['rowid', ...columns],
      batch,
      ctx.remainingBytes
    );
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

/** Each feed uses a forward indexed cursor, a deferred queue, and an independently bounded repair sweep. */
export async function archiveRollingHistory({
  db,
  bucket,
  ledger,
  scope,
  maxPackedBytes = 16 * 1024 * 1024,
  now = Date.now(),
  pageSize = 32,
  pages = 1,
}) {
  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 128 ||
    !Number.isInteger(pages) ||
    pages < 1 ||
    pages > 100
  )
    throw Error('Use 1–128 rows/page and 1–100 forward pages per feed');
  if (
    !Number.isSafeInteger(maxPackedBytes) ||
    maxPackedBytes < 1 ||
    maxPackedBytes > 128 * 1024 * 1024
  )
    throw Error('Invalid run byte budget');
  init(ledger, scope);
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
      throw Error('Unsupported raw feed schema');
    for (const phase of ['due', 'forward', 'repair']) {
      const budgets = phase === 'forward' ? pages : 1;
      for (let i = 0; i < budgets; i++) {
        const result = await archivePage(
          { db, ledger, bucket, cutoff, remainingBytes: maxPackedBytes - total.packedBytes },
          feed,
          phase,
          columns,
          pageSize
        );
        total.examined += result.examined;
        total.archived += result.archived;
        total.segments += result.segments;
        total.packedBytes += result.packedBytes;
        if (result.examined < pageSize) break;
      }
    }
  }
  return total;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      config: { type: 'string' },
      ledger: { type: 'string' },
      pages: { type: 'string' },
      'page-size': { type: 'string' },
      'max-packed-bytes': { type: 'string' },
    },
  });
  if (values.help) {
    console.log(
      'node scripts/rolling-raw-archive.mjs --config PRIVATE_BINDINGS.json --ledger ARCHIVE.sqlite [--pages 1] [--page-size 32] [--max-packed-bytes 16777216]'
    );
    process.exit(0);
  }
  if (!values.config || !values.ledger)
    throw Error('Pass a private Wrangler --config and an owner-local --ledger path');
  const config = JSON.parse(readFileSync(values.config, 'utf8'));
  const source = config.d1_databases?.find((b) => b.binding === 'DB');
  const archive = config.r2_buckets?.find((b) => b.binding === 'RAW_HISTORY');
  if (
    !source?.database_id ||
    !archive?.bucket_name ||
    source.remote !== true ||
    archive.remote !== true
  )
    throw Error('Use explicit remote DB and RAW_HISTORY bindings in an owner-local JSON config');
  const scope = digest(
    JSON.stringify([config.account_id ?? '', source.database_id, archive.bucket_name])
  );
  process.umask(0o077);
  const ledger = new DatabaseSync(values.ledger);
  chmodSync(values.ledger, 0o600);
  const api = createRequire(new URL('../workers/api/package.json', import.meta.url));
  const { getPlatformProxy } = api('wrangler');
  const proxy = await getPlatformProxy({ configPath: resolve(values.config), persist: false });
  try {
    if (!proxy.env.DB || !proxy.env.RAW_HISTORY)
      throw Error('The operator config must provide DB and private RAW_HISTORY bindings');
    const result = await archiveRollingHistory({
      db: proxy.env.DB,
      bucket: proxy.env.RAW_HISTORY,
      ledger,
      scope,
      maxPackedBytes: Number(values['max-packed-bytes'] ?? 16 * 1024 * 1024),
      pages: Number(values.pages ?? 1),
      pageSize: Number(values['page-size'] ?? 32),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    ledger.close();
    await proxy.dispose();
  }
}
