import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';
import { localAttentionBinding } from '../../../../scripts/local-attention-db';
import { attentionHandoffRoute } from '../routes/admin-attention-handoff';

let sqlite;
afterEach(() => sqlite.close());
function fixture(stale = false) {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(
    readFileSync(
      new URL('../../../../packages/db/migrations/0035_attention_handoff.sql', import.meta.url),
      'utf8'
    )
  );
  sqlite.exec(
    "CREATE TABLE digg_clusters(short_id TEXT PRIMARY KEY,title TEXT); CREATE TABLE mts_situations(situation_id TEXT PRIMARY KEY,title TEXT); INSERT INTO mts_situations VALUES ('m','current')"
  );
  const end = Math.floor(Date.now() / 1800000) * 1800;
  const document = JSON.stringify({
    version: 1,
    start: end - 86400,
    end,
    slots: 48,
    unacknowledged_requests: 0,
    changes: [
      {
        table: 'digg_clusters',
        before: null,
        after: { short_id: 'd', title: 'an actual new row' },
      },
      {
        table: 'mts_situations',
        before: { situation_id: 'm', title: stale ? 'stale' : 'current' },
        after: { situation_id: 'm', title: 'updated' },
      },
    ],
    outbox: [{ path: '/events', body: { original: 'corroborated' } }],
  });
  const digest = createHash('sha256').update(document).digest('hex');
  const encoded = gzipSync(document).toString('base64');
  sqlite
    .prepare('INSERT INTO attention_handoff_parts VALUES(?,0,?,?)')
    .run(digest, encoded, end + 86400);
  const visited = [];
  const app = attentionHandoffRoute(async (path) => {
    visited.push(path);
    return new Response('{}');
  });
  const env = { DB: localAttentionBinding(sqlite), LOCAL_ATTENTION_HANDOFF: 'daily' };
  const post = async (action, body, mode = env.LOCAL_ATTENTION_HANDOFF) =>
    app.request(
      '/' + digest + '/' + action,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { ...env, LOCAL_ATTENTION_HANDOFF: mode }
    );
  return { post, visited };
}
it('retains source order, resumes from acknowledged originals, and commits each day once', async () => {
  const { post, visited } = fixture();
  expect((await post('prepare', undefined, '')).status).toBe(409);
  const { messages } = await (await post('prepare')).json();
  expect(
    (await post('original', { ...messages[0], index: 0, body: '{"other":"article"}' })).status
  ).toBe(409);
  expect((await post('commit')).ok).toBe(false);
  expect((await post('original', { ...messages[0], index: 0 })).ok).toBe(true);
  expect((await (await post('prepare')).json()).messages).toEqual([]);
  expect((await (await post('commit')).json()).done).toBe(true);
  expect((await (await post('commit')).json()).done).toBe(true);
  expect(visited).toEqual(['/events']);
  expect(sqlite.prepare('SELECT title FROM mts_situations').get()?.title).toBe('updated');
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM attention_handoff_parts').get()?.n).toBe(0);
});
it('rolls back the entire state checkpoint when any live row has changed', async () => {
  const { post } = fixture(true);
  const { messages } = await (await post('prepare')).json();
  await post('original', { ...messages[0], index: 0 });
  expect((await post('commit')).ok).toBe(false);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM digg_clusters').get()?.n).toBe(0);
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM attention_handoff_applied').get()?.n).toBe(0);
  expect(sqlite.prepare('SELECT title FROM mts_situations').get()?.title).toBe('current');
});
