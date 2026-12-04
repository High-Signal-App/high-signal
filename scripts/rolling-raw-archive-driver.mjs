import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmodSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

function positive(raw, fallback, max, label) {
  const n = Number(raw ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error('Invalid ' + label);
  return n;
}

const REMOTE_MAX_BYTES = 200_000_000;
const REMOTE_DAILY_BYTES = 16 * 1024 * 1024;
const REMOTE_DAILY_OPERATIONS = 132;
export function reserveArchiveBudget(ledger, day, requested, { storage, monthlyA, monthlyB }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('UTC reservation date required');
  const month = day.slice(0, 7);
  if (
    ![requested.bytes, requested.a, requested.b, storage, monthlyA, monthlyB].every(
      (n) => Number.isSafeInteger(n) && n > 0
    )
  )
    throw new Error('Invalid reservation');
  if (
    requested.bytes > REMOTE_DAILY_BYTES ||
    requested.a > REMOTE_DAILY_OPERATIONS ||
    requested.b > REMOTE_DAILY_OPERATIONS ||
    storage > REMOTE_MAX_BYTES
  )
    throw new Error('Archive allocation exceeds the configured daily or lifetime ceiling');
  ledger.exec(`CREATE TABLE IF NOT EXISTS archive_budget_runs (
    id INTEGER PRIMARY KEY, month TEXT NOT NULL, bytes INTEGER NOT NULL, class_a INTEGER NOT NULL,
    class_b INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0)`);
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS archive_reserved_days(day TEXT PRIMARY KEY) WITHOUT ROWID'
  );
  ledger.exec('BEGIN IMMEDIATE');
  try {
    // A failed or ambiguous provider request still consumes the day's slot.
    // The slot and lifetime/monthly reservation are committed together.
    if (!ledger.prepare('INSERT OR IGNORE INTO archive_reserved_days VALUES (?)').run(day).changes)
      throw new Error('Daily archive slot exhausted');
    const usage = ledger
      .prepare(`SELECT coalesce(sum(bytes),0) bytes,
      coalesce(sum(CASE WHEN month=? THEN class_a ELSE 0 END),0) a,
      coalesce(sum(CASE WHEN month=? THEN class_b ELSE 0 END),0) b FROM archive_budget_runs`)
      .get(month, month);
    if (
      usage.bytes + requested.bytes > storage ||
      usage.a + requested.a > monthlyA ||
      usage.b + requested.b > monthlyB
    )
      throw new Error('Allocated storage or monthly request budget exhausted before capture');
    const id = ledger
      .prepare('INSERT INTO archive_budget_runs(month,bytes,class_a,class_b) VALUES(?,?,?,?)')
      .run(month, requested.bytes, requested.a, requested.b).lastInsertRowid;
    ledger.exec('COMMIT');
    return id;
  } catch (e) {
    ledger.exec('ROLLBACK');
    throw e;
  }
}

function localFeed(events, documents) {
  const local = new DatabaseSync(':memory:');
  try {
    for (const [name, source] of [
      ['event_source', events],
      ['document_source', documents],
    ]) {
      if (!source || !statSync(source).isFile())
        throw new Error('Dry-run requires both existing private SQLite snapshots');
      const uri = pathToFileURL(resolve(source));
      uri.searchParams.set('mode', 'ro');
      uri.searchParams.set('immutable', '1');
      local.prepare('ATTACH DATABASE ? AS ' + name).run(uri.href);
    }
    local.exec('PRAGMA query_only=ON');
    function prepare(q, params = []) {
      return {
        bind: (...args) => prepare(q, args),
        all: async () => ({ results: local.prepare(q).all(...params) }),
        raw: async () => {
          const s = local.prepare(q);
          s.setReturnArrays(true);
          return s.all(...params);
        },
      };
    }
    return { db: { prepare }, close: () => local.close() };
  } catch (e) {
    local.close();
    throw e;
  }
}

