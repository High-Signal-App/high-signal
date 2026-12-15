import assert from 'node:assert/strict';
import test from 'node:test';
import { verifiedStaticDay } from './record-static-brief-day.mjs';

test('records only the same current IST date for both live public assets', async () => {
  const now = new Date('2026-12-04T18:45:00Z');
  const fetcher =
    (pageDay, markerDay, status = 200) =>
    async (url) =>
      url.includes('published.json')
        ? Response.json({ editionDate: markerDay })
        : new Response(`<html data-edition-date="${pageDay}">`, { status });
  assert.equal(await verifiedStaticDay(fetcher('2026-12-05', '2026-12-05'), now), '2026-12-05');
  await assert.rejects(verifiedStaticDay(fetcher('2026-12-04', '2026-12-05'), now));
  await assert.rejects(verifiedStaticDay(fetcher('2026-12-05', '2026-12-04'), now));
  await assert.rejects(verifiedStaticDay(fetcher('2026-12-05', '2026-12-05', 503), now));
});
