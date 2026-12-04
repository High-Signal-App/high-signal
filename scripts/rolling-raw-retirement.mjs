import { ownerDiskBucket } from './rolling-raw-local-capture.mjs';
import { validatePromotedSegment } from './rolling-raw-promotion.mjs';
import { referenceFields, isVerifiedInventory } from './rolling-raw-publications.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { nextRetirementBatch, acknowledgeRetirementBatch } from './rolling-raw-archive.mjs';

const stages = {
  events: [
    'id',
    'source',
    'source_url',
    'published_at',
    'title',
    'content',
    'primary_entity_id',
    'raw_hash',
    'ingested_at',
    'fetch_run_id',
    'source_document_id',
  ],
  source_documents: [
    'id',
    'source',
    'canonical_url',
    'fetched_at',
    'published_at',
    'raw_hash',
    'raw_text',
    'raw_json',
    'parsed_fields',
    'created_at',
    'document_key',
  ],
};
const quote = (name) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Unsupported SQL identifier');
  return '"' + name + '"';
};
const windows = 'hs_raw_retention_window';
const tokenPattern = /^[a-f0-9]{24}$/;
const changes = 'hs_raw_retention_changes';
const maxSeconds = 1800;
const maxChanges = 4096;
const maxChunk = 500_000;
const maxRows = 128;

const schemaQuery =
  "SELECT json_group_array(json_array(type,name,tbl_name,coalesce(sql,''))) AS catalog FROM (SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name)";
const sha = (s) => createHash('sha256').update(s).digest('hex');
export async function inspectSchema(db) {
  const catalog = (await db.prepare(schemaQuery).first()).catalog;
  if (typeof catalog !== 'string' || Buffer.byteLength(catalog) > 750000)
    throw new Error('Unreviewable schema size');
  return { catalog, sha256: sha(catalog) };
}

function triggers(fields, token) {
  if (!tokenPattern.test(token)) throw new Error('Invalid session token');
  return Object.entries(fields).flatMap(([table, columns]) => {
    if (!columns.length) throw new Error('Missing publication columns');
    // An in-place reference edit matters even when rowid stays fixed. A delete
    // only removes citations. An INSERT OR REPLACE executes the INSERT guard.
    return ['insert', 'update'].map((op) => {
      const name = 'hs_raw_observe_' + token + '_' + table + '_' + op;
      const action = op === 'insert' ? 'INSERT' : 'UPDATE OF ' + columns.map(quote).join(',');
      return {
        name,
        sql:
          'CREATE TRIGGER ' +
          quote(name) +
          ' AFTER ' +
          action +
          ' ON ' +
          quote(table) +
          ' WHEN EXISTS(SELECT 1 FROM ' +
          windows +
          " WHERE token='" +
          token +
          "' AND until_epoch>unixepoch()) AND (SELECT coalesce(max(seq),0) FROM " +
          changes +
          ')<=' +
          maxChanges +
          ' BEGIN INSERT INTO ' +
          changes +
          "(source,record) VALUES('" +
          table +
          "',NEW.rowid); END",
      };
    });
  });
}

