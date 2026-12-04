import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { collect, aliasKeys, rawReferenceGraph } from './rolling-raw-citation-keys.mjs';
import { refreshPublicationChanges } from './rolling-raw-retirement.mjs';

const policy = JSON.parse(
  readFileSync(new URL('./rolling-raw-publication-policy.json', import.meta.url))
);
const rawFields = {
  events: ['id', 'source_url', 'source_document_id'],
  source_documents: ['id', 'canonical_url', 'document_key', 'parsed_fields', 'raw_json'],
};
export const referenceFields = Object.freeze({ ...policy.fields, ...rawFields });
for (const columns of Object.values(referenceFields)) Object.freeze(columns);
const known = new WeakSet();
export const isVerifiedInventory = (x) => known.has(x);
const quote = (s) => {
  if (!/^[a-z][a-z0-9_]*$/.test(s)) throw new Error('Unsupported reference field');
  return '"' + s + '"';
};
const age = 30 * 60_000;
function fileIdentity(path) {
  const { dev, ino, size, ctimeNs } = statSync(path, { bigint: true });
  return [dev, ino, size, ctimeNs].join(':');
}
async function verifyFile(file) {
  if (!file?.path || !/^[0-9a-f]{64}$/.test(file.sha256 ?? ''))
    throw new Error('Missing private source checksum');
  const identity = fileIdentity(file.path);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file.path)) hash.update(bytes);
  if (hash.digest('hex') !== file.sha256 || fileIdentity(file.path) !== identity)
    throw new Error('Private reference source checksum mismatch');
  return identity;
}

function createGraph(local, ledger, proof) {
  const uri = pathToFileURL(proof.aliasIndex.path);
  uri.searchParams.set('mode', 'ro');
  uri.searchParams.set('immutable', '1');
  local.prepare('ATTACH ? AS baseline').run(uri.href);
  const version = local.prepare("SELECT v FROM baseline.metadata WHERE k='format'").get()?.v;
  if (
    ledger.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get()?.scope !==
    proof.archiveScope
  )
    throw new Error('Unrelated verified remote ledger');
  if (version !== 'hs-citation-aliases-v1')
    throw new Error('Unsupported historical relationship graph');
  local.exec(`CREATE TABLE ids(v TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE pending(v TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE seen_urls(k TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE urls(k TEXT,id TEXT,PRIMARY KEY(k,id)) WITHOUT ROWID;
    CREATE TABLE edges(id TEXT,other TEXT,PRIMARY KEY(id,other)) WITHOUT ROWID;
    CREATE TRIGGER new_proof AFTER INSERT ON ids BEGIN INSERT OR IGNORE INTO pending VALUES(NEW.v); END`);
  const id = local.prepare('INSERT OR IGNORE INTO ids VALUES(?)');
  const rawUrl = local.prepare('INSERT OR IGNORE INTO urls VALUES(?,?)');
  const edge = local.prepare('INSERT OR IGNORE INTO edges VALUES(?,?)');
  const present = local.prepare('SELECT 1 FROM ids WHERE v=?');
  const seen = local.prepare('SELECT 1 FROM seen_urls WHERE k=?');
  const putUrl = local.prepare('INSERT OR IGNORE INTO seen_urls VALUES(?)');
  const baselineUrl = local.prepare(
    'INSERT OR IGNORE INTO ids SELECT id FROM baseline.alias WHERE k=?'
  );
  const liveUrl = local.prepare('INSERT OR IGNORE INTO ids SELECT id FROM urls WHERE k=?');
  function keys(url) {
    return typeof url === 'string' ? [...aliasKeys(url), 'exact:' + url] : [];
  }
  function rememberUrl(url) {
    for (const k of keys(url))
      if (putUrl.run(k).changes) {
        baselineUrl.run(k);
        liveUrl.run(k);
      }
  }
  const bag = {
    ids: { add: (v) => id.run(v) },
    urls: { add: rememberUrl },
    exact: { add: rememberUrl },
  };
  function addRaw(t, row) {
    const graph = rawReferenceGraph(t, row);
    for (const k of graph.keys) {
      rawUrl.run(k, row.id);
      if (seen.get(k)) id.run(row.id);
    }
    const other = graph.peer;
    if (typeof other === 'string' && other !== row.id) {
      edge.run(row.id, other);
      edge.run(other, row.id);
      if (present.get(row.id)) id.run(other);
      if (present.get(other)) id.run(row.id);
    }
  }
  function readRows(t, rows) {
    for (const row of rows) {
      if (Object.hasOwn(rawFields, t)) addRaw(t, row);
      else for (const v of Object.values(row)) collect(v, bag);
    }
  }
  function expand() {
    const old = local.prepare(
      'INSERT OR IGNORE INTO ids SELECT other FROM baseline.edges WHERE id=?'
    );
    const fresh = local.prepare('INSERT OR IGNORE INTO ids SELECT other FROM edges WHERE id=?');
    const pop = local.prepare('DELETE FROM pending WHERE v=?');
    for (;;) {
      const batch = local.prepare('SELECT v FROM pending LIMIT 1024').all();
      if (!batch.length) break;
      for (const { v } of batch) {
        pop.run(v);
        old.run(v);
        fresh.run(v);
      }
    }
  }
  // Retain all observed historical edges, including those in the rolling
  // stream since the immutable baseline. Replacements only add protection.
  for (const { k, id: rawId } of ledger.prepare('SELECT k,id FROM promoted_aliases').iterate())
    rawUrl.run(k, rawId);
  for (const { id: rawId, other } of ledger
    .prepare('SELECT id,other FROM promoted_edges')
    .iterate())
    edge.run(rawId, other);
  return { bag, readRows, expand, present, keys, seen };
}

