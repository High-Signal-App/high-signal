import { Hono } from 'hono';

type Env = { DB: D1Database; ADMIN_TOKEN?: string; LOCAL_ATTENTION_HANDOFF?: string };
type Cell = number | string | null;
type Row = Record<string, Cell>;
type Change = { table: string; before: Row | null; after: Row };
type Handoff = {
  version: number;
  start: number;
  end: number;
  slots: number;
  unacknowledged_requests: number;
  changes: Change[];
  outbox: Array<{ path: string; body: unknown }>;
};

const tables = new Map([
  ['digg_clusters', ['short_id']],
  ['mts_situations', ['situation_id']],
  ['digg_signal_links', ['short_id', 'signal_id']],
  ['mts_signal_links', ['situation_id', 'signal_id']],
  ['digg_feed_state', ['feed_kind']],
  ['mts_feed_state', ['feed_key']],
  ['digg_feed_snapshots', ['id']],
  ['mts_feed_snapshots', ['id']],
]);

export function editionFor(end: number) {
  return new Date((end + 19800) * 1000).toISOString().slice(0, 10);
}

async function unpack(db: D1Database, digest: string): Promise<Handoff> {
  const { results } = await db
    .prepare(
      'SELECT part,encoded FROM attention_handoff_parts WHERE digest=? AND expires_at>unixepoch() ORDER BY part LIMIT 401'
    )
    .bind(digest)
    .all<{ part: number; encoded: string }>();
  if (!results.length || results.length > 400) throw new Error('Missing or oversized handoff');
  const chunks = results.map(({ part, encoded }, i) => {
    if (part !== i || encoded.length > 64000) throw new Error('Invalid handoff chunk');
    return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  });
  const compressed = new Blob(chunks);
  const stream = compressed.stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const decoded: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 16 * 1024 * 1024) {
      await reader.cancel();
      throw new Error('Handoff exceeded expanded size limit');
    }
    decoded.push(new Uint8Array(value));
  }
  const bytes = await new Blob(decoded).arrayBuffer();
  const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  if (actual !== digest) throw new Error('Handoff checksum mismatch');
  const data: Handoff = JSON.parse(new TextDecoder().decode(bytes));
  const now = Date.now() / 1000;
  if (
    data.version !== 1 ||
    !Number.isSafeInteger(data.end) ||
    data.end % 1800 ||
    data.end - data.start !== 86400 ||
    data.end > now ||
    now - data.end >= 86400 ||
    data.slots !== 48 ||
    data.unacknowledged_requests !== 0 ||
    !Array.isArray(data.changes) ||
    data.changes.length > 12000 ||
    !Array.isArray(data.outbox) ||
    data.outbox.length > 1000 ||
    data.outbox.some((x) => !['/events', '/sync'].includes(x.path))
  )
    throw new Error('Stale or invalid daily handoff');
  return data;
}

function assertNoRows(db: D1Database, query: string, ...args: unknown[]) {
  return db
    .prepare('INSERT INTO attention_handoff_assertion(ok) SELECT 0 WHERE ' + query)
    .bind(...args);
}

// Bulk-bind JSON values; one indexed old-row assertion and one upsert per small group.
function* groupedRows(group: Change[], keys: string[], cols: string[]) {
  const seen = new Set<string>();
  let rows: Change[] = [];
  let size = 0;
  for (const row of group) {
    for (const value of row.before === null ? [row.after] : [row.before, row.after]) {
      if (
        !value ||
        Object.keys(value).length !== cols.length ||
        cols.some(
          (k) =>
            !(k in value) ||
            ![null, 'number', 'string'].includes(value[k] === null ? null : typeof value[k])
        )
      )
        throw new Error('Invalid row schema');
    }
    const id = JSON.stringify(keys.map((k) => row.after[k]));
    if (
      seen.has(id) ||
      keys.some(
        (k) => row.after[k] === null || (row.before !== null && row.before[k] !== row.after[k])
      )
    )
      throw new Error('Changed or duplicate primary key');
    seen.add(id);
    const bytes = new TextEncoder().encode(JSON.stringify(row)).byteLength + 2;
    if (bytes > 250000) throw new Error('Row exceeds daily handoff budget');
    if (size + bytes > 250000 && rows.length) {
      yield rows;
      rows = [];
      size = 0;
    }
    rows.push(row);
    size += bytes;
  }
  if (rows.length) yield rows;
}

