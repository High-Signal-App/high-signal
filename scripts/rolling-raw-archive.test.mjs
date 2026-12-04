import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { archiveRollingHistory } from './rolling-raw-archive.mjs';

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
    assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(raw))), {
      version: 1,
      table: 'events',
      columns: ['rowid', 'id', 'published_at', 'ingested_at', 'content'],
      rows: [[1, 'a', 100, 100, 'one']],
    });
    // The exact boundary was retained until both dates passed it.
    assert.equal((await archiveRollingHistory({ ...opts, now: now + 1000 })).archived, 2);
    await sql('UPDATE events SET content=? WHERE id=?', 'corrected', 'a');
    await sql('INSERT INTO events VALUES(?,?,?,?)', 'backfill', 50, 50, 'late');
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
    await sql('INSERT INTO events VALUES(?,?,?,?)', 'budget', 300, 300, 'new');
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
