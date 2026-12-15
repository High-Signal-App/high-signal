import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureLocal, meteredReadOnly } from './rolling-raw-local-capture.mjs';
import { gunzipSync } from 'node:zlib';
import {
  archiveRollingHistory,
  nextRetirementBatch,
  acknowledgeRetirementBatch,
} from './rolling-raw-archive.mjs';

const api = createRequire(new URL('../workers/api/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = createRequire(
  api.resolve('wrangler/package.json')
)('miniflare');
const now = Date.UTC(2026, 11, 4),
  cutoff = now / 1000 - 7 * 86400;

test('rolling archive defers recent rows, verifies durable objects, and repairs backdated updates', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-04-25',
      d1Databases: ['DB'],
      r2Buckets: ['RAW_HISTORY'],
    })
  );
  const ledger = new DatabaseSync(':memory:');
  try {
    const db = await mf.getD1Database('DB'),
      store = await mf.getR2Bucket('RAW_HISTORY');
    const sql = (q, ...args) =>
      db
        .prepare(q)
        .bind(...args)
        .run();
    await sql(
      'CREATE TABLE events(id TEXT PRIMARY KEY,published_at INTEGER,ingested_at INTEGER,content TEXT)'
    );
    await sql('CREATE INDEX events_ingested_at_idx ON events(ingested_at,id)');
    await sql(
      'CREATE TABLE source_documents(id TEXT PRIMARY KEY,created_at INTEGER,fetched_at INTEGER,published_at INTEGER,raw_text TEXT)'
    );
    await sql('CREATE INDEX source_documents_fetched_idx ON source_documents(fetched_at)');
    await sql(
      'INSERT INTO events VALUES(?,?,?,?),(?,?,?,?)',
      'a',
      100,
      100,
      'one',
      'b',
      cutoff,
      100,
      'two'
    );
    await sql(
      'INSERT INTO source_documents VALUES(?,?,?,?,?),(?,?,?,?,?)',
      'd',
      200,
      200,
      null,
      'receipt',
      'recent',
      cutoff,
      200,
      null,
      'deferred'
    );
    await sql('ALTER TABLE events ADD COLUMN source_document_id TEXT');
    await sql('ALTER TABLE source_documents ADD COLUMN canonical_url TEXT');
    await sql(
      'UPDATE source_documents SET canonical_url=? WHERE id=?',
      'https://example.invalid/proof',
      'd'
    );
    await sql('UPDATE events SET source_document_id=? WHERE id=?', 'd', 'a');
    await sql('UPDATE events SET source_document_id=? WHERE id=?', 'missing', 'b');
    let corrupt = true,
      puts = 0,
      gets = 0;
    const bucket = {
      async put(key, data, options) {
        puts++;
        assert.deepEqual(options, { onlyIf: { etagDoesNotMatch: '*' } });
        return store.put(key, data, options);
      },
      async get(key) {
        gets++;
        const result = await store.get(key);
        if (!corrupt) return result;
        const bytes = new Uint8Array(await result.arrayBuffer());
        bytes[0] ^= 1;
        return { size: bytes.length, body: new Response(bytes).body };
      },
    };
    const opts = { db, bucket, ledger, scope: 'isolated-test', now, pageSize: 4, pages: 1 };
    await assert.rejects(archiveRollingHistory(opts), /mismatch/);
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_segments').get().n, 0);
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_cursors').get().n, 0);
    corrupt = false;
    const initial = await archiveRollingHistory(opts);
    assert.equal(initial.archived, 2);
    assert.equal(initial.segments, 2);
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_deferred').get().n, 2);
    assert.equal((await archiveRollingHistory(opts)).archived, 0);
    const receipt = ledger
      .prepare('SELECT object_key,slot FROM archive_rows WHERE feed=? AND id=?')
      .get('events', 'a');
    const raw = await (await store.get(receipt.object_key)).arrayBuffer();
    for (const extra of [0, 1]) {
      const limited = new DatabaseSync(':memory:');
      try {
        const partial = await archiveRollingHistory({
          ...opts,
          ledger: limited,
          maxPackedBytes: raw.byteLength + extra,
        });
        assert.equal(partial.archived, 1);
        assert.equal(partial.byteBudgetReached, true);
        assert.equal((await archiveRollingHistory({ ...opts, ledger: limited })).archived, 1);
      } finally {
        limited.close();
      }
    }
    assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(raw))), {
      version: 2,
      table: 'events',
      columns: ['rowid', 'id', 'published_at', 'ingested_at', 'content', 'source_document_id'],
      rows: [[1, 'a', 100, 100, 'one', 'd']],
      linkedDocumentUrls: ['https://example.invalid/proof'],
    });
    let receiptBatch = nextRetirementBatch(ledger);
    assert.equal(receiptBatch.rows[0].linkedDocumentUrl, 'https://example.invalid/proof');
    assert.equal(receiptBatch.rows[0].row.source_document_id, 'd');
    assert.equal(receiptBatch.rows[0].requiresDocumentResolution, false);
    acknowledgeRetirementBatch(ledger, receiptBatch);
    acknowledgeRetirementBatch(ledger, nextRetirementBatch(ledger));
    assert.equal(nextRetirementBatch(ledger), null);
    // The exact boundary was retained until both dates passed it.
    assert.equal((await archiveRollingHistory({ ...opts, now: now + 1000 })).archived, 2);
    receiptBatch = nextRetirementBatch(ledger);
    assert.equal(receiptBatch.rows[0].row.id, 'b');
    assert.equal(receiptBatch.rows[0].requiresDocumentResolution, true);
    await sql('UPDATE events SET content=? WHERE id=?', 'corrected', 'a');
    await sql(
      'INSERT INTO events(id,published_at,ingested_at,content) VALUES(?,?,?,?)',
      'backfill',
      50,
      50,
      'late'
    );
    let repaired = 0;
    for (let i = 0; i < 3; i++)
      repaired += (await archiveRollingHistory({ ...opts, now: now + 1000 })).archived;
    assert.equal(repaired, 2);
    assert.notEqual(
      ledger.prepare("SELECT object_key FROM archive_rows WHERE id='a'").get().object_key,
      receipt.object_key
    );
    assert.ok(await store.get(receipt.object_key), 'old verified bytes remain recoverable');
    assert.equal((await db.prepare('SELECT count(*) n FROM events').first()).n, 3);
    assert.equal(puts, gets);
    await assert.rejects(
      archiveRollingHistory({ ...opts, scope: 'wrong-bucket' }),
      /different storage/
    );
    await sql(
      'INSERT INTO events(id,published_at,ingested_at,content) VALUES(?,?,?,?)',
      'budget',
      300,
      300,
      'new'
    );
    const before = puts;
    await assert.rejects(archiveRollingHistory({ ...opts, maxPackedBytes: 1 }), /too large/);
    assert.equal(puts, before);
    assert.equal(
      ledger.prepare("SELECT count(*) n FROM archive_rows WHERE id='budget'").get().n,
      0
    );
  } finally {
    ledger.close();
    await mf.dispose();
  }
});