// No observer matches outside this bounded session, even after host power loss.
// Source writes stop adding entries at the first overflow marker.
export async function openWindow(db, ledger, admission, ttl = maxSeconds) {
  if (
    !/^[a-f0-9]{64}$/.test(
      ledger.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get()?.scope ?? ''
    )
  )
    throw new Error('Verified remote archive ledger required');
  const now = Date.now();
  if (
    !Number.isSafeInteger(admission?.observedAt) ||
    admission.observedAt > now ||
    now - admission.observedAt > 1800000 ||
    !Number.isSafeInteger(admission.availableD1Reads) ||
    admission.availableD1Reads < 1500000
  )
    throw new Error('Fresh D1 read allocation required');
  if (
    !Number.isSafeInteger(admission?.availableD1Writes) ||
    admission.availableD1Writes < 5000 ||
    typeof admission.approvedSchemaSha256 !== 'string'
  )
    throw new Error('Reviewed schema and D1 allocation required');
  const before = await inspectSchema(db);
  if (before.sha256 !== admission.approvedSchemaSha256)
    throw new Error('Production schema differs from the reviewed source');
  const inspected = JSON.parse(before.catalog);
  for (const table of Object.keys(stages)) {
    const indices = inspected.filter(([ty, , ,]) => ty === 'index').filter((o) => o[2] === table);
    if (
      indices.length > 11 ||
      inspected.some(
        ([ty, , t, code]) => ty === 'trigger' && t === table && /\bDELETE\s+ON\b/i.test(code)
      )
    )
      throw new Error('Unsupported raw-table write amplification');
  }
  const policy = referenceFields;
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > maxSeconds)
    throw new Error('Invalid lease duration');
  const token = randomBytes(12).toString('hex'),
    observers = triggers(policy, token);
  if (!observers.length) throw new Error('Missing publication policy');
  const old = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE name=? OR name='hs_raw_retention_changes' OR name GLOB 'hs_raw_observe_*' LIMIT 1"
    )
    .bind(windows)
    .first();
  if (old) throw new Error('Existing lease must be recovered by its operator');
  const names = Object.keys(policy);
  const actual = await db.batch(
    names.map((t) => db.prepare('PRAGMA table_info(' + quote(t) + ')'))
  );
  for (let i = 0; i < names.length; i++) {
    const columns = new Set(actual[i].results.map((c) => c.name));
    if (!policy[names[i]].every((c) => columns.has(c)))
      throw new Error('Publication schema changed');
  }
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS retention_windows(day TEXT PRIMARY KEY,token TEXT NOT NULL) WITHOUT ROWID'
  );
  const day = new Date(now).toISOString().slice(0, 10);
  if (
    !ledger.prepare('INSERT OR IGNORE INTO retention_windows VALUES (?,?)').run(day, token).changes
  )
    throw new Error('Daily mutation window already used');
  await db.batch([
    db.prepare(
      'CREATE TABLE ' +
        windows +
        '(token TEXT PRIMARY KEY,until_epoch INTEGER NOT NULL,dirty INTEGER NOT NULL CHECK(dirty IN (0,1))) WITHOUT ROWID'
    ),
    db.prepare('INSERT INTO ' + windows + ' VALUES (?,unixepoch()+?,0)').bind(token, ttl),
    db.prepare(
      'CREATE TABLE ' +
        changes +
        '(seq INTEGER PRIMARY KEY,source TEXT NOT NULL,record INTEGER NOT NULL)'
    ),
    ...observers.map((o) => db.prepare(o.sql)),
  ]);
  const current = await inspectSchema(db);
  const installed = new Set([windows, changes, ...observers.map((o) => o.name)]);
  const baseline = JSON.stringify(JSON.parse(current.catalog).filter((o) => !installed.has(o[1])));
  const w = { token, observers, policy, catalog: current.catalog, admission };
  if (sha(baseline) !== before.sha256) {
    await closeWindow(db, w);
    throw new Error('Schema changed during installation');
  }
  return w;
}

export async function closeWindow(db, w) {
  const row = await db.prepare('SELECT token FROM ' + windows).first();
  if (row?.token !== w.token) throw new Error('Refusing to close another lease');
  // The singleton remains until all of this lease's observers drop atomically.
  await db.batch([
    ...w.observers.map((o) => db.prepare('DROP TRIGGER ' + quote(o.name))),
    db.prepare('DROP TABLE ' + changes),
    db.prepare('DROP TABLE ' + windows),
  ]);
}

export async function closeExpiredWindow(db, ledger) {
  const live = await db
    .prepare('SELECT token,until_epoch<=unixepoch() expired FROM ' + windows)
    .first();
  if (
    live?.expired !== 1 ||
    !ledger.prepare('SELECT 1 FROM retention_windows WHERE token=?').get(live.token)
  )
    throw new Error('Only an expired window owned by this local ledger can be recovered');
  const observers = triggers(referenceFields, live.token);
  const actual = (
    await db
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name GLOB 'hs_raw_observe_*'"
      )
      .all()
  ).results;
  const byName = new Map(actual.map((o) => [o.name, o.sql]));
  if (actual.length !== observers.length || observers.some((o) => byName.get(o.name) !== o.sql))
    throw new Error('Expired window observers need operator inspection');
  await closeWindow(db, { token: live.token, observers });
}

