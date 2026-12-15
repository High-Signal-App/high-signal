import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, statSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

test('the private archive preserves original JSON bytes and its citation strings without replacing an existing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-brief-day-'));
  const input = join(dir, 'source.sqlite'),
    output = join(dir, 'compact.sqlite');
  const source = new DatabaseSync(input);
  const original =
    '{"news":[], "key":"Unicode 🌷", "refs":["https://example.org/a", "a123456789abcdef"]}';
  const cli = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));
  const script = fileURLToPath(new URL('./build-brief-history-archive.ts', import.meta.url));
  try {
    source.exec(
      'CREATE TABLE daily_brief_snapshots (date TEXT,region TEXT,brief_json TEXT,computed_at TEXT)'
    );
    const insert = source.prepare('INSERT INTO daily_brief_snapshots VALUES(?,?,?,?)');
    for (const region of ['global', 'europe']) insert.run('2026-01-01', region, original, 'stamp');
    insert.run('2026-01-02', 'global', original, 'next');
    const args = [script, input, output, '2026-01-02'];
    const rejected = spawnSync(cli, [script, input, output, '2999-01-01'], { encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /seven recent days/);
    assert.equal(existsSync(output), false);
    const build = spawnSync(cli, args, { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    assert.equal(statSync(output).mode & 0o777, 0o600);
    assert.notEqual(spawnSync(cli, args).status, 0);
    const packed = new DatabaseSync(output, { readOnly: true });
    try {
      const [day] = packed.prepare('SELECT * FROM brief_history_days').all();
      const compressed = Buffer.from(day.gzip_base64, 'base64');
      assert.equal(createHash('sha256').update(compressed).digest('hex'), day.digest);
      const [version, date, dict, indices] = JSON.parse(gunzipSync(compressed));
      assert.equal(version, 1);
      const snapshots = packed.prepare('SELECT * FROM daily_brief_snapshots').all();
      assert.equal(snapshots.length, 2);
      for (const row of snapshots) {
        assert.equal(row.date, date);
        assert.equal(indices[row.region].map((i) => dict[i]).join(''), original);
        assert.deepEqual(JSON.parse(row.brief_json).references, [
          'https://example.org/a',
          'a123456789abcdef',
        ]);
      }
    } finally {
      packed.close();
    }
  } finally {
    source.close();
    unlinkSync(input);
    if (existsSync(output)) unlinkSync(output);
    rmdirSync(dir);
  }
});
