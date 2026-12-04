-- Install only as part of an explicitly verified historical-record cutover.
-- Empty registries authorize no archived record. No automatic migration loads this file.
CREATE TABLE historical_record_blocks (
  id INTEGER PRIMARY KEY,
  generation TEXT NOT NULL,
  block_number INTEGER NOT NULL CHECK (block_number >= 0),
  sha256 TEXT NOT NULL,
  packed_bytes INTEGER NOT NULL CHECK (packed_bytes BETWEEN 1 AND 2097152),
  raw_bytes INTEGER NOT NULL CHECK (raw_bytes BETWEEN 1 AND 10485760),
  UNIQUE(generation, block_number)
);
CREATE TABLE historical_record_grants (
  id TEXT PRIMARY KEY,
  block_id INTEGER NOT NULL REFERENCES historical_record_blocks(id) ON DELETE CASCADE,
  document_id TEXT,
  entity_id TEXT
) WITHOUT ROWID;
CREATE INDEX historical_grants_document ON historical_record_grants(document_id)
  WHERE document_id IS NOT NULL;
CREATE INDEX historical_grants_entity ON historical_record_grants(entity_id)
  WHERE entity_id IS NOT NULL;

-- The archive mover may grant only after deleting a hot row, in the same D1
-- transaction. Grant document_id and entity_id must come from that row.
-- A privacy delete targeting an already cold ID deletes its grant directly.
CREATE TRIGGER historical_event_insert AFTER INSERT ON events BEGIN
  DELETE FROM historical_record_grants WHERE id = NEW.id;
END;
CREATE TRIGGER historical_event_update AFTER UPDATE ON events BEGIN
  DELETE FROM historical_record_grants WHERE id IN (OLD.id,NEW.id);
END;
CREATE TRIGGER historical_event_delete AFTER DELETE ON events BEGIN
  DELETE FROM historical_record_grants WHERE id = OLD.id;
END;
-- A linked proof can change independently of its event. Rebuilding and granting
-- the corrected projection is explicit; stale proof stays unavailable meanwhile.
CREATE TRIGGER historical_document_insert AFTER INSERT ON source_documents BEGIN
  DELETE FROM historical_record_grants WHERE document_id = NEW.id;
END;
CREATE TRIGGER historical_document_update AFTER UPDATE ON source_documents BEGIN
  DELETE FROM historical_record_grants WHERE document_id IN (OLD.id,NEW.id);
END;
CREATE TRIGGER historical_document_delete AFTER DELETE ON source_documents BEGIN
  DELETE FROM historical_record_grants WHERE document_id = OLD.id;
END;
CREATE TRIGGER historical_entity_insert AFTER INSERT ON entities BEGIN
  DELETE FROM historical_record_grants WHERE entity_id = NEW.id;
END;
CREATE TRIGGER historical_entity_update AFTER UPDATE OF id,name ON entities BEGIN
  DELETE FROM historical_record_grants WHERE entity_id IN (OLD.id,NEW.id);
END;
CREATE TRIGGER historical_entity_delete AFTER DELETE ON entities BEGIN
  DELETE FROM historical_record_grants WHERE entity_id = OLD.id;
END;
