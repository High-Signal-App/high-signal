import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { adminRoute } from '../../workers/api/src/routes/admin';
import { localAttentionBinding } from '../local-attention-db';
import { referenceReplay } from './replay-references';

type Operation = { seq: number; slot: number; path: string; body: string; recorded_at: number };

const allowed = new Set([
  '/events',
  '/sync',
  '/digg/verification-results',
  '/mts/verification-results',
]);

function signature(row: Operation) {
  return createHash('sha256')
    .update(JSON.stringify([row.seq, row.slot, row.path, row.body, row.recorded_at]))
    .digest('hex');
}

// Read the journal of the independent local verifier. The comparison database
// owns a separate cursor so retries never duplicate an accepted admin operation.
export function replayVerifications(source: DatabaseSync, target: DatabaseSync) {
  source.exec('BEGIN');
  if (!source.prepare("SELECT 1 FROM sqlite_master WHERE name='local_attention_journal'").get())
    throw new Error('The local verification journal is not ready');
  target.exec(`CREATE TABLE IF NOT EXISTS local_attention_compare_journal(
    seq INTEGER PRIMARY KEY, recorded_at INTEGER NOT NULL, digest TEXT NOT NULL)`);
  const latest = target
    .prepare(
      'SELECT seq, recorded_at, digest FROM local_attention_compare_journal ORDER BY seq DESC LIMIT 1'
    )
    .get();
  let seq = Number(latest?.seq ?? 0);
  let time = Number(latest?.recorded_at ?? 0);
  if (latest) {
    const event = source.prepare('SELECT * FROM local_attention_journal WHERE seq=?').get(seq);
    if (!event || signature(event as Operation) !== latest.digest)
      throw new Error('Local verifier journal changed after a comparison checkpoint');
  }
  const bySequence = source.prepare(
    'SELECT * FROM local_attention_journal WHERE seq>? ORDER BY seq'
  );
  const existsSlot = target.prepare('SELECT 1 FROM local_attention_slots WHERE slot=?');
  const record = target.prepare('INSERT INTO local_attention_compare_journal VALUES(?,?,?)');
  const applyReferences = referenceReplay(source, target);
  const binding = localAttentionBinding(target);
  const token = randomBytes(32).toString('hex');
  return async (beforeMs: number) => {
    for (const event of bySequence.iterate(seq)) {
      const row = event as Operation;
      if (row.seq !== seq + 1 || !Number.isSafeInteger(row.recorded_at) || row.recorded_at < time)
        throw new Error('Local verification journal has a gap or out-of-order clock');
      if (row.recorded_at >= beforeMs) break;
      if (!allowed.has(row.path) || !existsSlot.get(row.slot))
        throw new Error(
          'Local verification operation lacks a supported path or a locally observed slot'
        );
      applyReferences(row.recorded_at);
      const realNow = Date.now;
      target.exec('BEGIN IMMEDIATE');
      try {
        Date.now = () => row.recorded_at;
        const response = await adminRoute.request(
          row.path,
          {
            method: 'POST',
            body: row.body,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          },
          { DB: binding, ADMIN_TOKEN: token }
        );
        if (!response.ok)
          throw new Error(
            `Local verification replay failed at sequence ${row.seq} (${response.status})`
          );
        record.run(row.seq, row.recorded_at, signature(row));
        target.exec('COMMIT');
        seq = row.seq;
        time = row.recorded_at;
      } catch (error) {
        target.exec('ROLLBACK');
        throw error;
      } finally {
        Date.now = realNow;
      }
    }
    applyReferences(beforeMs);
  };
}
