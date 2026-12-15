import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import test from 'node:test';

const api = createRequire(new URL('../workers/api/package.json', import.meta.url));
const wrangler = createRequire(api.resolve('wrangler/package.json'));
const { buildSync } = wrangler('esbuild');
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare');
const registry = readFileSync(new URL('./historical-record-registry.sql', import.meta.url), 'utf8');
const root = fileURLToPath(new URL('../', import.meta.url));
const script = buildSync({
  stdin: {
    contents: `import worker from './workers/api/src/index.ts';
    export default {async fetch(request, env, ctx) {
      let gets = 0;
      const testEnv = {...env, HISTORICAL_RECORD_OBJECTS: {async get(key) {
        gets++;
        const result = await env.HISTORICAL_RECORD_OBJECTS.get(key);
        if (request.headers.has('test-revoke')) {
          await env.DB.prepare('DELETE FROM historical_record_grants WHERE id=?').bind('synthetic-proof').run();
        }
        return result;
      }}};
      if (request.headers.has('test-disable')) delete testEnv.HISTORICAL_RECORD_GENERATION;
      const result = await worker.fetch(request, testEnv, ctx);
      const response = new Response(result.body, result);
      response.headers.set('test-object-gets',String(gets));
      return response;
    }};`,
    resolveDir: root,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  external: ['cloudflare:*', 'node:*'],
  write: false,
}).outputFiles[0].text;
const generation = '1'.repeat(64);
const id = 'synthetic-proof';
const origin = 'https://worker.test';
const content = 'public excerpt';
const raw = 'private evidence '.repeat(900);
const proof = [
  id,
  'news:test',
  origin + '/source',
  'Synthetic',
  content,
  'entity',
  'Entity',
  10,
  20,
  raw,
  30,
  'hash',
  null,
  origin + '/source',
  'doc',
];
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('workerd uses the same proof policy for a live and explicitly authorized cold record', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: '2026-04-25',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      r2Buckets: ['HISTORICAL_RECORD_OBJECTS'],
      bindings: { HISTORICAL_RECORD_GENERATION: generation },
      outboundService: () => new Response(null, { status: 503 }),
    })
  );
  try {
    const db = await mf.getD1Database('DB');
    const objects = await mf.getR2Bucket('HISTORICAL_RECORD_OBJECTS');
    const run = (sql, ...args) =>
      db
        .prepare(sql)
        .bind(...args)
        .run();
    await run(
      'CREATE TABLE events (id TEXT PRIMARY KEY, source TEXT, source_url TEXT, title TEXT, content TEXT, primary_entity_id TEXT, published_at INTEGER, ingested_at INTEGER, source_document_id TEXT)'
    );
    await run('CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT)');
    await run(
      'CREATE TABLE source_documents (id TEXT PRIMARY KEY, raw_text TEXT, fetched_at INTEGER,raw_hash TEXT,parsed_fields TEXT,canonical_url TEXT,raw_text_event_id TEXT)'
    );
    for (const sql of registry
      .replace(/^--.*$/gm, '')
      .trim()
      .split(/;\s*(?=CREATE)/))
      await run(sql);
    await run('INSERT INTO entities VALUES (?,?)', 'entity', 'Entity');
    await run(
      'INSERT INTO source_documents VALUES (?,?,?,?,?,?,NULL)',
      'doc',
      raw,
      30,
      'hash',
      '{}',
      origin + '/source'
    );
    const insert = () =>
      run(
        'INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)',
        id,
        'news:test',
        origin + '/source',
        'Synthetic',
        content,
        'entity',
        10,
        20,
        'doc'
      );
    await insert();
    const request = async (headers = {}) => {
      const r = await mf.dispatchFetch(origin + '/data/records/' + id, { headers }),
        body = await r.json();
      return {
        status: r.status,
        body,
        cache: r.headers.get('cache-control'),
        gets: Number(r.headers.get('test-object-gets')),
      };
    };
    // Warm the original shared cache. Activated reads must bypass this response.
    assert.equal((await request({ 'test-disable': '1' })).body.id, id);
    const live = await request();
    assert.equal(live.gets, 0);
    assert.equal(live.status, 200);
    assert.equal(live.body.retainedText.length, 12000);
    assert.equal(live.body.retainedTextTruncated, true);
    const bytes = Buffer.from(JSON.stringify([proof])),
      packed = gzipSync(bytes),
      key = generation + '/detail/17.gz';
    await objects.put(key, packed);
    await run(
      'INSERT INTO historical_record_blocks VALUES (1,?,?,?,?,?)',
      generation,
      17,
      sha(packed),
      packed.length,
      bytes.length
    );
    const grant = () =>
      run('INSERT INTO historical_record_grants VALUES (?,1,?,?)', id, 'doc', 'entity');
    await run('DELETE FROM events WHERE id=?', id);
    assert.equal((await request()).status, 404);
    await grant();
    assert.deepEqual(await request(), { ...live, gets: 1 });
    for (const [doc, entity] of [
      [null, 'entity'],
      ['doc', null],
      ['wrong', 'entity'],
      ['doc', 'wrong'],
    ]) {
      await run(
        'UPDATE historical_record_grants SET document_id=?, entity_id=? WHERE id=?',
        doc,
        entity,
        id
      );
      assert.deepEqual((await request()).body, { id, available: false });
    }
    await run(
      'UPDATE historical_record_grants SET document_id=?, entity_id=? WHERE id=?',
      'doc',
      'entity',
      id
    );
    const revokedDuringRead = await request({ 'test-revoke': '1' });
    assert.equal(revokedDuringRead.gets, 1);
    assert.equal(revokedDuringRead.status, 404);
    assert.equal((await request()).gets, 0);
    await grant();
    assert.equal(live.cache, 'private, no-store');

    await run('UPDATE historical_record_blocks SET raw_bytes=? WHERE id=1', 10);
    assert.deepEqual((await request()).body, { id, available: false });
    await run('UPDATE historical_record_blocks SET raw_bytes=? WHERE id=1', bytes.length);
    const corrupt = Buffer.from(packed);
    corrupt[10] ^= 1;
    await objects.put(key, corrupt);
    assert.deepEqual((await request()).body, { id, available: false });
    await objects.delete(key);
    assert.deepEqual((await request()).body, { id, available: false });
    await objects.put(key, packed);

    await run('UPDATE source_documents SET raw_text=? WHERE id=?', 'corrected', 'doc');
    assert.equal((await request()).status, 404);
    await grant();
    await run('UPDATE entities SET name=? WHERE id=?', 'Corrected entity', 'entity');
    assert.equal((await request()).status, 404);
    await grant();
    await insert();
    assert.equal((await request()).body.retainedText, 'corrected');
    await run('DELETE FROM events WHERE id=?', id);
    assert.equal((await request()).status, 404);
    await grant();
    await run('DELETE FROM historical_record_grants WHERE id=?', id);
    assert.equal((await request()).status, 404);
  } finally {
    await mf.dispose();
  }
});