async function watermark(db, w) {
  if ((await inspectSchema(db)).catalog !== w.catalog) throw new Error('Retirement schema changed');
  const state = await db
    .prepare(
      'SELECT until_epoch>unixepoch() alive,(SELECT coalesce(max(seq),0) FROM ' +
        changes +
        ') seq FROM ' +
        windows +
        ' WHERE token=?'
    )
    .bind(w.token)
    .first();
  if (state?.alive !== 1 || state.seq > maxChanges)
    throw new Error('Publication lease expired or exceeded its change budget');
  return state.seq;
}

async function ready(db, w, inventory) {
  if ((await watermark(db, w)) !== inventory.seq)
    throw new Error('Publication inventory invalidated; refresh recent changes');
}

export async function refreshPublicationChanges(db, w, inventory, readRows) {
  if (inventory.token !== w.token || !Number.isSafeInteger(inventory.seq) || inventory.seq < 0)
    throw new Error('Wrong inventory session');
  const end = await watermark(db, w);
  while (inventory.seq < end) {
    const rows = (
      await db
        .prepare(
          'SELECT seq,source,record FROM ' +
            changes +
            ' WHERE seq>? AND seq<=? ORDER BY seq LIMIT 128'
        )
        .bind(inventory.seq, end)
        .all()
    ).results;
    if (!rows.length || rows[0].seq !== inventory.seq + 1)
      throw new Error('Missing citation changes');
    const pending = new Map();
    for (const { source, record } of rows) {
      if (!Object.hasOwn(w.policy, source)) throw new Error('Unrecognized publication source');
      if (!pending.has(source)) pending.set(source, new Set());
      pending.get(source).add(record);
    }
    for (const [table, ids] of pending) {
      const fields = w.policy[table].map(quote).join(',');
      const result = await db
        .prepare(
          'SELECT ' +
            fields +
            ' FROM ' +
            quote(table) +
            ' WHERE rowid IN (SELECT value FROM json_each(?))'
        )
        .bind(JSON.stringify([...ids]))
        .all();
      await readRows(table, result.results);
    }
    inventory.seq = rows.at(-1).seq;
  }
}

function matches(table, fields) {
  const j = (i) => "json_extract(j.value,'$[" + i + "]')";
  const equal = fields.map((field, i) => 'a.' + quote(field) + ' IS ' + j(i + 1)).join(' AND ');
  const isEvent = table === 'events';
  const times = isEvent
    ? 'a.published_at<?3 AND a.ingested_at<?3'
    : 'a.fetched_at<?3 AND a.created_at<?3 AND (a.published_at IS NULL OR a.published_at<?3)';
  const linked = isEvent
    ? '(a.source_document_id IS NULL OR EXISTS(SELECT 1 FROM source_documents d WHERE d.id=a.source_document_id AND d.canonical_url IS ' +
      j(fields.length + 1) +
      '))'
    : 'NOT EXISTS(SELECT 1 FROM events e INDEXED BY events_source_document_idx WHERE e.source_document_id=a.id)';
  // Compare the entire catalog in the DELETE statement. D1 forbids the
  // table-valued schema_version pragma. A new table, index or changed
  // observer therefore invalidates this statement even after the last read.
  return (
    'DELETE FROM ' +
    quote(table) +
    ' WHERE EXISTS(SELECT 1 FROM ' +
    windows +
    ' WHERE token=?2 AND until_epoch>unixepoch() AND (SELECT coalesce(max(seq),0) FROM ' +
    changes +
    ')=?5) AND (' +
    schemaQuery +
    ') IS ?4' +
    ' AND rowid IN (SELECT a.rowid FROM json_each(?1) j JOIN ' +
    quote(table) +
    ' a ON a.rowid=' +
    j(0) +
    ' WHERE ' +
    equal +
    ' AND ' +
    times +
    ' AND ' +
    linked +
    ') RETURNING id'
  );
}

function chunked(rows) {
  const batches = [];
  let next = [],
    bytes = 2;
  for (const row of rows) {
    const n = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (n + 2 > maxChunk) throw new Error('Raw row exceeds conditional statement budget');
    if (next.length && (bytes + n > maxChunk || next.length === maxRows)) {
      batches.push(next);
      next = [];
      bytes = 2;
    }
    next.push(row);
    bytes += n;
  }
  if (next.length) batches.push(next);
  return batches;
}