async function simulate(values, opts, capture, init) {
  const source = localFeed(values['events-snapshot'], values['documents-snapshot']);
  const ledger = new DatabaseSync(':memory:');
  try {
    const scope = 'local-simulation';
    init(ledger, scope);
    const now = values['as-of'] ? Date.parse(values['as-of']) : Date.now();
    if (!Number.isFinite(now)) throw new Error('Invalid --as-of time');
    // A local daily simulation starts at the beginning of the one-day window
    // that just aged out. Real capture always resumes its durable checkpoints.
    const floor = Math.floor(now / 1000) - 8 * 86400;
    for (const [feed, tie] of [
      ['events', ''],
      ['source_documents', 0],
    ]) {
      for (const phase of ['forward', 'repair'])
        ledger
          .prepare('INSERT INTO archive_cursors VALUES (?,?,?,?)')
          .run(feed, phase, floor - 1, tie);
    }
    let last;
    const bucket = {
      put: async (key, data) => {
        last = { key, data };
      },
      get: async (key) => {
        if (key !== last?.key) return null;
        return { size: last.data.length, body: new Response(last.data).body };
      },
    };
    return {
      mode: 'local-dry-run',
      remoteOperations: 0,
      ...(await capture({ ...opts, db: source.db, bucket, ledger, scope, now })),
    };
  } finally {
    source.close();
    ledger.close();
  }
}

async function apply(values, opts, capture, init) {
  if (!values.config || !values.ledger)
    throw new Error('Remote capture needs --config and --ledger');
  if (values['events-snapshot'] || values['documents-snapshot'] || values['as-of'])
    throw new Error('Simulation inputs cannot be used for remote capture');
  const budgets = {
    storage: positive(
      values['storage-budget-bytes'],
      null,
      REMOTE_MAX_BYTES,
      'allocated storage budget'
    ),
    monthlyA: positive(values['monthly-class-a'], null, 1_000_000, 'monthly Class A allocation'),
    monthlyB: positive(values['monthly-class-b'], null, 10_000_000, 'monthly Class B allocation'),
  };
  const config = JSON.parse(readFileSync(values.config, 'utf8'));
  const source = config.d1_databases?.find((b) => b.binding === 'DB');
  const archive = config.r2_buckets?.find((b) => b.binding === 'RAW_HISTORY');
  if (
    !source?.database_id ||
    !archive?.bucket_name ||
    source.remote !== true ||
    archive.remote !== true
  )
    throw new Error('Provide explicit remote DB and private RAW_HISTORY bindings');
  process.umask(0o077);
  const scope = createHash('sha256')
    .update(JSON.stringify([config.account_id ?? '', source.database_id, archive.bucket_name]))
    .digest('hex');
  const ledger = new DatabaseSync(values.ledger);
  try {
    init(ledger, scope);
    chmodSync(values.ledger, 0o600);
    const operations = 2 * (opts.pages + 2);
    const day = new Date().toISOString().slice(0, 10);
    const run = reserveArchiveBudget(
      ledger,
      day,
      { bytes: opts.maxPackedBytes, a: operations, b: operations },
      budgets
    );
    const api = createRequire(new URL('../workers/api/package.json', import.meta.url));
    const proxy = await api('wrangler').getPlatformProxy({
      configPath: resolve(values.config),
      persist: false,
    });
    try {
      if (!proxy.env.DB || !proxy.env.RAW_HISTORY) throw new Error('Missing provider bindings');
      const result = await capture({
        ...opts,
        db: proxy.env.DB,
        bucket: proxy.env.RAW_HISTORY,
        ledger,
        scope,
      });
      ledger
        .prepare(
          'UPDATE archive_budget_runs SET completed=1,bytes=?,class_a=?,class_b=? WHERE id=?'
        )
        .run(result.packedBytes, result.segments, result.segments, run);
      return { mode: 'private-archive', ...result };
    } finally {
      await proxy.dispose();
    }
  } finally {
    ledger.close();
  }
}

export async function runArchiveCli(capture, init) {
  const strings = [
    'events-snapshot',
    'documents-snapshot',
    'as-of',
    'config',
    'ledger',
    'pages',
    'page-size',
    'max-packed-bytes',
    'storage-budget-bytes',
    'monthly-class-a',
    'monthly-class-b',
  ];
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(strings.map((k) => [k, { type: 'string' }])),
      help: { type: 'boolean' },
      'apply-archive': { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'Default local dry-run: --events-snapshot EVENTS.sqlite --documents-snapshot DOCUMENTS.sqlite [--as-of ISO].\nPrivate writes: --apply-archive --config BINDINGS.json --ledger LEDGER.sqlite --storage-budget-bytes N --monthly-class-a N --monthly-class-b N.'
    );
    return;
  }
  const opts = {
    pages: positive(values.pages, 64, 100, 'pages'),
    pageSize: positive(values['page-size'], 128, 128, 'page size'),
    maxPackedBytes: positive(
      values['max-packed-bytes'],
      16 * 1024 * 1024,
      128 * 1024 * 1024,
      'run byte budget'
    ),
  };
  const result = values['apply-archive']
    ? await apply(values, opts, capture, init)
    : await simulate(values, opts, capture, init);
  console.log(JSON.stringify(result));
}
