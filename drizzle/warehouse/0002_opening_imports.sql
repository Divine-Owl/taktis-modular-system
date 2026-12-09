CREATE TABLE wh_opening_imports (
  id TEXT PRIMARY KEY,
  file_sha256 TEXT NOT NULL UNIQUE,
  imported_by TEXT NOT NULL,
  imported_rows INTEGER NOT NULL CHECK (imported_rows >= 0),
  skipped_rows INTEGER NOT NULL CHECK (skipped_rows >= 0),
  created_at TEXT NOT NULL
);
