-- The private payload is retained only until the daily transaction commits.
CREATE TABLE IF NOT EXISTS attention_handoff_parts (
  digest TEXT NOT NULL,
  part INTEGER NOT NULL,
  encoded TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (digest, part)
);
CREATE INDEX IF NOT EXISTS attention_handoff_expiry ON attention_handoff_parts(expires_at);
CREATE TABLE IF NOT EXISTS attention_handoff_progress (
  digest TEXT PRIMARY KEY, edition TEXT NOT NULL UNIQUE, last_outbox INTEGER NOT NULL DEFAULT 0, next_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attention_handoff_applied (
  digest TEXT PRIMARY KEY, edition TEXT NOT NULL UNIQUE, start INTEGER NOT NULL,
  end INTEGER NOT NULL UNIQUE, completed_at INTEGER NOT NULL
);
-- Inserting a false invariant aborts the entire D1 batch.
CREATE TABLE IF NOT EXISTS attention_handoff_assertion (ok INTEGER NOT NULL CHECK(ok = 1));
