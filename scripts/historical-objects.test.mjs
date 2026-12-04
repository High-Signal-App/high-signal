import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const builder = fileURLToPath(new URL('./build-historical-objects.py', import.meta.url));

test('a JS reader can locate tied binary IDs across different UTF-8 buckets', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'historical-objects-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const input = join(temp, 'input.sqlite');
  const output = join(temp, 'objects');
  const db = new DatabaseSync(input);
  try {
    db.exec(`
      CREATE TABLE events(id TEXT PRIMARY KEY, published_at INTEGER, source TEXT, source_url TEXT,
        title TEXT, content TEXT, primary_entity_id TEXT, ingested_at INTEGER, source_document_id TEXT);
      CREATE TABLE entities(id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE source_documents(id TEXT PRIMARY KEY, canonical_url TEXT, fetched_at INTEGER,
        raw_hash TEXT, raw_text TEXT, parsed_fields TEXT);
    `);
    const insert = db.prepare('INSERT INTO events VALUES (?, 1, ?, ?, NULL, NULL, NULL, 2, NULL)');
    for (const id of ['ascii', 'é', '界', '😀']) insert.run(id, 'news:test', 'source-' + id);
  } finally {
    db.close();
  }
  execFileSync('python3', [builder, input, output]);
  const { objects } = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  function read(key) {
    const [encodedSize, decodedSize, digest] = objects[key];
    const buffer = readFileSync(join(output, key));
    assert.equal(buffer.length, encodedSize);
    assert.equal(createHash('sha256').update(buffer).digest('hex'), digest);
    const raw = gunzipSync(buffer);
    assert.equal(raw.length, decodedSize);
    return JSON.parse(raw);
  }
  assert.deepEqual(
    read('all/0.gz').map((r) => r[1]),
    ['😀', '界', 'é', 'ascii']
  );
  for (const id of ['ascii', 'é', '界', '😀']) {
    const bytes = Buffer.from(id);
    const ranges = read(`detail/dir/${bytes[0]}.gz`);
    const matching = ranges.filter(
      ([first, last]) =>
        Buffer.compare(Buffer.from(first), bytes) <= 0 &&
        Buffer.compare(bytes, Buffer.from(last)) <= 0
    );
    assert.equal(matching.length, 1);
    const rows = read(`detail/${matching[0][2]}.gz`).filter((row) => row[0] === id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0][2], 'source-' + id);
  }
});