async function scanLiveReferences(db, readRows) {
  let physical = 0,
    returnedBytes = 0;
  for (const [table, columns] of Object.entries(referenceFields)) {
    const high = (await db.prepare('SELECT max(rowid) n FROM ' + quote(table)).first()).n ?? 0;
    let pos = 0;
    while (pos < high) {
      const limit = policy.limits[table] ?? (table === 'source_documents' ? 128 : 800);
      const r = await db
        .prepare(
          'SELECT rowid AS _cursor,' +
            columns.map(quote).join(',') +
            ' FROM ' +
            quote(table) +
            ' WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?'
        )
        .bind(pos, high, limit)
        .all();
      physical += r.meta?.rows_read ?? Infinity;
      returnedBytes += Buffer.byteLength(JSON.stringify(r.results));
      if (physical > 1_200_000 || returnedBytes > 512 * 1024 * 1024)
        throw new Error('Publication scan exceeded the daily source budget');
      if (!r.results.length) break;
      readRows(table, r.results);
      pos = r.results.at(-1)._cursor;
    }
  }
  return { physical, returnedBytes };
}

// The publication authority must own the active release lease across D1 and
// external editions. Marker sampling alone cannot serialize a new publication.
export async function collectPublicationInventory({
  db,
  window,
  ledger,
  proof,
  authority,
  clock = Date.now,
}) {
  if (
    typeof authority?.assertHeld !== 'function' ||
    !proof?.archiveScope ||
    !/^[0-9a-f]{64}$/.test(proof.archiveScope) ||
    !Number.isSafeInteger(proof.observedAt) ||
    proof.window !== window.token ||
    proof.observedAt > clock() ||
    clock() - proof.observedAt > age
  )
    throw new Error('Fresh, scope-bound publication lease required');
  if (!Array.isArray(proof.files) || !proof.files.length || !proof.aliasIndex)
    throw new Error('Missing historic graph or external publication corpus');
  await authority.assertHeld(proof);
  const baselineIdentity = await verifyFile(proof.aliasIndex);
  const local = new DatabaseSync(':memory:');
  try {
    const { bag, readRows, expand, present, keys, seen } = createGraph(local, ledger, proof);
    for (const file of proof.files) {
      if (!file?.path || statSync(file.path).size > 64 * 1024 * 1024)
        throw new Error('External citation source too large');
      const bytes = readFileSync(file.path);
      if (
        bytes.length > 64 * 1024 * 1024 ||
        createHash('sha256').update(bytes).digest('hex') !== file.sha256
      )
        throw new Error('External publication checksum mismatch');
      collect(bytes.toString('utf8'), bag);
    }
    const { physical, returnedBytes } = await scanLiveReferences(db, readRows);
    const inventory = {
      token: window.token,
      archiveScope: proof.archiveScope,
      seq: 0,
      external: proof,
      physical,
      returnedBytes,
      async assertHeld() {
        if (fileIdentity(proof.aliasIndex.path) !== baselineIdentity)
          throw new Error('Historical alias baseline changed');
        if (clock() - proof.observedAt > age) throw new Error('Publication lease is stale');
        await authority.assertHeld(proof);
      },
      protectsId(id) {
        return Boolean(present.get(id));
      },
      protectedRow(table, { row, linkedDocumentUrl }) {
        return Boolean(
          present.get(row.id) ||
            (row.source_document_id && present.get(row.source_document_id)) ||
            [row.source_url, row.canonical_url, linkedDocumentUrl].some((u) =>
              keys(u).some((k) => seen.get(k))
            )
        );
      },
      async refresh() {
        await refreshPublicationChanges(db, window, this, readRows);
        expand();
        await this.assertHeld();
      },
      close() {
        known.delete(this);
        local.close();
      },
    };
    await inventory.refresh();
    known.add(inventory);
    return inventory;
  } catch (e) {
    local.close();
    throw e;
  }
}
