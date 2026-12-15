-- Source documents upsert on the unique document_key. Matching content hashes
-- across different document keys remain valid and are retained on each row.
DROP INDEX IF EXISTS source_documents_raw_hash_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS source_documents_source_idx;
