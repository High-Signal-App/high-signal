import { describe, expect, it } from 'vitest';
import { applyMigration, applyMigrations, createSqliteD1 } from '../../test/sqlite-d1';
import { sourceDocumentTextSql } from '../lib/source-document-text';
import { adminRoute } from '../routes/admin';

const original = 'Exact article evidence with punctuation — and Japanese 日本語. '.repeat(6);
const correction = 'An independently corrected body. '.repeat(5);
const token = 'test-only-token';
const migration = '0034_share_duplicate_source_text.sql';

describe('source text storage', () => {
  it('deduplicates only exact text, preserves the body on replay, and restores it on rollback', async () => {
    const local = createSqliteD1();
    try {
      applyMigrations(local, migration);
      const post = async (url: string, body: unknown, authorized = true) =>
        adminRoute.request(
          url,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(authorized ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
          },
          { DB: local.binding, ADMIN_TOKEN: token }
        );
      const read = () =>
        local.binding
          .prepare(`SELECT raw_text, raw_text_event_id,
        ${sourceDocumentTextSql('source_documents')} AS logical_text
        FROM source_documents WHERE document_key='fixture'`)
          .first();
      const publishedAt = '2026-10-02T00:00:00Z';
      const fixture = {
        rawHash: 'hash-fixture',
        source: 'news:fixture',
        sourceUrl: 'https://example.org/fixture',
        publishedAt,
        title: 'Strictly retained evidence',
        content: original,
        sourceDocument: { documentKey: 'fixture', rawText: original, fetchedAt: publishedAt },
      };
      const ingest = async (event = fixture) => {
        expect(await (await post('/events', { events: [event] })).json()).toMatchObject({
          inserted: 1,
        });
      };
      await local.binding
        .prepare(`INSERT INTO source_documents
        (id,source,canonical_url,document_key,fetched_at,raw_hash,raw_text,created_at)
        VALUES ('fixture-document','news:fixture','https://example.org/fixture','fixture',?, 'hash-fixture',?,?)`)
        .bind(Date.parse(publishedAt) / 1000, original, Date.parse(publishedAt) / 1000)
        .run();
      await local.binding
        .prepare(`INSERT INTO events
        (id,source,source_url,published_at,content,raw_hash,source_document_id,ingested_at)
        VALUES ('legacy-event','news:fixture','https://example.org/fixture',?,?,'hash-fixture','fixture-document',?)`)
        .bind(Date.parse(publishedAt) / 1000, original, Date.parse(publishedAt) / 1000)
        .run();
      const columnsAndBody = (relation: 'source_documents' | 'source_documents_export') =>
        local.binding.prepare(`SELECT * FROM ${relation} WHERE document_key='fixture'`).first();
      const beforeMigration = await columnsAndBody('source_documents');
      applyMigration(local, migration);
      expect(await columnsAndBody('source_documents_export')).toEqual(beforeMigration);
      await ingest({ ...fixture, rawHash: 'another-event-hash', content: correction });
      const batch = { action: 'compact', after: 0, through: 10 };
      expect((await post('/source-text-storage', batch, false)).status).toBe(401);
      expect((await post('/source-text-storage', { ...batch, through: 3_000 })).status).toBe(400);
      expect(await (await post('/source-text-storage', batch)).json()).toMatchObject({
        changed: 1,
      });
      expect(await read()).toMatchObject({ raw_text: null, logical_text: original });
      const exported = await columnsAndBody('source_documents_export');
      expect(Object.keys(exported ?? {})).toEqual(Object.keys(beforeMigration ?? {}));
      expect(exported?.['raw_text']).toBe(original);
      expect(await (await post('/source-text-storage', batch)).json()).toMatchObject({
        changed: 0,
      });
      await ingest({
        ...fixture,
        sourceDocument: { ...fixture.sourceDocument, fetchedAt: '2026-10-03T00:00:00Z' },
      });
      expect(await read()).toMatchObject({ raw_text: null, logical_text: original });
      const linked = await read();
      await local.binding
        .prepare('UPDATE events SET content=? WHERE id=?')
        .bind(correction, linked?.['raw_text_event_id'])
        .run();
      expect(await read()).toEqual({
        raw_text: original,
        raw_text_event_id: null,
        logical_text: original,
      });
      await local.binding
        .prepare('UPDATE events SET content=? WHERE id=?')
        .bind(original, linked?.['raw_text_event_id'])
        .run();
      expect(await (await post('/source-text-storage', batch)).json()).toMatchObject({
        changed: 1,
      });
      expect(
        await (await post('/source-text-storage', { ...batch, action: 'rehydrate' })).json()
      ).toMatchObject({ changed: 1 });
      expect(await read()).toEqual({
        raw_text: original,
        raw_text_event_id: null,
        logical_text: original,
      });
      expect(await (await post('/source-text-storage', batch)).json()).toMatchObject({
        changed: 1,
      });
      await local.binding
        .prepare('DELETE FROM events WHERE id=?')
        .bind(linked?.['raw_text_event_id'])
        .run();
      expect(await read()).toEqual({
        raw_text: original,
        raw_text_event_id: null,
        logical_text: original,
      });
      expect(await (await post('/source-text-storage', batch)).json()).toMatchObject({
        changed: 0,
      });
    } finally {
      local.close();
    }
  });
});
