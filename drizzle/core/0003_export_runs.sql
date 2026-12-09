-- addon: CR-20
CREATE TABLE core_export_runs (
  id TEXT PRIMARY KEY,
  module_ids TEXT NOT NULL,
  path TEXT NOT NULL,
  checksum TEXT NOT NULL,
  created_at TEXT NOT NULL
);
