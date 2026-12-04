import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { captureLocal } from './rolling-raw-local-capture.mjs';
import { promoteLocalSegments } from './rolling-raw-promotion.mjs';
import {
  closeExpiredWindow,
  openWindow,
  inspectSchema,
  restoreNewCitations,
  retireNext,
} from './rolling-raw-retirement.mjs';
import { collectPublicationInventory, referenceFields } from './rolling-raw-publications.mjs';

const require = createRequire(new URL('../workers/api/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = createRequire(
  require.resolve('wrangler/package.json')
)('miniflare');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const quote = (s) => '"' + s + '"';

test('an authenticated archive, complete publication scan, conditional retire and later citation restore', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-04-25',
      d1Databases: ['DB'],
      r2Buckets: ['RAW_HISTORY'],
    })
  );
  const local = new DatabaseSync(':memory:'),
    remote = new DatabaseSync(':memory:'),
    broken = new DatabaseSync(':memory:');
  const directory = mkdtempSync(join(tmpdir(), 'raw-archive-fixture-'));
  let inventory;
  try {
    const db = await mf.getD1Database('DB'),
      bucket = await mf.getR2Bucket('RAW_HISTORY');
    const setup = [
      db.prepare(
        'CREATE TABLE events(id TEXT PRIMARY KEY,source TEXT,source_url TEXT,published_at INTEGER,title TEXT,content TEXT,primary_entity_id TEXT,raw_hash TEXT,ingested_at INTEGER,fetch_run_id TEXT,source_document_id TEXT)'
      ),
      db.prepare(
        'CREATE TABLE source_documents(id TEXT PRIMARY KEY,source TEXT,canonical_url TEXT,fetched_at INTEGER,published_at INTEGER,raw_hash TEXT,raw_text TEXT,raw_json TEXT,parsed_fields TEXT,created_at INTEGER,document_key TEXT)'
      ),
      db.prepare('CREATE INDEX events_source_document_idx ON events(source_document_id)'),
      db.prepare('CREATE INDEX events_ingested_at_idx ON events(ingested_at,id)'),
      db.prepare('CREATE INDEX source_documents_fetched_idx ON source_documents(fetched_at)'),
    ];
    for (const [t, cols] of Object.entries(referenceFields))
      if (!['events', 'source_documents'].includes(t))
        setup.push(
          db.prepare(
            'CREATE TABLE ' + quote(t) + '(' + cols.map((c) => quote(c) + ' TEXT').join(',') + ')'
          )
        );
    await db.batch(setup);
    const ids = Array.from({ length: 9 }, (_, i) => (1000 + i).toString(16).padStart(16, '0'));
    const [pinned, race, cold, changed, fromStatic, hot, linked, indirect, sourceDoc] = ids;
    const now = Date.now(),
      day = new Date(now).toISOString().slice(0, 10),
      epoch = Math.floor(now / 1000);
    for (const id of ids.slice(0, 8))
      await db
        .prepare(
          'INSERT INTO events(id,source_url,published_at,ingested_at,source_document_id,title) VALUES(?,?,?,?,?,?)'
        )
        .bind(
          id,
          'https://news.invalid/' + id,
          1,
          id === hot ? epoch : 2,
          id === linked ? sourceDoc : null,
          'original'
        )
        .run();
    await db
      .prepare(
        'INSERT INTO source_documents(id,canonical_url,fetched_at,published_at,created_at) VALUES(?,?,?,?,?)'
      )
      .bind(sourceDoc, 'https://news.invalid/linked', 1, null, 1)
      .run();
    await db
      .prepare('INSERT INTO signals(body_md) VALUES(?)')
      .bind('Evidence from /records/' + pinned)
      .run();
    const source = {
      databaseId: 'synthetic-source',
      bucketName: 'fixture',
      accountId: 'fixture-account',
      fromEpoch: 1,
    };
    const scope =
      'owner-local-only:' + sha(JSON.stringify([source.databaseId, source.fromEpoch, 'v1']));
    const archive = await captureLocal({
      db,
      ledger: local,
      objects: directory,
      fromEpoch: source.fromEpoch,
      day,
      now,
      scope,
    });
    assert.equal(archive.archived, 8);
    const admission = {
      databaseId: source.databaseId,
      bucketName: source.bucketName,
      storageClass: 'Standard',
      private: true,
      immutablePrefix: 'v2/segments/',
      observedAt: now,
      availableStorageBytes: 1_000_000,
      availableMonthlyA: 12,
      availableMonthlyB: 12,
    };
    const opts = {
      local,
      remote,
      directory,
      bucket,
      source,
      accountAdmission: async () => admission,
      operatorBudget: { storage: 1_000_000, monthlyA: 12, monthlyB: 12 },
    };
    await assert.rejects(
      promoteLocalSegments({
        ...opts,
        accountAdmission: async () => ({ ...admission, private: false }),
      }),
      /allowance proof/
    );
    const bad = {
      put: (...args) => bucket.put(...args),
      get: async (key) => {
        const good = await bucket.get(key);
        return { size: good.size, body: new Response(new Uint8Array(good.size)).body };
      },
    };
    await assert.rejects(
      promoteLocalSegments({ ...opts, remote: broken, bucket: bad }),
      /readback mismatch/
    );
    assert.equal(broken.prepare('SELECT count(*) n FROM archive_outbox').get().n, 0);
    const promoted = await promoteLocalSegments(opts);
    assert.equal(promoted.promoted, 2);
    assert.deepEqual(await promoteLocalSegments(opts), { promoted: 0, bytes: 0 });
    await db
      .prepare('UPDATE events SET content=? WHERE id=?')
      .bind('later correction', changed)
      .run();

    const base = join(directory, 'baseline.sqlite'),
      graph = new DatabaseSync(base);
    graph.exec(
      'CREATE TABLE metadata(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE alias(k TEXT,id TEXT); CREATE TABLE edges(id TEXT,other TEXT)'
    );
    graph.prepare("INSERT INTO metadata VALUES ('format','hs-citation-aliases-v1')").run();
    graph.prepare('INSERT INTO alias VALUES(?,?)').run('x-status:2222222', fromStatic);
    graph.prepare('INSERT INTO edges VALUES(?,?)').run(fromStatic, indirect);
    graph.close();
    const external = join(directory, 'publication.json');
    writeFileSync(
      external,
      JSON.stringify(['https://x.com/fixture/status/2222222', 'https://news.invalid/linked'])
    );
    const grant = {
      observedAt: now,
      availableD1Writes: 100_000,
      availableD1Reads: 2_000_000,
      approvedSchemaSha256: (await inspectSchema(db)).sha256,
    };
    await assert.rejects(
      openWindow(db, remote, { ...grant, approvedSchemaSha256: 'wrong' }),
      /schema differs/
    );
    const window = await openWindow(db, remote, grant);
    assert.equal(window.observers.length, 56);
    const proof = {
      archiveScope: remote.prepare('SELECT scope FROM archive_scope').get().scope,
      window: window.token,
      observedAt: now,
      aliasIndex: { path: base, sha256: sha(readFileSync(base)) },
      files: [{ path: external, sha256: sha(readFileSync(external)) }],
    };
    let held = true,
      inject = false;
    const authority = {
      assertHeld: async () => {
        if (!held) throw new Error('Publisher release lease lost');
        if (inject) {
          inject = false;
          await db
            .prepare('INSERT INTO evidence(url) VALUES(?)')
            .bind('https://news.invalid/' + race)
            .run();
        }
      },
    };
    inventory = await collectPublicationInventory({ db, window, ledger: remote, proof, authority });
    assert(inventory.protectsId(pinned));
    assert(inventory.protectsId(fromStatic));
    assert(inventory.protectsId(indirect));
    assert(inventory.protectsId(linked));
    const run = () => retireNext({ db, ledger: remote, window, inventory, maxCandidates: 128 });
    held = false;
    await assert.rejects(run(), /lease lost/);
    held = true;
    inject = true;
    await assert.rejects(run(), /invalidated/);
    assert.equal((await db.prepare('SELECT count(*) n FROM events').first()).n, 8);
    await inventory.refresh();
    const retired = await run();
    assert.equal(retired.retired, 1);
    assert.equal(await db.prepare('SELECT id FROM events WHERE id=?').bind(cold).first(), null);
    assert.equal(
      (await db.prepare('SELECT content FROM events WHERE id=?').bind(changed).first()).content,
      'later correction'
    );
    assert.equal((await run()).retired, 0);
    await db
      .prepare('INSERT INTO signals(body_md) VALUES (?)')
      .bind('New public evidence /records/' + cold)
      .run();
    await inventory.refresh();
    const restored = await restoreNewCitations({
      db,
      ledger: remote,
      window,
      inventory,
      directory,
    });
    assert.deepEqual(restored, { restored: 1, complete: true });
    assert.equal(
      (await db.prepare('SELECT title FROM events WHERE id=?').bind(cold).first()).title,
      'original'
    );
    await inventory.refresh();
    await db.prepare('CREATE TABLE unexpected_citation_surface(new_url TEXT)').run();
    await assert.rejects(inventory.refresh(), /schema changed/);
    await assert.rejects(closeExpiredWindow(db, remote), /Only an expired/);
    await db.prepare('UPDATE hs_raw_retention_window SET until_epoch=0').run();
    await closeExpiredWindow(db, remote);
    assert.equal(
      (await db.prepare("SELECT count(*) n FROM sqlite_master WHERE name GLOB 'hs_raw_*'").first())
        .n,
      0
    );
  } finally {
    inventory?.close();
    broken.close();
    remote.close();
    local.close();
    await mf.dispose();
  }
});