export async function retireNext({
  db,
  ledger,
  window,
  inventory,
  clock = Date.now,
  maxCandidates,
}) {
  // An inventory may only come from the publication collector for this lease.
  if (
    !isVerifiedInventory(inventory) ||
    inventory.token !== window.token ||
    typeof inventory.protectedRow !== 'function' ||
    !Number.isSafeInteger(maxCandidates) ||
    maxCandidates < 1
  )
    throw new Error('Missing inventories or write allowance');
  const scope = ledger.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get()?.scope;
  if (!/^[0-9a-f]{64}$/.test(scope ?? '') || inventory.archiveScope !== scope)
    throw new Error('Owner-local preparation cannot authorize retirement');
  const batch = nextRetirementBatch(ledger);
  if (!batch) return null;
  if (batch.rows.length > maxCandidates) throw new Error('Retirement size budget exhausted');
  await ready(db, window, inventory);
  const fields = stages[batch.table];
  // Schema changes, including source_documents.raw_text_event_id, invalidate the
  // reviewed external/reference policy rather than silently comparing fewer cells.
  const both = await db.batch(
    Object.keys(stages).map((t) => db.prepare('PRAGMA table_info(' + quote(t) + ')'))
  );
  for (const [i, table] of Object.keys(stages).entries())
    if (JSON.stringify(both[i].results.map((r) => r.name)) !== JSON.stringify(stages[table]))
      throw new Error('Raw storage schema changed');
  const capture = batch.rows.filter((r) => {
    if (JSON.stringify(Object.keys(r.row)) !== JSON.stringify(['rowid', ...fields]))
      throw new Error('Archive schema changed');
    // Public reference extraction has a defined grammar for normal product keys.
    // Future provider-assigned IDs must remain online until the collector covers them.
    if (
      !/^[0-9a-f]{16}$/i.test(r.row.id) ||
      (r.row.source_document_id && !/^[0-9a-f]{16}$/i.test(r.row.source_document_id))
    )
      return false;
    return !r.requiresDocumentResolution && !inventory.protectedRow(batch.table, r);
  });
  const rows = capture.map((r) => [
    r.row.rowid,
    ...fields.map((f) => r.row[f]),
    ...(batch.table === 'events' ? [r.linkedDocumentUrl] : []),
  ]);
  const cutoff = Math.floor(clock() / 1000) - 7 * 86400,
    removed = [];
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS attempted_retirements(feed TEXT,id TEXT,PRIMARY KEY(feed,id)) WITHOUT ROWID'
  );
  const sql = matches(batch.table, fields);
  const source = window.catalog;
  ledger.exec(
    'CREATE TABLE IF NOT EXISTS retirement_write_reservations(day TEXT PRIMARY KEY,rows INTEGER NOT NULL) WITHOUT ROWID'
  );
  const day = new Date(clock()).toISOString().slice(0, 10);
  const credit = window.admission.availableD1Writes - 5000;
  const hold = ledger.prepare(
    'INSERT INTO retirement_write_reservations VALUES (?,?) ON CONFLICT(day) DO UPDATE SET rows=rows+excluded.rows WHERE rows+excluded.rows<=?'
  );
  if (
    rows.length &&
    (rows.length * 16 > credit ||
      !hold.run(day, rows.length * 16, Math.min(270336, credit)).changes)
  )
    throw new Error('Daily D1 retirement allocation exhausted');
  // The outbox and archived original are retained after partial success/crash.
  // Replaying the exact predicate cannot delete a changed replacement row.
  for (const values of chunked(rows)) {
    await inventory.assertHeld();
    // Register recovery before sending D1 a request so an ambiguous network
    // commit can still be repaired when a future publication cites the row.
    const remember = ledger.prepare('INSERT OR IGNORE INTO attempted_retirements VALUES (?,?)');
    ledger.exec('BEGIN IMMEDIATE');
    try {
      for (const v of values) remember.run(batch.table, v[1]);
      ledger.exec('COMMIT');
    } catch (e) {
      ledger.exec('ROLLBACK');
      throw e;
    }
    const result = await db
      .prepare(sql)
      .bind(JSON.stringify(values), window.token, cutoff, source, inventory.seq)
      .all();
    if (!result.success) throw new Error('Conditional retirement failed');
    removed.push(...result.results.map((r) => r.id));
    await ready(db, window, inventory);
  }
  await inventory.assertHeld();
  await ready(db, window, inventory);
  acknowledgeRetirementBatch(ledger, batch);
  return {
    queued: batch.rows.length,
    protected: batch.rows.length - rows.length,
    retired: removed.length,
    idsDigest: createHash('sha256').update(JSON.stringify(removed)).digest('hex'),
  };
}

