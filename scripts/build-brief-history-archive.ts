/**
 * Build a private staging database from a restored High Signal D1 snapshot.
 * Promotion requires both the current Worker and its retained rollback version to
 * read the archive, plus an unchanged, verified copy of each original row. Before
 * deploying an older reader, restore original JSON only where the stored pointer
 * and computed_at still match. Preserve later edits and verify the historic API.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, linkSync, openSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { istDay } from '../packages/shared/src/core/history-access';
import { summarizeBriefDiscovery, type BriefSnapshot } from '../packages/shared/src/core/brief';

const byteLimit = 2_000_000;
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

type Row = { region: string; brief_json: string; computed_at: string };

// Keep original URL- and ID-bearing strings on each pointer. Citation inventories
// that scan daily_brief_snapshots can still discover the original locators locally.
function citationStrings(value: unknown, refs: Set<string>): void {
  if (typeof value === 'string') {
    if (/https?:\/\/|[0-9a-f]{16}/i.test(value)) refs.add(value);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      citationStrings(key, refs);
      citationStrings(child, refs);
    }
  }
}

export function packBriefDay(date: string, rows: Row[]) {
  const dictionary: string[] = [];
  const positions = new Map<string, number>();
  const editions: Record<string, number[]> = Object.create(null);
  const prepared = [];
  for (const row of rows) {
    if (Object.hasOwn(editions, row.region)) throw new Error('Duplicate Brief region');
    const snapshot: BriefSnapshot = JSON.parse(row.brief_json);
    if (!snapshot || typeof snapshot !== 'object' || 'hsBriefArchiveV1' in snapshot) {
      throw new Error('Expected an original Brief snapshot');
    }
    // Splitting after a frequent JSON delimiter makes whole repeated fields
    // portable across regions without parsing and re-serializing their bytes.
    editions[row.region] = row.brief_json.split(/(?<=,")/u).map((piece) => {
      const existing = positions.get(piece);
      if (existing !== undefined) return existing;
      const index = dictionary.length;
      positions.set(piece, index);
      dictionary.push(piece);
      return index;
    });
    const refs = new Set<string>();
    citationStrings(snapshot, refs);
    const bytes = Buffer.byteLength(row.brief_json);
    if (bytes === 0 || bytes > byteLimit) throw new Error('Brief exceeds the row budget');
    const { publicItemCount, citedItemCount } = summarizeBriefDiscovery(snapshot);
    prepared.push({
      row,
      bytes,
      hash: digest(row.brief_json),
      publicItemCount,
      citedItemCount,
      refs,
    });
  }
  const text = JSON.stringify([1, date, dictionary, editions]);
  if (Buffer.byteLength(text) > byteLimit) throw new Error('Brief day exceeds the decoding budget');
  const bytes = gzipSync(text, { level: 9 });
  const hash = digest(bytes);
  const base64 = bytes.toString('base64');
  if (Buffer.byteLength(base64) > byteLimit)
    throw new Error('Compressed Brief day exceeds the D1 budget');
  const pointers = prepared.map(
    ({ row, bytes, hash: rowHash, publicItemCount, citedItemCount, refs }) => {
      const pointer = JSON.stringify({
        hsBriefArchiveV1: [hash, date, row.region, rowHash, bytes, publicItemCount, citedItemCount],
        references: Array.from(refs),
      });
      if (Buffer.byteLength(pointer) > byteLimit)
        throw new Error('Brief pointer exceeds the D1 budget');
      return { region: row.region, computedAt: row.computed_at, pointer };
    }
  );
  return { hash, base64, pointers };
}

function main() {
  const [, , original, destination, before] = process.argv;
  if (process.argv.length !== 5 || !/^\d{4}-\d\d-\d\d$/.test(before)) {
    throw new Error(
      'Usage: tsx scripts/build-brief-history-archive.ts restored.sqlite new-private.sqlite YYYY-MM-DD'
    );
  }
  if (before > istDay(new Date(), -7))
    throw new Error('Keep at least seven recent days in the original format');
  const input = new DatabaseSync(original, { readOnly: true });
  const staging = destination + '.partial-' + randomUUID();
  closeSync(openSync(staging, 'wx', 0o600));
  const out = new DatabaseSync(staging);
  try {
    out.exec(`BEGIN;
      CREATE TABLE brief_history_days(digest TEXT PRIMARY KEY NOT NULL,gzip_base64 TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE daily_brief_snapshots(date TEXT,region TEXT,brief_json TEXT NOT NULL,computed_at TEXT NOT NULL,PRIMARY KEY(date,region));`);
    const days = input.prepare(
      'SELECT DISTINCT date FROM daily_brief_snapshots WHERE date < ? ORDER BY date'
    );
    const editions = input.prepare(
      'SELECT region,brief_json,computed_at FROM daily_brief_snapshots WHERE date=? ORDER BY region'
    );
    const putDay = out.prepare('INSERT INTO brief_history_days VALUES(?,?)');
    const putRow = out.prepare('INSERT INTO daily_brief_snapshots VALUES(?,?,?,?)');
    let count = 0;
    for (const item of days.iterate(before)) {
      const date = String(item.date);
      const day = packBriefDay(date, editions.all(date) as Row[]);
      putDay.run(day.hash, day.base64);
      for (const { region, pointer, computedAt } of day.pointers) {
        putRow.run(date, region, pointer, computedAt);
        count++;
      }
    }
    out.exec('COMMIT');
    if (out.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      throw new Error('Staged archive did not pass SQLite integrity checks');
    }
    linkSync(staging, destination);
    console.log(`Staged ${count} historical regional Brief snapshots before ${before}.`);
  } finally {
    out.close();
    input.close();
    unlinkSync(staging);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
