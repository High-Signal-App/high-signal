import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { captureBrief } from '../../apps/reader/scripts/capture-brief';
import type { ReaderBriefInput } from '../../apps/reader/src/input';
import { buildReaderEdition } from '../../packages/shared/src/index';
import { db } from '../../workers/api/src/db';
import { buildDiggAttention } from '../../workers/api/src/routes/brief/query';
import { localAttentionBinding } from '../local-attention-db';

type AsOfProjection = { database: string; generatedAt: string };

async function compose({ database, generatedAt }: AsOfProjection) {
  const pinned = Date.parse(generatedAt);
  if (!Number.isFinite(pinned)) throw new Error('Invalid frozen timestamp');
  const sqlite = new DatabaseSync(database, { readOnly: true });
  try {
    // A migrating API can serve an empty section for an absent table. A
    // comparison must distinguish migration errors from genuine empty coverage.
    const exists = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'");
    for (const table of [
      'signals',
      'entities',
      'digg_clusters',
      'digg_signal_links',
      'mts_situations',
      'mts_signal_links',
    ]) {
      if (!exists.get(table)) throw new Error(`Missing reference table ${table}`);
    }
    const last = sqlite.prepare('SELECT MAX(slot) slot FROM local_attention_slots').get();
    if (!last?.slot || Number(last.slot) * 1000 > pinned) {
      throw new Error('Missing local replay or future observations in as-of copy');
    }
    return await buildDiggAttention(db(localAttentionBinding(sqlite)), new Date(pinned));
  } finally {
    sqlite.close();
  }
}

async function main() {
  const [command, filename, mapPath, output] = process.argv.slice(2);
  if (command === 'capture' && filename) {
    const input = await captureBrief('https://api.highsignal.app', new Date(), 'daily-static');
    writeFileSync(filename, JSON.stringify(input), { mode: 0o600 });
    return;
  }
  if (command !== 'candidate' || !filename || !mapPath || !output) {
    throw new Error('Expected capture FILE or candidate INPUT PROJECTION_MAP OUTPUT');
  }
  const input: ReaderBriefInput = JSON.parse(readFileSync(filename, 'utf8'));
  const projections: Record<string, AsOfProjection> = JSON.parse(readFileSync(mapPath, 'utf8'));
  const cache = new Map<string, Awaited<ReturnType<typeof compose>>>();
  for (const { day, brief } of input.entries) {
    if (brief.publishStatus !== 'published') continue;
    const key = `${day}/${brief.region}`;
    const projection = projections[key];
    if (!projection) throw new Error(`Missing as-of database for ${key}`);
    const slot = JSON.stringify(projection);
    const attention = cache.get(slot) ?? (await compose(projection));
    cache.set(slot, attention);
    Object.assign(brief, attention);
    brief.generatedAt = projection.generatedAt;
    brief.readerEdition = buildReaderEdition(brief);
  }
  writeFileSync(output, JSON.stringify(input), { mode: 0o600 });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
