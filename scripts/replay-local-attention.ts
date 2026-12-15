import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { diggAdminRoute } from '../workers/api/src/routes/admin-digg';
import { mtsAdminRoute } from '../workers/api/src/routes/admin-mts';
import { dueFeed } from './attention-edition/due-feed';
import { replayVerifications } from './attention-edition/replay-verifications';
import { localAttentionBinding } from './local-attention-db';

type Observation = {
  provider: 'digg' | 'mts';
  slot: number;
  retrievedAt: string;
  feed: {
    retrievedAt: string;
    feedUrl: string;
    feedKind?: string;
    feedKey?: string;
    rawPayloadHash?: string;
    payloadHash?: string;
  };
};

const ORDER = ['ranked', 'rolling', 'today', 'rising', 'rising_today', 'situations'];

async function applySlot(database: DatabaseSync, observations: Observation[], comparison: boolean) {
  const slot = observations[0].slot;
  const gap = database.prepare('SELECT feeds FROM local_attention_gaps WHERE slot=?').get(slot);
  const partial = comparison || (gap && Number(gap.feeds) === observations.length);
  if (
    (!partial && observations.length !== ORDER.length) ||
    new Set(observations.map((row) => row.feed.feedKind ?? row.feed.feedKey)).size !==
      observations.length ||
    observations.some((row, i) => {
      const feed = row.feed.feedKind ?? row.feed.feedKey;
      const timestamp = Date.parse(row.retrievedAt);
      return (
        row.slot !== slot ||
        !feed ||
        !ORDER.includes(feed) ||
        row.provider !== (feed === 'situations' ? 'mts' : 'digg') ||
        row.feed.retrievedAt !== row.retrievedAt ||
        !Number.isFinite(timestamp) ||
        Math.floor(timestamp / 1800000) * 1800 !== slot ||
        (!partial && feed !== ORDER[i])
      );
    })
  )
    throw new Error(`Incomplete or invalid input slot ${slot}`);

  const digest = createHash('sha256').update(JSON.stringify(observations)).digest('hex');
  const prior = database.prepare('SELECT digest FROM local_attention_slots WHERE slot=?').get(slot);
  if (prior && prior.digest !== digest) throw new Error(`Input changed for slot ${slot}`);
  if (prior) return;
  const latest = database.prepare('SELECT MAX(slot) AS slot FROM local_attention_slots').get();
  if (!comparison && latest?.slot != null && Number(latest.slot) + 1800 !== slot) {
    const missing = (slot - Number(latest.slot)) / 1800 - 1;
    const recorded = database
      .prepare('SELECT count(*) AS count FROM local_attention_gaps WHERE slot>? AND slot<?')
      .get(latest.slot, slot);
    if (missing < 0 || Number(recorded?.count) !== missing)
      throw new Error(`Unrecorded gap before ${slot}`);
  }

  const db = localAttentionBinding(database);
  const realNow = Date.now;
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const provider of ['digg', 'mts'] as const) {
      const captured = observations.filter((row) => row.provider === provider);
      if (!captured.length) continue;
      const route = provider === 'digg' ? diggAdminRoute : mtsAdminRoute;
      const received = Math.max(...captured.map((row) => Date.parse(row.retrievedAt)));
      Date.now = () => received;
      const status = await route.request('/status', {}, { DB: db });
      if (!status.ok) throw new Error(`Local ${provider} status failed (${status.status})`);
      const state = await status.json();
      const feeds = provider === 'digg' ? state.feeds : [state];
      const rows = captured.filter((row) => dueFeed(row.feed, row.retrievedAt, feeds));
      if (!rows.length) continue;
      const body =
        provider === 'digg' ? { feeds: rows.map((row) => row.feed) } : { feed: rows[0].feed };
      const response = await route.request(
        '/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { DB: db }
      );
      if (!response.ok) throw new Error(`Local ${provider} handler failed (${response.status})`);
      const result = await response.json();
      if (result.feeds !== rows.length || !Array.isArray(result.verificationRequests))
        throw new Error(`Local ${provider} handler did not acknowledge every source feed`);
      for (const request of result.verificationRequests) {
        database
          .prepare(
            'INSERT INTO local_attention_requests(slot,provider,source_id,request) VALUES(?,?,?,?)'
          )
          .run(slot, provider, request.shortId, JSON.stringify(request));
      }
    }
    database.prepare('INSERT INTO local_attention_slots VALUES(?,?)').run(slot, digest);
    database.exec('COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  } finally {
    Date.now = realNow;
  }
}

