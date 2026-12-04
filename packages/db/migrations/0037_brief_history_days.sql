-- Immutable compressed payloads shared by historical regions of a published day.
CREATE TABLE IF NOT EXISTS brief_history_days (
  digest TEXT PRIMARY KEY NOT NULL,
  gzip_base64 TEXT NOT NULL
) WITHOUT ROWID;
