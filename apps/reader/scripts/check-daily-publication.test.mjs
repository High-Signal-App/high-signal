import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyPublicationStatus } from './check-daily-publication.mjs';

const now = new Date('2026-12-01T19:00:00Z'); // December 2 in India.
const read = (editionDate) => async () => Response.json({ editionDate });

test('publish only if the live edition predates the current IST day', async () => {
  assert.deepEqual(await dailyPublicationStatus(read('2026-12-01'), now), {
    ready: true,
    existing: true,
  });
  assert.deepEqual(await dailyPublicationStatus(read('2026-12-02'), now), {
    ready: false,
    existing: true,
  });
  assert.deepEqual(await dailyPublicationStatus(read('2026-12-03'), now), {
    ready: false,
    existing: true,
  });
});

test('allow the initial deployment, but keep the live edition if verification fails', async () => {
  assert.deepEqual(
    await dailyPublicationStatus(async () => new Response(null, { status: 404 }), now),
    { ready: true, existing: false }
  );
  await assert.rejects(
    dailyPublicationStatus(async () => new Response(null, { status: 503 }), now)
  );
  await assert.rejects(dailyPublicationStatus(read('invalid'), now));
});
