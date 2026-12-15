import { describe, expect, it, vi } from 'vitest';
import { applyMigrations, createSqliteD1 } from '../../test/sqlite-d1';
import { createHistoryGrant } from '../lib/history-access';
import { db } from '../db';
import { resolveBriefJson } from '../lib/brief-history-archive';
import { briefRoute } from '../routes/brief';
import { dataRoute } from '../routes/data';

const date = '2026-04-01';
const json =
  '{"date":"2026-04-01", "stocks":[],"ideas":[],"trends":[],"news":[],"attentionLeaders":[],"fixture":"Crème 🌷 https://example.org/a?x=1","recordId":"a123456789abcdef"}';
const rows = ['global', 'europe'].map((region) => ({
  region,
  computed_at: date,
  brief_json: json,
}));
const secret = 'local-brief-history-fixture-key';

async function sha(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function gzipFixture(text: string) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const encoded = await new Response(stream).arrayBuffer();
  return {
    hash: await sha(encoded),
    base64: btoa(String.fromCharCode(...new Uint8Array(encoded))),
  };
}

async function dayFixture() {
  const compressed = await gzipFixture(
    JSON.stringify([1, date, [json], { global: [0], europe: [0] }])
  );
  const bytes = new TextEncoder().encode(json);
  const rowHash = await sha(bytes.buffer);
  const pointers = rows.map(({ region }) => ({
    region,
    pointer: JSON.stringify({
      hsBriefArchiveV1: [compressed.hash, date, region, rowHash, bytes.byteLength, 0, 0],
      references: ['Crème 🌷 https://example.org/a?x=1', 'a123456789abcdef'],
    }),
  }));
  return { ...compressed, pointers };
}

describe('immutable Brief day archives', () => {
  it('preserves exact regional JSON, historical access and date discovery with mixed storage', async () => {
    const test = createSqliteD1();
    try {
      applyMigrations(test);
      const { binding } = test;
      const env = { DB: binding, TURNSTILE_SECRET: secret };
      const { grant } = await createHistoryGrant(secret);
      const headers = { Authorization: 'Bearer ' + grant };
      const daily = () => briefRoute.request('http://test/daily?date=' + date, { headers }, env);
      const dates = () => briefRoute.request('http://test/dates', { headers }, env);
      for (const row of rows)
        await binding
          .prepare('INSERT INTO daily_brief_snapshots VALUES(?,?,?,?)')
          .bind(date, row.region, row.brief_json, row.computed_at)
          .run();
      const original = await daily(),
        listing = await dates();
      expect(original.status).toBe(200);
      expect(listing.status).toBe(200);
      const archived = await dayFixture();
      await binding
        .prepare('INSERT INTO brief_history_days VALUES(?,?)')
        .bind(archived.hash, archived.base64)
        .run();
      for (const r of archived.pointers) {
        expect(await resolveBriefJson(db(binding), r.pointer, date, r.region)).toBe(json);
        const record = JSON.parse(r.pointer);
        const reserialized = JSON.stringify(
          { references: record.references, hsBriefArchiveV1: record.hsBriefArchiveV1 },
          null,
          2
        );
        expect(await resolveBriefJson(db(binding), reserialized, date, r.region)).toBe(json);
        expect(JSON.parse(r.pointer).references).toEqual(
          expect.arrayContaining(['a123456789abcdef', 'Crème 🌷 https://example.org/a?x=1'])
        );
      }
      await binding
        .prepare('UPDATE daily_brief_snapshots SET brief_json=? WHERE date=? AND region=?')
        .bind(archived.pointers[0].pointer, date, 'global')
        .run();
      const probe = vi.spyOn(binding, 'prepare');
      const publicAttempt = await briefRoute.request('http://test/daily?date=' + date, {}, env);
      expect(publicAttempt.status).toBe(403);
      expect(probe.mock.calls.flat().join(' ')).not.toContain('brief_history_days');
      const restored = await daily();
      expect(restored.status).toBe(200);
      expect(restored.headers.get('cache-control')).toBe('private, no-store');
      expect(await restored.text()).toBe(await original.text());
      probe.mockClear();
      expect(await (await dates()).text()).toBe(await listing.text());
      expect(probe.mock.calls.flat().join(' ')).not.toContain('brief_history_days');
      await binding
        .prepare('DELETE FROM brief_history_days WHERE digest=?')
        .bind(archived.hash)
        .run();
      const missing = await daily();
      expect(missing.status).toBe(503);
      expect(missing.headers.get('cache-control')).toBe('private, no-store');
      const exportDay = await dataRoute.request('http://test/daily?date=' + date, {}, env);
      expect(exportDay.status).toBe(200);
      expect(await exportDay.json()).toMatchObject({ attentionAvailable: false });
      // A corrupt summary masks only that edition's discovery counts.
      await binding
        .prepare('UPDATE daily_brief_snapshots SET brief_json=? WHERE date=? AND region=?')
        .bind('{"hsBriefArchiveV1":[],"references":[]}', date, 'global')
        .run();
      const partial = await dates();
      expect(partial.status).toBe(200);
      expect(await partial.json()).toMatchObject({
        dates: [{ date, regionCount: 2, publicItemCount: 0 }],
      });
    } finally {
      test.close();
    }
  });

  it('rejects crossed regions, corrupted payloads and oversized decompressed days', async () => {
    const test = createSqliteD1();
    try {
      applyMigrations(test);
      const source = db(test.binding),
        day = await dayFixture();
      const pointer = day.pointers[0].pointer;
      await expect(resolveBriefJson(source, pointer, date, 'europe')).rejects.toThrow();
      await test.binding
        .prepare('INSERT INTO brief_history_days VALUES(?,?)')
        .bind(day.hash, 'Y29ycnVwdA==')
        .run();
      await expect(resolveBriefJson(source, pointer, date, 'global')).rejects.toThrow();
      const { hash, base64 } = await gzipFixture('x'.repeat(2_000_001));
      await test.binding
        .prepare('INSERT INTO brief_history_days VALUES(?,?)')
        .bind(hash, base64)
        .run();
      const changed = JSON.parse(pointer);
      changed.hsBriefArchiveV1[0] = hash;
      await expect(
        resolveBriefJson(source, JSON.stringify(changed), date, 'global')
      ).rejects.toThrow();
    } finally {
      test.close();
    }
  });
});