function replayOptions() {
  const { values } = parseArgs({
    options: {
      database: { type: 'string' },
      input: { type: 'string' },
      until: { type: 'string' },
      'verification-db': { type: 'string' },
      comparison: { type: 'boolean', default: false },
    },
  });
  if (!values.database || !existsSync(values.database) || !values.input || !values.until)
    throw new Error(
      'Supply --database (existing seeded SQLite), --input (export JSONL), and --until (UTC cutoff)'
    );
  const cutoff = Date.parse(values.until);
  if (!Number.isFinite(cutoff)) throw new Error('Invalid cutoff');
  const verificationPath = values['verification-db'];
  if (verificationPath && !values.comparison)
    throw new Error('Verification replay requires a comparison-only database');
  if (verificationPath) {
    const source = statSync(verificationPath);
    const target = statSync(values.database);
    if (source.dev === target.dev && source.ino === target.ino)
      throw new Error('Source journal and comparison database must be distinct');
  }
  return { values, cutoff, verificationPath };
}

async function main() {
  const { values, cutoff, verificationPath } = replayOptions();
  const database = new DatabaseSync(values.database);
  let verification: DatabaseSync | undefined;
  try {
    database.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=30000');
    database.function('unixepoch', () => Math.floor(Date.now() / 1000));
    database.exec(`CREATE TABLE IF NOT EXISTS local_attention_slots(slot INTEGER PRIMARY KEY,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_attention_gaps(slot INTEGER PRIMARY KEY,feeds INTEGER NOT NULL,recorded_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS local_attention_requests(slot INTEGER NOT NULL, provider TEXT NOT NULL,
        source_id TEXT NOT NULL, request TEXT NOT NULL, PRIMARY KEY(slot,provider,source_id));`);
    if (values.comparison)
      database.exec('CREATE TABLE IF NOT EXISTS local_attention_comparison_only (unused INTEGER)');
    if (
      !values.comparison &&
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE name='local_attention_comparison_only'")
        .get()
    ) {
      throw new Error('A comparison database cannot be used for production replay');
    }
    const ahead = database.prepare('SELECT MAX(slot) AS slot FROM local_attention_slots').get();
    if (ahead?.slot != null && Number(ahead.slot) * 1000 >= cutoff)
      throw new Error('Projection extends past edition cutoff');
    verification = verificationPath
      ? new DatabaseSync(verificationPath, { readOnly: true })
      : undefined;
    const applyVerifications = verification
      ? replayVerifications(verification, database)
      : undefined;
    const compareSlot = async (rows: Observation[]) => {
      if (applyVerifications)
        await applyVerifications(Math.min(...rows.map((row) => Date.parse(row.retrievedAt))));
      await applySlot(database, rows, values.comparison ?? false);
    };
    let group: Observation[] = [];
    for await (const line of createInterface({
      input: createReadStream(values.input),
      crlfDelay: Infinity,
    })) {
      const item: Observation = JSON.parse(line);
      if (Date.parse(item.retrievedAt) >= cutoff)
        throw new Error('Export contains a later observation than the edition cutoff');
      if (group.length && group[0].slot !== item.slot) {
        await compareSlot(group);
        group = [];
      }
      group.push(item);
    }
    if (group.length) await compareSlot(group);
    if (applyVerifications) await applyVerifications(cutoff);
    console.log(
      JSON.stringify(
        database
          .prepare('SELECT COUNT(*) AS slots,MAX(slot) AS latest FROM local_attention_slots')
          .get()
      )
    );
  } finally {
    verification?.close();
    database.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
