import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, createSqliteD1, type TestD1 } from '../../test/sqlite-d1';
import {
  restorePollObservations,
  persistPollHistory,
  type Poll,
  type Observation,
} from '../lib/digg-poll-history';
import { diggAdminRoute } from '../routes/admin-digg';

const raw = { title: 'Résumé', score: 4 };
const pack = (clusters: unknown[]) => ({
  format: 'high-signal-digg-gzip-v1',
  base64: gzipSync(JSON.stringify({ clusters })).toString('base64'),
});
const poll: Poll = {
  feedKind: 'ranked',
  feedUrl: 'https://digg.com/ai-clusters-ranked.json',
  generatedAt: 100,
  retrievedAt: 300,
  rawPayloadHash: 'canonical-python-hash',
  rawPayload: pack([raw]),
};
const observation: Observation = {
  id: 'row',
  short_id: 'abc',
  position: 2,
  position_delta: 5,
  peak_position: 1,
  distinct_account_count: 2,
  attention_metrics: '{"n":3}',
  raw_payload_hash: 'raw-abc',
  raw_payload: JSON.stringify(raw),
};

describe('Digg poll history', () => {
  let db: TestD1;
  beforeEach(() => {
    db = createSqliteD1();
    applyMigrations(db);
  });
  afterEach(() => db.close());
  async function insertNormalizedCluster() {
    await db.binding
      .prepare(`INSERT INTO digg_clusters
      (short_id,source_id,canonical_digg_url,title,first_seen_at,retrieved_at,raw_payload_hash,raw_payload)
      VALUES('abc','abc','https://digg.com/ai/abc','Example',100,300,'raw-abc','{}')`)
      .run();
  }
  async function receipt() {
    const rawPayload = await db.binding
      .prepare('SELECT raw_payload FROM digg_feed_snapshots ORDER BY rowid LIMIT 1')
      .first<string>('raw_payload');
    return { ...poll, rawPayload: JSON.parse(rawPayload!) };
  }
  it('retains the first derived rank when a request retries and writes uncovered records individually', async () => {
    const first = [observation, { ...observation, id: 'missing', raw_payload: '{"missing":true}' }];
    expect(await persistPollHistory(db.binding, poll, first)).toHaveLength(1);
    // Simulate an interrupted request: its fallback batch was never submitted.
    const replay = await persistPollHistory(db.binding, poll, first);
    expect(replay).toHaveLength(1);
    await insertNormalizedCluster();
    await db.binding.batch(replay);
    expect(await db.binding.prepare('SELECT id FROM digg_cluster_snapshots').first('id')).toBe(
      'missing'
    );
    const saved = await receipt();
    expect(await restorePollObservations(saved)).toEqual([
      { ...observation, feed_kind: 'ranked', generated_at: 100, retrieved_at: 300 },
    ]);
    const retry = { ...observation, position_delta: -1 };
    expect(await persistPollHistory(db.binding, poll, [retry])).toHaveLength(0);
    expect(
      await persistPollHistory(
        db.binding,
        { ...poll, rawPayloadHash: 'another', rawPayload: pack([raw, { new: true }]) },
        [retry, { ...observation, id: 'new', raw_payload: '{"new":true}' }]
      )
    ).toHaveLength(1);
    expect(await restorePollObservations(await receipt())).toEqual(
      await restorePollObservations(saved)
    );
    await expect(
      restorePollObservations({
        ...saved,
        rawPayload: { ...saved.rawPayload, base64: pack([{ changed: true }]).base64 },
      })
    ).rejects.toThrow();
  });
  it.each([null, undefined, [], 'not an envelope'].map((value) => ({ value })))(
    'keeps individual observations for a malformed feed wrapper %j',
    async ({ value }) => {
      const rawPayload = value as unknown as Poll['rawPayload'];
      const fallback = await persistPollHistory(db.binding, { ...poll, rawPayload }, [observation]);
      expect(fallback).toHaveLength(1);
      await insertNormalizedCluster();
      await db.binding.batch(fallback);
      expect(
        await db.binding
          .prepare('SELECT raw_payload FROM digg_cluster_snapshots')
          .first('raw_payload')
      ).toBe(observation.raw_payload);
    }
  );
  it.each([
    {
      format: 'high-signal-digg-gzip-v1',
      base64: 'broken',
      cluster_history_v1: { rows_gzip: 'fake' },
    },
    { format: 'uncompressed', cluster_history_v1: { rows_gzip: 'fake' } },
    pack([{ score: 4, title: 'Résumé' }]),
    pack([{ large: 'x'.repeat(1_050_000) }]),
  ])('falls back when exact bytes cannot be recovered', async (rawPayload) => {
    expect(
      await persistPollHistory(db.binding, { ...poll, rawPayload }, [observation])
    ).toHaveLength(1);
    expect(await restorePollObservations(await receipt())).toEqual([]);
  });
  it('preserves the ordinary route, current cluster, freshness and logical count with both storage forms', async () => {
    const time = new Date(300_000).toISOString();
    const cluster = (shortId: string, rawPayload: Record<string, unknown>) => ({
      shortId,
      sourceId: shortId,
      canonicalDiggUrl: 'https://digg.com/ai/' + shortId,
      title: 'A title',
      firstSeenAt: time,
      retrievedAt: time,
      position: 40,
      rawPayloadHash: shortId,
      rawPayload,
    });
    const feed = {
      ...poll,
      generatedAt: new Date(100_000).toISOString(),
      retrievedAt: time,
      clusters: [cluster('abc', raw), cluster('def', { different: true })],
    };
    const post = () =>
      diggAdminRoute.request(
        '/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feeds: [feed] }),
        },
        { DB: db.binding }
      );
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ snapshots: 2 });
    expect(await db.binding.prepare('SELECT count(*) AS n FROM digg_clusters').first('n')).toBe(2);
    expect(
      await db.binding
        .prepare('SELECT last_retrieved_at FROM digg_feed_state')
        .first('last_retrieved_at')
    ).toBe(300);
    expect(
      await db.binding.prepare('SELECT short_id FROM digg_cluster_snapshots').first('short_id')
    ).toBe('def');
    expect(await restorePollObservations(await receipt())).toMatchObject([
      { short_id: 'abc', raw_payload: JSON.stringify(raw) },
    ]);
    expect(await (await post()).json()).toMatchObject({ skipped: true });
  });
});