// The publication coordinator must call this before activating the edition.
// Failure leaves publication blocked and recovery entries intact.
export async function restoreNewCitations({
  db,
  ledger,
  window,
  inventory,
  directory,
  maxRows = 128,
}) {
  if (
    !isVerifiedInventory(inventory) ||
    inventory.token !== window.token ||
    ledger.prepare('SELECT scope FROM archive_scope WHERE singleton=1').get()?.scope !==
      inventory.archiveScope ||
    !Number.isInteger(maxRows) ||
    maxRows < 1 ||
    maxRows > 128
  )
    throw new Error('Active reviewed citation inventory required');
  await inventory.assertHeld();
  const state = ledger
    .prepare("SELECT 1 FROM sqlite_master WHERE name='attempted_retirements'")
    .get();
  if (!state) return { restored: 0, complete: true };
  const found = [];
  for (const a of ledger
    .prepare(
      "SELECT feed,id FROM attempted_retirements ORDER BY CASE WHEN feed='source_documents' THEN 0 ELSE 1 END,id"
    )
    .iterate()) {
    if (inventory.protectsId(a.id)) found.push(a);
    if (found.length > maxRows) break;
  }
  const work = found.slice(0, maxRows);
  const files = ownerDiskBucket(directory);
  const lookup = ledger.prepare(
    'SELECT a.slot,s.* FROM archive_rows a JOIN archive_segments s USING(object_key) WHERE a.feed=? AND a.id=?'
  );
  let restored = 0;
  for (const { feed, id } of work) {
    await inventory.assertHeld();
    const live = await db
      .prepare('SELECT id FROM ' + quote(feed) + ' WHERE id=?')
      .bind(id)
      .first();
    if (!live) {
      const segment = lookup.get(feed, id);
      if (!segment) throw new Error('Missing immutable archive receipt for cited ID');
      const file = await files.get(segment.object_key);
      const packed = Buffer.from(await new Response(file.body).arrayBuffer());
      const { rows, table } = validatePromotedSegment(segment, packed);
      const r = rows[segment.slot]?.row;
      if (
        !r ||
        r.id !== id ||
        table !== feed ||
        JSON.stringify(Object.keys(r)) !== JSON.stringify(['rowid', ...stages[feed]])
      )
        throw new Error('Restore source differs from the retired record');
      if (
        feed === 'events' &&
        r.source_document_id &&
        !(await db
          .prepare('SELECT id FROM source_documents WHERE id=?')
          .bind(r.source_document_id)
          .first())
      )
        throw new Error('Restore the referenced source document before making its citation public');
      // IDs are authoritative. Prefer the original physical rowid when free.
      // Another row using that slot, or a conflicting unique key, requires
      // operator reconciliation; an extant ID is never overwritten.
      const columns = ['rowid', ...stages[feed]];
      const sql =
        'INSERT INTO ' +
        quote(feed) +
        '(' +
        columns.map(quote).join(',') +
        ') SELECT ' +
        columns.map(() => '?').join(',') +
        ' WHERE NOT EXISTS(SELECT 1 FROM ' +
        quote(feed) +
        ' WHERE id=?) AND (' +
        schemaQuery +
        ') IS ?';
      const spent = ledger.prepare(
        'INSERT INTO retirement_write_reservations VALUES (?,?) ON CONFLICT(day) DO UPDATE SET rows=rows+excluded.rows WHERE rows+excluded.rows<=?'
      );
      const day = new Date().toISOString().slice(0, 10);
      const credit = Math.min(270336, window.admission.availableD1Writes - 5000);
      if (credit < 16 || !spent.run(day, 16, credit).changes)
        throw new Error('Recovery D1 write allocation exhausted');
      const outcome = await db
        .prepare(sql)
        .bind(...columns.map((k) => r[k]), id, window.catalog)
        .run();
      if (
        !outcome.success ||
        !(await db
          .prepare('SELECT id FROM ' + quote(feed) + ' WHERE id=?')
          .bind(id)
          .first())
      )
        throw new Error('Could not rehydrate cited archive record');
      restored++;
    }
    ledger.prepare('DELETE FROM attempted_retirements WHERE feed=? AND id=?').run(feed, id);
  }
  return { restored, complete: found.length <= maxRows };
}
