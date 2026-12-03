-- Additive until the compatible API reader is deployed and compaction starts.
ALTER TABLE source_documents ADD COLUMN raw_text_event_id TEXT REFERENCES events(id)
  CONSTRAINT source_documents_raw_text_storage_ck CHECK (raw_text_event_id IS NULL OR raw_text IS NULL);

CREATE INDEX source_documents_raw_text_event_idx ON source_documents(raw_text_event_id)
  WHERE raw_text_event_id IS NOT NULL;

-- Preserve the source's original bytes before changing its backing event.
CREATE TRIGGER preserve_source_text_before_event_update
BEFORE UPDATE OF id, content, source_document_id ON events
WHEN NEW.id IS NOT OLD.id OR NEW.content IS NOT OLD.content
  OR NEW.source_document_id IS NOT OLD.source_document_id
BEGIN
  UPDATE source_documents SET raw_text = OLD.content, raw_text_event_id = NULL
  WHERE raw_text_event_id = OLD.id;
END;

CREATE TRIGGER preserve_source_text_before_event_delete
BEFORE DELETE ON events
BEGIN
  UPDATE source_documents SET raw_text = OLD.content, raw_text_event_id = NULL
  WHERE raw_text_event_id = OLD.id;
END;