test('unsettled attempts consume storage and monthly R2 allocations even across retries', async () => {
  const { reserveArchiveBudget } = await import('./rolling-raw-archive-driver.mjs');
  const ledger = new DatabaseSync(':memory:');
  try {
    const bounds = { storage: 250, monthlyA: 2, monthlyB: 3 };
    const reserve = (month, bytes, a, b) =>
      reserveArchiveBudget(ledger, month, { bytes, a, b }, bounds);
    reserve('2026-11-01', 100, 1, 1);
    assert.throws(() => reserve('2026-11-01', 1, 1, 1), /Daily archive slot exhausted/);
    assert.throws(() => reserve('2026-11-02', 10, 2, 1), /exhausted/);
    assert.throws(() => reserve('2026-11-02', 10, 1, 3), /exhausted/);
    reserve('2026-12-01', 120, 2, 2);
    assert.throws(() => reserve('2027-01-01', 31, 1, 1), /exhausted/);
    assert.equal(ledger.prepare('SELECT sum(bytes) n FROM archive_budget_runs').get().n, 220);
  } finally {
    ledger.close();
  }
});

test('owner-local capture preserves the disjoint clock boundary and uses no remote writes', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-04-25',
      d1Databases: ['DB'],
    })
  );
  const ledger = new DatabaseSync(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'high-signal-local-preparation-'));
  try {
    const db = await mf.getD1Database('DB'),
      day = new Date(now).toISOString().slice(0, 10);
    await db
      .prepare(
        'CREATE TABLE events(id TEXT PRIMARY KEY,source TEXT,source_url TEXT,published_at INTEGER,ingested_at INTEGER,raw_hash TEXT,source_document_id TEXT)'
      )
      .run();
    await db
      .prepare(
        'CREATE TABLE source_documents(id TEXT PRIMARY KEY,created_at INTEGER,fetched_at INTEGER,published_at INTEGER,canonical_url TEXT)'
      )
      .run();
    await db.batch([
      db.prepare('CREATE INDEX events_ingested_at_idx ON events(ingested_at,id)'),
      db.prepare('CREATE INDEX source_documents_fetched_idx ON source_documents(fetched_at)'),
    ]);
    for (const [id, t, pub] of [
      ['past', cutoff - 3, 1],
      ['edge', cutoff - 2, 1],
      ['today', cutoff, 1],
      ['new-publication', cutoff - 1, cutoff],
    ])
      await db
        .prepare(
          'INSERT INTO events(id,source,source_url,published_at,ingested_at,raw_hash) VALUES (?,?,?,?,?,?)'
        )
        .bind(id, 'fixture', 'https://e.test/' + id, pub, t, id)
        .run();
    const opts = {
      db,
      ledger,
      objects: dir,
      fromEpoch: cutoff - 2,
      day,
      now,
      scope: 'owner-local-only:fixture',
    };
    const r = await captureLocal(opts);
    assert.equal(r.archived, 1);
    assert.equal(r.cloudD1Writes, 0);
    assert.equal(r.cloudR2Operations, 0);
    assert(r.reads > 0 && r.reads < 1024);
    const file = ledger.prepare('SELECT object_key FROM local_staged').get().object_key;
    const pack = JSON.parse(gunzipSync(readFileSync(join(dir, file))));
    assert.equal(pack.rows[0][pack.columns.indexOf('id')], 'edge');
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_outbox').get().n, 0);
    assert.equal((await captureLocal(opts)).mode, 'already-ran');
    // A worker can exit after the page commit but before local staging.
    ledger
      .prepare('INSERT INTO archive_outbox(object_key,packed) VALUES (?,?)')
      .run(file, readFileSync(join(dir, file)));
    for (const state of ['reserved', 'failed-closed']) {
      ledger.prepare('UPDATE local_days SET status=? WHERE day=?').run(state, day);
      await assert.rejects(captureLocal(opts), new RegExp(state + '.*pending the next UTC run'));
    }
    assert.equal((await db.prepare('SELECT count(*) n FROM events').first()).n, 4);
    const tomorrow = now + 86400000;
    await captureLocal({
      ...opts,
      now: tomorrow,
      day: new Date(tomorrow).toISOString().slice(0, 10),
    });
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_outbox').get().n, 0);
    assert.equal(
      ledger.prepare('SELECT count(*) n FROM local_staged WHERE object_key=?').get(file).n,
      2
    );
    ledger
      .prepare('INSERT INTO archive_outbox(object_key,packed) VALUES (?,?)')
      .run(file, readFileSync(join(dir, file)));
    ledger.exec('UPDATE local_days SET reserved=100000000');
    const full = tomorrow + 86400000;
    await assert.rejects(
      captureLocal({
        ...opts,
        db: null,
        now: full,
        day: new Date(full).toISOString().slice(0, 10),
      }),
      /allowance exhausted/
    );
    assert.equal(ledger.prepare('SELECT count(*) n FROM archive_outbox').get().n, 0);
    assert.equal(
      ledger.prepare('SELECT count(*) n FROM local_staged WHERE object_key=?').get(file).n,
      3
    );
    const meter = meteredReadOnly(db, { reads: 0, statements: 0 });
    assert.throws(() => meter.prepare('DELETE FROM events'), /read queries/);
  } finally {
    ledger.close();
    await mf.dispose();
  }
});

