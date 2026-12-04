import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { adminRoute } from '../workers/api/src/routes/admin';
import { localAttentionBinding } from './local-attention-db';

const allowed = new Set([
  '/events',
  '/sync',
  '/evidence/related',
  '/llm-runs',
  '/digg/verification-results',
  '/mts/verification-results',
]);

function verificationServer(database: DatabaseSync, slot: number, token: string) {
  const binding = localAttentionBinding(database);
  // Only the child verifier has this ephemeral credential. The parent process
  // saves accepted source/draft operations for replay through the real admin API.
  return createServer(async (incoming, out) => {
    const path = incoming.url?.replace(/^\/admin/, '') ?? '';
    if (
      incoming.method !== 'POST' ||
      incoming.headers.authorization !== `Bearer ${token}` ||
      !allowed.has(path)
    ) {
      out.writeHead(403).end();
      return;
    }
    try {
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) {
        length += chunk.length;
        if (length > 8 * 1024 * 1024) throw new Error('Local body too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString();
      database.exec('BEGIN IMMEDIATE');
      const response = await adminRoute.request(
        path,
        {
          method: 'POST',
          body,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        },
        { DB: binding, ADMIN_TOKEN: token }
      );
      if (response.ok && (path === '/events' || path === '/sync')) {
        const digest = createHash('sha256').update(path).update(body).digest('hex');
        database
          .prepare(
            'INSERT OR IGNORE INTO local_attention_outbox(slot,path,body,digest) VALUES(?,?,?,?)'
          )
          .run(slot, path, body, digest);
      }
      if (response.ok) {
        if (path === '/events' || path === '/sync' || path.endsWith('/verification-results')) {
          database
            .prepare(
              'INSERT INTO local_attention_journal(slot,path,body,recorded_at) VALUES(?,?,?,?)'
            )
            .run(slot, path, body, Date.now());
        }
        database.exec('COMMIT');
      } else database.exec('ROLLBACK');
      out
        .writeHead(response.status, { 'Content-Type': 'application/json' })
        .end(await response.text());
    } catch {
      if (database.isTransaction) database.exec('ROLLBACK');
      out.writeHead(500).end('{"error":"local_verification_delivery_failed"}');
    }
  });
}

function verificationOptions() {
  const { values } = parseArgs({
    options: {
      database: { type: 'string' },
      python: { type: 'string' },
      slot: { type: 'string' },
      'local-ai-url': { type: 'string' },
      model: { type: 'string' },
      provider: { type: 'string' },
      'source-id': { type: 'string' },
    },
  });
  if (
    !values.database ||
    !values.python ||
    !values.slot ||
    !values['local-ai-url'] ||
    !values.model
  )
    throw new Error('Supply database, python, slot, local-ai-url and model');
  const ai = new URL(values['local-ai-url']);
  if (ai.hostname !== '127.0.0.1' || ai.protocol !== 'http:' || ai.username || ai.password)
    throw new Error('A local inference server is required');
  const slot = Number(values.slot);
  if (!Number.isSafeInteger(slot) || slot % 1800 !== 0)
    throw new Error('Expected a UTC half-hour slot');
  return { values, ai, slot };
}

async function main() {
  const { values, ai, slot } = verificationOptions();
  const database = new DatabaseSync(values.database);
  database.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=30000;
    CREATE TABLE IF NOT EXISTS local_attention_journal(seq INTEGER PRIMARY KEY,slot INTEGER NOT NULL,path TEXT NOT NULL,body TEXT NOT NULL,recorded_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS local_attention_outbox(seq INTEGER PRIMARY KEY,slot INTEGER NOT NULL,path TEXT NOT NULL,body TEXT NOT NULL,digest TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS local_attention_verifications(slot INTEGER NOT NULL,provider TEXT NOT NULL,source_id TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(slot,provider,source_id));`);
  if (!database.prepare('SELECT 1 FROM local_attention_slots WHERE slot=?').get(slot))
    throw new Error('This local slot has not been ingested');
  const token = randomBytes(32).toString('hex');
  const server = verificationServer(database, slot, token);
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No loopback listener');
    if (Boolean(values.provider) !== Boolean(values['source-id']))
      throw new Error('A targeted trial needs provider and source-id');
    let found = false;
    for (const provider of ['digg', 'mts']) {
      if (values.provider && values.provider !== provider) continue;
      const rows = database
        .prepare(`SELECT r.source_id,r.request FROM local_attention_requests r
        LEFT JOIN local_attention_verifications v USING(slot,provider,source_id)
        WHERE r.slot=? AND r.provider=? AND (? IS NULL OR r.source_id=?) AND (v.source_id IS NULL OR json_extract(v.result,'$.status')='failed') ORDER BY r.rowid`)
        .all(slot, provider, values['source-id'] ?? null, values['source-id'] ?? null);
      if (!rows.length) continue;
      found = true;
      const child = spawn(values.python, ['-m', 'high_signal_ingest.attention_local_verify'], {
        env: {
          PATH: process.env.PATH,
          PYTHONPATH: resolve('python/ingest/src'),
          PYTHONNOUSERSITE: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          API_BASE: `http://127.0.0.1:${address.port}`,
          ADMIN_TOKEN: token,
          AI_BASE_URL: ai.href,
          AI_API_KEY: 'local',
          AI_MODEL: values.model,
          AI_PROJECT_ID: 'high-signal',
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      let output = '';
      child.stdout.on('data', (data) => {
        output += data;
      });
      child.stdin.end(
        JSON.stringify({ provider, requests: rows.map((row) => JSON.parse(String(row.request))) })
      );
      const code = await new Promise<number | null>((done, reject) => {
        child.once('error', reject);
        child.once('exit', done);
      });
      if (code !== 0) throw new Error(`Local ${provider} verifier failed`);
      const results = JSON.parse(output) as Array<{ shortId: string; status: string }>;
      const expected = new Set(rows.map((row) => row.source_id));
      if (results.length !== rows.length || results.some((r) => !expected.delete(r.shortId)))
        throw new Error('Incomplete verifier results');
      const insert = database.prepare(
        "INSERT INTO local_attention_verifications VALUES(?,?,?,?) ON CONFLICT(slot,provider,source_id) DO UPDATE SET result=excluded.result WHERE json_extract(local_attention_verifications.result,'$.status')='failed'"
      );
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const result of results)
          insert.run(slot, provider, result.shortId, JSON.stringify(result));
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
    if (values.provider && !found) throw new Error('Target was absent or already verified');
  } finally {
    server.close();
    database.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
