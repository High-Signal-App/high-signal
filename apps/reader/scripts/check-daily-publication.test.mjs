import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDailyPublicationReady } from './check-daily-publication.mjs';

const now = new Date('2026-12-01T19:00:00Z'); // December 2 in India.
const read = (editionDate) => async () => Response.json({ editionDate });

test('publish only if the live edition predates the current IST day', async () => {
  assert.equal(await isDailyPublicationReady(read('2026-12-01'), now), true);
  assert.equal(await isDailyPublicationReady(read('2026-12-02'), now), false);
  assert.equal(await isDailyPublicationReady(read('2026-12-03'), now), false);
});

test('allow the initial deployment, but keep the live edition if verification fails', async () => {
  assert.equal(
    await isDailyPublicationReady(async () => new Response(null, { status: 404 }), now),
    true
  );
  await assert.rejects(
    isDailyPublicationReady(async () => new Response(null, { status: 503 }), now)
  );
  await assert.rejects(isDailyPublicationReady(read('invalid'), now));
});
