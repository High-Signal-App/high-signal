import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { archiveRollingHistory, initArchiveLedger } from './rolling-raw-archive.mjs';

const MAX_READS = 100_000;
const MAX_STORAGE = 200_000_000;
const DAILY_PACKED = 16 * 1024 * 1024;
const FREE_DISK = 512 * 1024 * 1024;
const RESERVED_PER_QUERY = 1024;
const feeds = ['events', 'source_documents'];
const filterSql = /^SELECT |^PRAGMA table_info\((events|source_documents)\)$/;
const onlySafeObject = /^v2\/segments\/(events|source_documents)\/[0-9a-f]{64}\.json\.gz$/;
const hash = (b) => createHash('sha256').update(b).digest('hex');

export function ownerDiskBucket(root) {
  function target(key) {
    if (!onlySafeObject.test(key)) throw new Error('Invalid archive object key');
    return join(root, key);
  }
  return {
    async put(key, data) {
      const file = target(key);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (existsSync(file)) return;
      const tmp = file + '.staging-' + randomUUID();
      const handle = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(handle, data);
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      try {
        linkSync(tmp, file);
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      } finally {
        unlinkSync(tmp);
      }
      const d = openSync(dirname(file), 'r');
      try {
        fsyncSync(d);
      } finally {
        closeSync(d);
      }
    },
    async get(key) {
      const file = target(key);
      const handle = openSync(file, 'r');
      try {
        const size = fstatSync(handle).size;
        if (size > 8 * 1024 * 1024) throw new Error('Local archive exceeds object limit');
        const bytes = readFileSync(handle);
        return { size, body: new Response(bytes).body };
      } finally {
        closeSync(handle);
      }
    },
  };
}

export function meteredReadOnly(db, meters) {
  const schema = new Map();
  return {
    prepare(sql) {
      if (
        !filterSql.test(sql) ||
        /[;]|\b(INSERT|UPDATE|DELETE|DROP|CREATE|REPLACE|ALTER)\b/i.test(sql)
      )
        throw new Error('Local preparation only accepts read queries');
      function wrap(statement) {
        async function execute() {
          if (meters.reads + RESERVED_PER_QUERY > MAX_READS || meters.statements >= 145)
            throw new Error('Daily D1 read budget exhausted');
          const r = await statement.all();
          const n = r.meta?.rows_read;
          if (!r.success || !Number.isSafeInteger(n) || n < 0 || r.meta.rows_written !== 0)
            throw new Error('Unexpected D1 read or write receipt');
          meters.reads += n;
          meters.statements++;
          if (meters.reads > MAX_READS)
            throw new Error('Physical reads exceeded the indexed projection budget');
          return r;
        }
        return {
          bind: (...args) => wrap(statement.bind(...args)),
          async all() {
            const r = await execute();
            const match = sql.match(/^PRAGMA table_info\((events|source_documents)\)$/);
            if (match)
              schema.set(
                match[1],
                r.results.map((c) => c.name)
              );
            return r;
          },
          async raw() {
            const table = feeds.find((t) => sql.includes(' FROM ' + t + ' '));
            if (!table || !schema.has(table)) throw new Error('No validated raw feed schema');
            const linked = table === 'events';
            const fields = ['rowid', ...schema.get(table)];
            const r = await execute();
            return r.results.map((row) => {
              if (fields.some((k) => !Object.hasOwn(row, k)))
                throw new Error('Missing D1 source column');
              const extra = Object.keys(row).filter((k) => !fields.includes(k));
              if (extra.length !== Number(linked))
                throw new Error('Unexpected D1 source projection');
              return [...fields.map((k) => row[k]), ...(linked ? [row[extra[0]]] : [])];
            });
          },
        };
      }
      return wrap(db.prepare(sql));
    },
  };
}

function stageVerifiedPages(ledger) {
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS local_staged(sequence INTEGER PRIMARY KEY,object_key TEXT NOT NULL); INSERT INTO local_staged SELECT sequence,object_key FROM archive_outbox; DELETE FROM archive_outbox'
  );
}

function completedDay(ledger, day) {
  const row = ledger.prepare('SELECT status FROM local_days WHERE day=?').get(day);
  if (!row) return false;
  if (row.status === 'complete') return true;
  // Never spend the same day's read allowance twice, even if a process died
  // before recording its usage. The next UTC run stages all committed pages.
  const pending = ledger.prepare('SELECT COUNT(*) n FROM archive_outbox').get().n;
  throw new Error(
    `Capture ${day} is ${row.status}; ${pending} verified segments pending the next UTC run`
  );
}

