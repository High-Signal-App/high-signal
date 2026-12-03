import { sql } from 'drizzle-orm';

/** The logical source text, including documents stored via an exact-match event. */
export function sourceDocumentTextSql(table: 's' | 'source_documents'): string {
  return `COALESCE(${table}.raw_text, (
    SELECT stored_event.content FROM events stored_event WHERE stored_event.id = ${table}.raw_text_event_id
  ))`;
}

export const sourceDocumentText = sql<string | null>`${sql.raw(
  sourceDocumentTextSql('source_documents')
)}`;

export const SOURCE_TEXT_BATCH_SIZE = 2_000;

export async function changeSourceTextStorage(
  db: D1Database,
  action: 'compact' | 'rehydrate',
  after: number,
  through: number
) {
  const statement =
    action === 'compact'
      ? `WITH matches AS MATERIALIZED (
           SELECT s.rowid AS document_rowid, (
             SELECT e.id FROM events e INDEXED BY events_source_document_idx
             WHERE e.source_document_id = s.id AND e.content = s.raw_text
             ORDER BY e.id LIMIT 1
           ) AS event_id FROM source_documents s
           WHERE s.rowid > ? AND s.rowid <= ? AND length(s.raw_text) > 64
         )
         UPDATE source_documents
         SET raw_text_event_id = matches.event_id, raw_text = NULL
         FROM matches WHERE source_documents.rowid = matches.document_rowid
           AND matches.event_id IS NOT NULL`
      : `UPDATE source_documents SET raw_text = ${sourceDocumentTextSql('source_documents')},
           raw_text_event_id = NULL WHERE rowid > ? AND rowid <= ? AND raw_text_event_id IS NOT NULL`;
  const result = await db.prepare(statement).bind(after, through).run();
  return { through, changed: result.meta.changes, size: result.meta.size_after };
}
