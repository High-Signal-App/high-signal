import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

// Apply only externally published references or originals gathered independent
// of the two local attention verifiers. Respect when the Mac first observed them.
export function referenceReplay(source: DatabaseSync, target: DatabaseSync) {
  if (!source.prepare("SELECT 1 FROM sqlite_master WHERE name='local_attention_references'").get())
    return () => {};
  const allowed = new Set([
    'entities',
    'signals',
    'review_status',
    'evidence',
    'source_documents',
    'events',
  ]);
  target.exec(
    'CREATE TABLE IF NOT EXISTS local_attention_compare_references(seq INTEGER PRIMARY KEY,digest TEXT NOT NULL)'
  );
  let seq = Number(
    target.prepare('SELECT MAX(seq) AS seq FROM local_attention_compare_references').get()?.seq ?? 0
  );
  if (
    seq &&
    source.prepare('SELECT digest FROM local_attention_references WHERE seq=?').get(seq)?.digest !==
      target.prepare('SELECT digest FROM local_attention_compare_references WHERE seq=?').get(seq)
        ?.digest
  )
    throw new Error('Changed reference checkpoint');
  return (until: number) => {
    for (const ref of source
      .prepare(
        'SELECT * FROM local_attention_references WHERE seq>? AND recorded_at<? ORDER BY seq'
      )
      .iterate(seq, until)) {
      const kind = String(ref.kind);
      if (!allowed.has(kind) || Number(ref.seq) !== seq + 1)
        throw new Error('Reference journal gap or unsupported table');
      const bytes = gunzipSync(ref.body as Uint8Array);
      if (createHash('sha256').update(bytes).digest('hex') !== ref.digest)
        throw new Error('Changed reference payload');
      const rows = JSON.parse(bytes.toString()) as Array<Record<string, SQLInputValue>>;
      target.exec('BEGIN IMMEDIATE');
      try {
        if (kind === 'review_status') {
          const apply = target.prepare(
            "UPDATE signals SET review_status=? WHERE id=? AND review_status='published'"
          );
          for (const row of rows) apply.run(row.review_status, row.id);
        } else {
          const columns = target
            .prepare('PRAGMA table_info(' + kind + ')')
            .all()
            .map((c) => String(c.name));
          const conflict = ['signals', 'entities'].includes(kind)
            ? 'DO UPDATE SET ' +
              columns
                .filter((c) => c !== 'id')
                .map((c) => c + '=excluded.' + c)
                .join(',')
            : 'DO NOTHING';
          const apply = target.prepare(
            'INSERT INTO ' +
              kind +
              '(' +
              columns.join(',') +
              ') VALUES(' +
              columns.map(() => '?').join(',') +
              ') ON CONFLICT(id) ' +
              conflict
          );
          for (const row of rows) {
            if (Object.keys(row).length !== columns.length || columns.some((c) => !(c in row)))
              throw new Error('Reference schema changed');
            apply.run(...columns.map((c) => row[c]));
          }
        }
        target
          .prepare('INSERT INTO local_attention_compare_references VALUES(?,?)')
          .run(ref.seq, ref.digest);
        target.exec('COMMIT');
        seq = Number(ref.seq);
      } catch (err) {
        target.exec('ROLLBACK');
        throw err;
      }
    }
  };
}
