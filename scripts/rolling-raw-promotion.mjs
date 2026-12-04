// Owner-local operation. Production has no command or scheduled binding for this stage.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { initArchiveLedger, verifyArchiveObject } from './rolling-raw-archive.mjs';
import { rawReferenceGraph } from './rolling-raw-citation-keys.mjs';
import { reserveArchiveBudget } from './rolling-raw-archive-driver.mjs';
import { ownerDiskBucket } from './rolling-raw-local-capture.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const maxBytes = 16 * 1024 * 1024;
const maxSegment = 8 * 1024 * 1024;
const maxOps = 132;

function verifyAdmission(proof, source, now) {
  if (
    !proof ||
    proof.databaseId !== source.databaseId ||
    proof.bucketName !== source.bucketName ||
    !source.databaseId ||
    !source.bucketName ||
    proof.storageClass !== 'Standard' ||
    proof.private !== true ||
    proof.immutablePrefix !== 'v2/segments/' ||
    !Number.isSafeInteger(proof.observedAt) ||
    proof.observedAt > now ||
    now - proof.observedAt > 30 * 60_000 ||
    ![proof.availableStorageBytes, proof.availableMonthlyA, proof.availableMonthlyB].every(
      (n) => Number.isSafeInteger(n) && n > 0
    )
  )
    throw new Error('Fresh private storage and shared account allowance proof required');
}

export function validatePromotedSegment(record, packed) {
  if (
    packed.length !== record.packed_bytes ||
    packed.length > maxSegment ||
    digest(packed) !== record.packed_sha
  )
    throw new Error('Local object differs from its durable archive receipt');
  const raw = gunzipSync(packed, { maxOutputLength: maxSegment });
  const v = JSON.parse(raw);
  if (
    raw.length !== record.raw_bytes ||
    v.version !== 2 ||
    !['events', 'source_documents'].includes(v.table) ||
    record.object_key !== `v2/segments/${v.table}/${record.packed_sha}.json.gz` ||
    !Array.isArray(v.columns) ||
    v.columns[0] !== 'rowid' ||
    new Set(v.columns).size !== v.columns.length ||
    !v.columns.every((c) => typeof c === 'string' && /^[a-z][a-z0-9_]*$/.test(c)) ||
    !v.columns.includes('id') ||
    !Array.isArray(v.rows) ||
    !v.rows.length ||
    v.rows.length > 128 ||
    v.rows.length !== record.rows ||
    v.linkedDocumentUrls?.length !== v.rows.length
  )
    throw new Error('Invalid local archive object');
  const identities = new Set();
  const rows = v.rows.map((values, i) => {
    const url = v.linkedDocumentUrls[i];
    if (
      !Array.isArray(values) ||
      values.length !== v.columns.length ||
      !Number.isSafeInteger(values[0]) ||
      !values.every((x) => x === null || typeof x === 'string' || Number.isSafeInteger(x)) ||
      (url !== null && typeof url !== 'string')
    )
      throw new Error('Invalid captured source row');
    const id = values[v.columns.indexOf('id')];
    if (typeof id !== 'string' || identities.has(id)) throw new Error('Invalid captured source ID');
    identities.add(id);
    return {
      id,
      row: Object.fromEntries(v.columns.map((c, i) => [c, values[i]])),
      revision: digest(JSON.stringify([v.columns.slice(1), values, url])),
    };
  });
  return { table: v.table, rows, raw };
}

function selectStagedSegments(local, remote, localScope, proof) {
  const prior =
    remote
      .prepare('SELECT sequence FROM archive_promotion_progress WHERE local_scope=?')
      .get(localScope)?.sequence ?? 0;
  const selected = local
    .prepare(`SELECT p.sequence,s.* FROM local_staged p JOIN archive_segments s USING(object_key)
    WHERE p.sequence>? ORDER BY p.sequence LIMIT ?`)
    .all(prior, maxOps);
  let bytes = 0;
  const batch = [];
  for (const r of selected) {
    if (!Number.isSafeInteger(r.packed_bytes) || r.packed_bytes < 1 || r.packed_bytes > maxSegment)
      throw new Error('Invalid staged segment size');
    if (
      bytes + r.packed_bytes > maxBytes ||
      bytes + r.packed_bytes > proof.availableStorageBytes ||
      batch.length >= Math.min(proof.availableMonthlyA, proof.availableMonthlyB)
    )
      break;
    bytes += r.packed_bytes;
    batch.push(r);
  }
  return { bytes, batch };
}

