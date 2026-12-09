-- addon: TEST-ADDON
CREATE TABLE test_addon_rows (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES test_businesses(id),
  created_at TEXT NOT NULL
);