test('dry run resolves both independently attached snapshot tables', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-archive-dry-'));
  const events = join(dir, 'events.sqlite'),
    docs = join(dir, 'docs.sqlite');
  t.after(() => {
    unlinkSync(events);
    unlinkSync(docs);
    rmdirSync(dir);
  });
  const e = new DatabaseSync(events),
    d = new DatabaseSync(docs);
  try {
    e.exec(`CREATE TABLE events(id TEXT PRIMARY KEY,published_at INTEGER,ingested_at INTEGER,source_document_id TEXT);
      CREATE INDEX events_ingested_at_idx ON events(ingested_at,id);
      INSERT INTO events VALUES('e',1,${cutoff - 1},'doc')`);
    d.exec(`CREATE TABLE source_documents(id TEXT PRIMARY KEY,created_at INTEGER,fetched_at INTEGER,published_at INTEGER,canonical_url TEXT);
      CREATE INDEX source_documents_fetched_idx ON source_documents(fetched_at);
      INSERT INTO source_documents VALUES('doc',1,${cutoff - 1},1,'https://example.test')`);
  } finally {
    e.close();
    d.close();
  }
  const result = JSON.parse(
    execFileSync(process.execPath, [
      'scripts/rolling-raw-archive.mjs',
      '--events-snapshot',
      events,
      '--documents-snapshot',
      docs,
      '--as-of',
      new Date(now).toISOString(),
    ])
  );
  assert.equal(result.archived, 2);
});
