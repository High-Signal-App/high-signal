import { describe, expect, it } from 'vitest';
import {
  canonicalAttentionUrl,
  diggAdminRoute,
  evidenceSearchTokens,
  positionUpdate,
  median,
  selectVerificationQueue,
  verificationReasons,
  type VerificationQueueRow,
} from '../routes/admin-digg';
import { applyMigrations, createSqliteD1 } from '../../test/sqlite-d1';

function queueRow(
  shortId: string,
  overrides: Partial<VerificationQueueRow> = {}
): VerificationQueueRow {
  return {
    short_id: shortId,
    verification_status: 'requested',
    verification_attempts: 0,
    verification_requested_at: 1_000,
    verification_started_at: null,
    retrieved_at: 2_000,
    latest_retrieved_at: 2_000,
    position: 10,
    position_delta: 0,
    distinct_account_count: 2,
    ...overrides,
  };
}

describe('Digg attention normalization', () => {
  it('preserves live cluster engagement and a full feed capture with no duplicate cluster history', async () => {
    const database = createSqliteD1();
    try {
      applyMigrations(database);
      const retrievedAt = new Date().toISOString();
      const rawCluster = { short_id: 'cluster', engagement_sources: { canonical_source_count: 4 } };
      const feed = { clusters: [rawCluster] };
      const response = await diggAdminRoute.request(
        '/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            feeds: [
              {
                feedKind: 'ranked',
                feedUrl: 'https://digg.com/ai-clusters-ranked.json',
                retrievedAt,
                rawPayload: feed,
                rawPayloadHash: 'feed-hash',
                clusters: [
                  {
                    sourceId: 'cluster-source',
                    shortId: 'cluster',
                    canonicalDiggUrl: 'https://digg.com/tech/cluster',
                    title: 'Attention fixture',
                    firstSeenAt: retrievedAt,
                    retrievedAt,
                    rawPayload: rawCluster,
                    rawPayloadHash: 'cluster-hash',
                  },
                ],
              },
            ],
          }),
        },
        { DB: database.binding }
      );
      expect(await response.json()).toMatchObject({ feeds: 1, clusters: 1, snapshots: 0 });
      const rows = await database.binding
        .prepare(
          `SELECT
          (SELECT COUNT(*) FROM digg_cluster_snapshots) AS snapshots,
          (SELECT raw_payload FROM digg_feed_snapshots) AS feed,
          (SELECT json_extract(raw_payload, '$.engagement_sources.canonical_source_count')
           FROM digg_clusters WHERE short_id = 'cluster') AS sources`
        )
        .first();
      expect(rows).toEqual({ snapshots: 0, feed: JSON.stringify(feed), sources: 4 });
    } finally {
      database.close();
    }
  });

  it('writes full feed history only when the capture changes and still advances poll time', async () => {
    const database = createSqliteD1();
    try {
      applyMigrations(database);
      const start = Date.now() - 86_400_000;
      const feedUrl = 'https://digg.com/ai-clusters-ranked.json';
      const push = async (poll: number, hash: string, revision: number, compressed = false) => {
        const retrievedAt = new Date(start + poll * 900_000).toISOString();
        const payload = { revision, clusters: [] };
        let rawPayload: unknown = payload;
        if (compressed) {
          const gzip = new Blob([JSON.stringify(payload)])
            .stream()
            .pipeThrough(new CompressionStream('gzip'));
          const bytes = new Uint8Array(await new Response(gzip).arrayBuffer());
          rawPayload = {
            format: 'high-signal-digg-gzip-v1',
            base64: btoa(String.fromCharCode(...bytes)),
          };
        }
        const response = await diggAdminRoute.request(
          '/',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              feeds: [
                {
                  feedKind: 'ranked',
                  feedUrl,
                  retrievedAt,
                  rawPayloadHash: hash,
                  rawPayload,
                  clusters: [],
                },
              ],
            }),
          },
          { DB: database.binding }
        );
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result).toMatchObject({ feeds: 1 });
        return result;
      };
      await push(0, 'a', 1);
      const firstPoll = Math.floor(start / 1000);
      const queue = database.binding.prepare(`
        INSERT INTO digg_clusters
          (short_id, source_id, canonical_digg_url, title, first_seen_at, retrieved_at, position,
           raw_payload_hash, raw_payload, verification_status, verification_requested_at)
        VALUES (?1, ?1, 'https://digg.com/tech/test', 'Public source candidate', ?2, ?3, ?4,
                'fixture', '{}', 'requested', ?2)
      `);
      await queue.bind('stale-high-rank', firstPoll, firstPoll, 1).run();
      await queue.bind('current-lower-rank', firstPoll, firstPoll + 850, 15).run();
      expect(await push(1, 'a', 1)).toMatchObject({
        verificationRequests: [{ shortId: 'current-lower-rank' }, { shortId: 'stale-high-rank' }],
      });
      expect(
        await database.binding.prepare('SELECT COUNT(*) AS n FROM digg_feed_snapshots').first()
      ).toEqual({ n: 1 });
      expect(
        await database.binding.prepare('SELECT last_retrieved_at FROM digg_feed_state').first()
      ).toEqual({ last_retrieved_at: Math.floor((start + 900_000) / 1000) });
      await push(2, 'a', 2); // Matching hash alone does not prove equality.
      await push(3, 'a', 1, true); // A return to a previous payload is a new change.
      await push(4, 'a', 1, true);
      const history = await database.binding
        .prepare('SELECT raw_payload FROM digg_feed_snapshots ORDER BY retrieved_at')
        .all<{ raw_payload: string }>();
      const persisted = history.results.map((row) => JSON.parse(row.raw_payload));
      expect(persisted).toHaveLength(3);
      expect(persisted.slice(0, 2)).toEqual([
        { revision: 1, clusters: [] },
        { revision: 2, clusters: [] },
      ]);
      expect(persisted[2].format).toBe('high-signal-digg-gzip-v1');
      const bytes = Uint8Array.from(atob(persisted[2].base64), (char) => char.charCodeAt(0));
      const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      expect(await new Response(decoded).json()).toEqual({ revision: 1, clusters: [] });
    } finally {
      database.close();
    }
  });

  it('calculates positive velocity when a cluster rises', () => {
    expect(positionUpdate(9, 4)).toEqual({ position: 4, delta: 5 });
    expect(positionUpdate(4, 9)).toEqual({ position: 9, delta: -5 });
    expect(positionUpdate(4, null)).toEqual({ position: 4, delta: null });
  });

  it('canonicalizes source URLs without tracking parameters', () => {
    expect(
      canonicalAttentionUrl('https://www.example.com/story/?utm_source=digg&ref=home&id=7#top')
    ).toBe('https://example.com/story?id=7');
    expect(canonicalAttentionUrl('javascript:alert(1)')).toBeNull();
  });

  it('requests primary-source verification at rank, velocity, or voice thresholds', () => {
    expect(
      verificationReasons({ position: 18, positionDelta: 1, distinctAccountCount: 1 })
    ).toEqual(['rank<=20']);
    expect(
      verificationReasons({ position: 40, positionDelta: 6, distinctAccountCount: 4 })
    ).toEqual(['velocity>=5', 'contributors>=3']);
    expect(
      verificationReasons({ position: 40, positionDelta: 1, distinctAccountCount: 2 })
    ).toEqual([]);
  });

  it('calculates verification latency median', () => {
    expect(median([30, 90, 45])).toBe(45);
    expect(median([30, 90])).toBe(60);
    expect(median([])).toBeNull();
  });

  it('keeps fresh discoveries ahead of retries while reserving one fairness slot', () => {
    const fresh = Array.from({ length: 6 }, (_, index) =>
      queueRow(`fresh-${index + 1}`, {
        position: index + 1,
        verification_requested_at: 2_000 - index,
      })
    );
    const oldest = queueRow('oldest', {
      position: 50,
      retrieved_at: 500,
      verification_requested_at: 100,
    });
    const retry = queueRow('retry', {
      verification_status: 'insufficient_evidence',
      verification_attempts: 1,
      position: 1,
    });

    expect(selectVerificationQueue([...fresh, oldest, retry]).map((row) => row.short_id)).toEqual([
      'fresh-1',
      'fresh-2',
      'fresh-3',
      'fresh-4',
      'fresh-5',
      'oldest',
    ]);
  });

  it('uses remaining capacity for retries only after untouched discoveries', () => {
    const untouched = queueRow('untouched');
    const retryOnce = queueRow('retry-once', {
      verification_status: 'failed',
      verification_attempts: 1,
    });
    const retryTwice = queueRow('retry-twice', {
      verification_status: 'insufficient_evidence',
      verification_attempts: 2,
    });

    expect(
      selectVerificationQueue([retryTwice, retryOnce, untouched], 3).map((row) => row.short_id)
    ).toEqual(['untouched', 'retry-once', 'retry-twice']);
  });

  it('builds bounded retained-evidence search tokens with company-name variants', () => {
    expect(evidenceSearchTokens('Conviction Backs KeenableAI AI Search Team')).toEqual([
      'conviction',
      'backs',
      'keenable',
      'keenableai',
      'search',
    ]);
  });
});
