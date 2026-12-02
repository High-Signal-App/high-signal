import { describe, expect, it } from 'vitest';
import { mtsAdminRoute, mtsVerificationReasons } from '../routes/admin-mts';
import { applyMigrations, createSqliteD1 } from '../../test/sqlite-d1';

describe('MTS attention thresholds', () => {
  it('keeps the current feed and verification state without writing a duplicate snapshot', async () => {
    const database = createSqliteD1();
    try {
      applyMigrations(database);
      const retrievedAt = new Date().toISOString();
      const response = await mtsAdminRoute.request(
        '/',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            feed: {
              feedKey: 'situations',
              feedUrl: 'https://api.mts.now/situations',
              retrievedAt,
              payloadHash: 'feed-hash',
              situations: [
                {
                  situationId: 'theme',
                  canonicalMtsUrl: 'https://mts.now/situation/theme',
                  title: 'A verified candidate fixture',
                  firstSeenAt: retrievedAt,
                  retrievedAt,
                  position: 10,
                  payloadHash: 'situation-hash',
                },
              ],
            },
          }),
        },
        { DB: database.binding }
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ feeds: 1, situations: 1, snapshots: 0 });
      expect(
        await database.binding
          .prepare(`SELECT
            (SELECT COUNT(*) FROM mts_situation_snapshots) AS snapshots,
            (SELECT COUNT(*) FROM mts_feed_snapshots) AS feed_captures,
            (SELECT position FROM mts_situations WHERE situation_id='theme') AS position,
            (SELECT verification_status FROM mts_situations WHERE situation_id='theme') AS verification`)
          .first()
      ).toEqual({ snapshots: 0, feed_captures: 1, position: 10, verification: 'requested' });
    } finally {
      database.close();
    }
  });

  it('requests verification for material rank, movement, velocity, or breadth', () => {
    expect(mtsVerificationReasons({ position: 10 })).toEqual(['rank<=20']);
    expect(mtsVerificationReasons({ position: 40, positionDelta: 6 })).toEqual([
      'rank_velocity>=5',
    ]);
    expect(mtsVerificationReasons({ position: 40, velocity: 1.5 })).toEqual([
      'narrative_velocity>=1.25',
    ]);
    expect(mtsVerificationReasons({ position: 40, distinctSourceCount: 3 })).toEqual([
      'sources>=3',
    ]);
  });

  it('does not promote an ordinary low-ranked single-source item', () => {
    expect(
      mtsVerificationReasons({
        position: 40,
        positionDelta: 1,
        velocity: 1,
        distinctSourceCount: 1,
      })
    ).toEqual([]);
  });
});