export async function stateBatch(db: D1Database, data: Handoff, digest: string) {
  const statements = [
    assertNoRows(
      db,
      'EXISTS(SELECT 1 FROM attention_handoff_applied) AND NOT EXISTS(SELECT 1 FROM attention_handoff_applied WHERE end=?)',
      data.start
    ),
    assertNoRows(
      db,
      "NOT EXISTS(SELECT 1 FROM attention_handoff_progress WHERE digest=? AND last_outbox=? AND next_hash='')",
      digest,
      data.outbox.length
    ),
  ];
  const changed = new Map<string, Change[]>();
  for (const item of data.changes) {
    if (!tables.has(item.table)) throw new Error('Unsupported handoff table');
    const group = changed.get(item.table) ?? [];
    group.push(item);
    changed.set(item.table, group);
  }
  for (const [table, keys] of tables) {
    const group = changed.get(table);
    if (!group) continue;
    const info = await db.prepare('PRAGMA table_info(' + table + ')').all<{ name: string }>();
    const cols = info.results.map((x) => x.name);
    if (!cols.length || cols.some((x) => !/^[a-z][a-z0-9_]*$/.test(x)))
      throw new Error('Unexpected handoff schema');
    const key = keys
      .map((k) => 's.' + k + " IS json_extract(j.value,'$.after." + k + "')")
      .join(' AND ');
    const same = cols
      .map((k) => 's.' + k + " IS json_extract(j.value,'$.before." + k + "')")
      .join(' AND ');
    const select = cols.map((k) => "json_extract(j.value,'$.after." + k + "')").join(',');
    const update = cols
      .filter((c) => !keys.includes(c))
      .map((c) => c + '=excluded.' + c)
      .join(',');
    const flush = (rows: Change[]) => {
      const payload = JSON.stringify(rows);
      // Failing any assertion aborts even prior tables in the D1 batch.
      statements.push(
        assertNoRows(
          db,
          "EXISTS(SELECT 1 FROM json_each(?) j WHERE CASE WHEN json_type(j.value,'$.before')='null' THEN EXISTS(SELECT 1 FROM " +
            table +
            ' s WHERE ' +
            key +
            ') ELSE NOT EXISTS(SELECT 1 FROM ' +
            table +
            ' s WHERE ' +
            key +
            ' AND ' +
            same +
            ') END)',
          payload
        )
      );
      statements.push(
        db
          .prepare(
            'INSERT INTO ' +
              table +
              '(' +
              cols.join(',') +
              ') SELECT ' +
              select +
              ' FROM json_each(?) j WHERE true ON CONFLICT(' +
              keys.join(',') +
              ') DO UPDATE SET ' +
              update
          )
          .bind(payload)
      );
    };
    for (const rows of groupedRows(group, keys, cols)) flush(rows);
  }
  statements.push(
    db
      .prepare(
        'INSERT INTO attention_handoff_applied(digest,edition,start,end,completed_at) VALUES(?,?,?,?,unixepoch())'
      )
      .bind(digest, editionFor(data.end), data.start, data.end)
  );
  statements.push(db.prepare('DELETE FROM attention_handoff_parts WHERE digest=?').bind(digest));
  statements.push(db.prepare('DELETE FROM attention_handoff_progress WHERE digest=?').bind(digest));
  return statements;
}

async function hashMessage(path: string, body: string, tail: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([path, body, tail]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

async function originalMessages(outbox: Handoff['outbox']) {
  let head = '';
  const messages = [];
  for (let i = outbox.length - 1; i >= 0; i--) {
    const { path, body } = outbox[i]!;
    const item = { path, body: JSON.stringify(body), tail: head };
    head = await hashMessage(path, item.body, head);
    messages.push(item);
  }
  return { head, messages: messages.reverse() };
}

export function attentionHandoffRoute(
  original: (path: string, payload: unknown, env: Env) => Promise<Response>
) {
  const route = new Hono<{ Bindings: Env }>();
  route.post('/:digest/:action', async (c) => {
    if (c.env.LOCAL_ATTENTION_HANDOFF !== 'daily')
      return c.json({ error: 'handoff_inactive' }, 409);
    const { digest, action } = c.req.param();
    if (!/^[a-f0-9]{64}$/.test(digest)) return c.json({ error: 'invalid_digest' }, 400);
    const db = c.env.DB;
    if (
      await db
        .prepare('SELECT 1 FROM attention_handoff_applied WHERE digest=?')
        .bind(digest)
        .first()
    )
      return c.json({ done: true });
    if (action === 'original') {
      const msg = await c.req.json<{ path: string; body: string; tail: string; index: number }>();
      if (
        !['/events', '/sync'].includes(msg.path) ||
        typeof msg.body !== 'string' ||
        typeof msg.tail !== 'string'
      )
        return c.json({ error: 'invalid_original' }, 400);
      const token = await hashMessage(msg.path, msg.body, msg.tail);
      const progress = await db
        .prepare('SELECT next_hash,last_outbox FROM attention_handoff_progress WHERE digest=?')
        .bind(digest)
        .first<{ next_hash: string; last_outbox: number }>();
      if (!progress || token !== progress.next_hash || msg.index !== progress.last_outbox)
        return c.json({ error: 'unexpected_original' }, 409);
      const response = await original(msg.path, JSON.parse(msg.body), c.env);
      if (!response.ok) return c.json({ error: 'original_source_delivery_failed' }, 502);
      const result = await db
        .prepare(
          'UPDATE attention_handoff_progress SET last_outbox=last_outbox+1,next_hash=? WHERE digest=? AND next_hash=? AND last_outbox=?'
        )
        .bind(msg.tail, digest, token, msg.index)
        .run();
      if (result.meta.changes !== 1) return c.json({ error: 'delivery_cursor_changed' }, 409);
      return c.json({ accepted: true });
    }
    if (!['prepare', 'commit'].includes(action))
      return c.json({ error: 'unsupported_action' }, 400);
    const data = await unpack(db, digest);
    const edition = editionFor(data.end);
    if (
      await db
        .prepare('SELECT 1 FROM attention_handoff_applied WHERE edition=?')
        .bind(edition)
        .first()
    )
      return c.json({ error: 'different_batch_already_applied' }, 409);
    if (action === 'prepare') {
      const { head, messages } = await originalMessages(data.outbox);
      await db
        .prepare(
          'INSERT INTO attention_handoff_progress(digest,edition,last_outbox,next_hash) VALUES(?,?,0,?) ON CONFLICT(digest) DO NOTHING'
        )
        .bind(digest, edition, head)
        .run();
      const next = Number(
        await db
          .prepare('SELECT last_outbox FROM attention_handoff_progress WHERE digest=?')
          .bind(digest)
          .first('last_outbox')
      );
      return c.json({ done: false, next, messages: messages.slice(next) });
    }
    await db.batch(await stateBatch(db, data, digest));
    return c.json({ done: true });
  });
  return route;
}