export async function captureLocal({
  db,
  ledger,
  objects,
  fromEpoch,
  day,
  now = Date.now(),
  pageSize = 128,
  pages = 64,
  scope,
}) {
  if (!scope.startsWith('owner-local-only:') || day !== new Date(now).toISOString().slice(0, 10))
    throw new Error('Invalid private scope or UTC slot');
  initArchiveLedger(ledger, scope);
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS local_days(day TEXT PRIMARY KEY,reserved INTEGER NOT NULL,status TEXT NOT NULL,reads INTEGER NOT NULL DEFAULT 0,queries INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID'
  );
  ledger.exec('BEGIN IMMEDIATE');
  let allocation;
  try {
    if (completedDay(ledger, day)) {
      ledger.exec('COMMIT');
      return { mode: 'already-ran', day };
    }
    const used = ledger.prepare('SELECT coalesce(sum(reserved),0) n FROM local_days').get().n;
    allocation = Math.min(DAILY_PACKED, MAX_STORAGE - used);
    // Recovery moves only existing, verified pages and must survive a full disk allowance.
    stageVerifiedPages(ledger);
    if (allocation <= 0) {
      ledger.exec('COMMIT');
      throw new Error('Local lifetime archive allowance exhausted');
    }
    ledger
      .prepare('INSERT INTO local_days(day,reserved,status) VALUES(?,?,?)')
      .run(day, allocation, 'reserved');
    ledger.exec('COMMIT');
  } catch (e) {
    if (ledger.isTransaction) ledger.exec('ROLLBACK');
    throw e;
  }
  const meters = { reads: 0, statements: 0 };
  try {
    const r = await archiveRollingHistory({
      db: meteredReadOnly(db, meters),
      bucket: ownerDiskBucket(objects),
      ledger,
      fromEpoch,
      scope,
      now,
      pageSize,
      pages,
      maxPackedBytes: allocation,
    });
    // The local reader cannot supply the private-R2 identity required by the
    // remote retirement path. Keep complete originals in owner-local objects.
    ledger.exec('BEGIN IMMEDIATE');
    try {
      stageVerifiedPages(ledger);
      ledger
        .prepare('UPDATE local_days SET reserved=?,status=?,reads=?,queries=? WHERE day=?')
        .run(r.packedBytes, 'complete', meters.reads, meters.statements, day);
      ledger.exec('COMMIT');
    } catch (error) {
      ledger.exec('ROLLBACK');
      throw error;
    }
    return {
      mode: 'owner-local-only',
      day,
      ...r,
      ...meters,
      cloudD1Writes: 0,
      cloudR2Operations: 0,
    };
  } catch (error) {
    ledger
      .prepare('UPDATE local_days SET status=?,reads=?,queries=? WHERE day=?')
      .run('failed-closed', meters.reads, meters.statements, day);
    throw error;
  }
}

async function main() {
  process.umask(0o077);
  if (process.argv.length !== 3) throw new Error('Pass the owner-local installation JSON file');
  const config = JSON.parse(readFileSync(process.argv[2]));
  const provider = JSON.parse(readFileSync(config.readBindings));
  const binding = provider.d1_databases?.[0];
  if (
    provider.d1_databases?.length !== 1 ||
    binding?.binding !== 'DB' ||
    binding.database_name !== 'high-signal-db' ||
    binding.remote !== true ||
    provider.r2_buckets
  )
    throw new Error('Expected a single read source without remote storage');
  const day = new Date().toISOString().slice(0, 10);
  mkdirSync(config.privateRoot, { recursive: true, mode: 0o700 });
  const space = statfsSync(config.privateRoot);
  if (space.bavail * space.bsize < FREE_DISK) throw new Error('Insufficient local disk reserve');
  const ledger = new DatabaseSync(join(config.privateRoot, 'archive.sqlite'));
  ledger.exec('PRAGMA synchronous=FULL');
  const scope =
    'owner-local-only:' + hash(JSON.stringify([binding.database_id, config.fromEpoch, 'v1']));
  let proxy, receipt;
  try {
    // On retries the operator ledger enforces a single attempt, before connecting.
    const known = ledger.prepare("SELECT 1 FROM sqlite_master WHERE name='local_days'").get();
    if (known && completedDay(ledger, day))
      return console.log(JSON.stringify({ mode: 'already-ran', day }));
    const wranglerPackage = JSON.parse(readFileSync(config.wranglerPackage));
    if (wranglerPackage.name !== 'wrangler' || wranglerPackage.version !== config.pinnedWrangler)
      throw new Error('Installed provider changed');
    const wrangler = createRequire(config.wranglerPackage)(
      config.wranglerPackage.replace(/package\.json$/, '')
    );
    proxy = await wrangler.getPlatformProxy({ configPath: config.readBindings, persist: false });
    receipt = await captureLocal({
      db: proxy.env.DB,
      ledger,
      objects: config.privateRoot,
      fromEpoch: config.fromEpoch,
      day,
      scope,
    });
    const scratch = join(config.privateRoot, 'latest.json.' + randomUUID());
    writeFileSync(scratch, JSON.stringify(receipt, null, 2), { mode: 0o600 });
    renameSync(scratch, join(config.privateRoot, 'latest.json'));
    console.log(JSON.stringify(receipt));
  } finally {
    await proxy?.dispose();
    ledger.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