export async function promoteLocalSegments(options) {
  const {
    local,
    remote,
    directory,
    bucket,
    source,
    accountAdmission,
    operatorBudget,
    now = Date.now,
  } = options;
  const stamp = now(),
    day = new Date(stamp).toISOString().slice(0, 10);
  const proof = await accountAdmission();
  verifyAdmission(proof, source, stamp);
  const localScope =
    'owner-local-only:' + digest(JSON.stringify([source.databaseId, source.fromEpoch, 'v1']));
  if (
    local.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get()?.scope !== localScope
  )
    throw new Error('Local archive source differs from the approved database');
  const remoteScope = digest(
    JSON.stringify([source.accountId ?? '', source.databaseId, source.bucketName])
  );
  initArchiveLedger(remote, remoteScope);
  remote.exec(
    'CREATE TABLE IF NOT EXISTS archive_promotion_progress(local_scope TEXT PRIMARY KEY,sequence INTEGER NOT NULL) WITHOUT ROWID'
  );
  const { bytes, batch } = selectStagedSegments(local, remote, localScope, proof);
  if (!batch.length) return { promoted: 0, bytes: 0 };
  const reservation = reserveArchiveBudget(
    remote,
    day,
    { bytes, a: batch.length, b: batch.length },
    operatorBudget
  );
  const files = ownerDiskBucket(directory);
  remote.exec(
    'CREATE TABLE IF NOT EXISTS promoted_aliases(k TEXT,id TEXT,PRIMARY KEY(k,id)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS promoted_edges(id TEXT,other TEXT,PRIMARY KEY(id,other)) WITHOUT ROWID'
  );
  const putAlias = remote.prepare('INSERT OR IGNORE INTO promoted_aliases VALUES (?,?)');
  const putEdge = remote.prepare('INSERT OR IGNORE INTO promoted_edges VALUES (?,?)');
  const save = remote.prepare('INSERT OR REPLACE INTO archive_rows VALUES (?,?,?,?,?)');
  const cursor = remote.prepare(
    'INSERT INTO archive_promotion_progress VALUES (?,?) ON CONFLICT(local_scope) DO UPDATE SET sequence=excluded.sequence'
  );
  for (const record of batch) {
    const instant = now();
    verifyAdmission(proof, source, instant);
    if (new Date(instant).toISOString().slice(0, 10) !== day)
      throw new Error('UTC budget window changed');
    const localObject = await files.get(record.object_key);
    const packed = Buffer.from(await new Response(localObject.body).arrayBuffer());
    const { table, rows, raw } = validatePromotedSegment(record, packed);
    await bucket.put(record.object_key, packed, { onlyIf: { etagDoesNotMatch: '*' } });
    await verifyArchiveObject(bucket, record.object_key, record.packed_sha, packed.length, raw);
    remote.exec('BEGIN IMMEDIATE');
    try {
      remote
        .prepare('INSERT OR IGNORE INTO archive_segments VALUES (?,?,?,?,?)')
        .run(record.object_key, record.packed_sha, packed.length, raw.length, rows.length);
      remote
        .prepare('INSERT INTO archive_outbox(object_key,packed) VALUES (?,?)')
        .run(record.object_key, packed);
      rows.forEach((r, slot) => {
        save.run(table, r.id, r.revision, record.object_key, slot);
        const graph = rawReferenceGraph(table, r.row);
        for (const k of graph.keys) putAlias.run(k, r.id);
        if (graph.peer) {
          putEdge.run(r.id, graph.peer);
          putEdge.run(graph.peer, r.id);
        }
      });
      cursor.run(localScope, record.sequence);
      remote.exec('COMMIT');
    } catch (e) {
      remote.exec('ROLLBACK');
      throw e;
    }
  }
  remote.prepare('UPDATE archive_budget_runs SET completed=1 WHERE id=?').run(reservation);
  return { promoted: batch.length, bytes };
}
