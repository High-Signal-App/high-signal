/** SQL for the logical body of a source document, including compacted documents. */
export function sourceDocumentTextSql(table: 's' | 'source_documents'): string {
  return `COALESCE(${table}.raw_text, (
    SELECT stored_event.content FROM events stored_event WHERE stored_event.id = ${table}.raw_text_event_id
  ))`;
}
