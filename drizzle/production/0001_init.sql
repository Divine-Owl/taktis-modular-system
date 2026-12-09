PRAGMA foreign_keys = ON;

CREATE TABLE prod_boms (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  yield_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_prod_boms_one_active ON prod_boms(product_id) WHERE active = 1;

CREATE TABLE prod_bom_lines (
  id TEXT PRIMARY KEY,
  bom_id TEXT NOT NULL REFERENCES prod_boms(id) ON DELETE CASCADE,
  component_product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  qty REAL NOT NULL CHECK (qty > 0),
  scrap_bp INTEGER NOT NULL DEFAULT 0 CHECK (scrap_bp >= 0 AND scrap_bp <= 10000),
  unit TEXT NOT NULL DEFAULT 'pcs',
  UNIQUE (bom_id, component_product_id)
);

CREATE INDEX idx_prod_bom_lines_component ON prod_bom_lines(component_product_id);

CREATE TABLE prod_batches (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  bom_id TEXT NOT NULL REFERENCES prod_boms(id) ON DELETE RESTRICT,
  target_qty REAL NOT NULL CHECK (target_qty > 0),
  actual_qty REAL CHECK (actual_qty IS NULL OR actual_qty >= 0),
  stage TEXT NOT NULL DEFAULT 'queued'
    CHECK (stage IN ('queued', 'in_progress', 'qc', 'completed', 'cancelled')),
  assignee_user_id TEXT REFERENCES core_users(id) ON DELETE SET NULL,
  due_date TEXT,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT
);

CREATE INDEX idx_prod_batches_stage ON prod_batches(stage, due_date);
CREATE INDEX idx_prod_batches_product ON prod_batches(product_id, created_at);

CREATE TABLE prod_batch_materials (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES prod_batches(id) ON DELETE CASCADE,
  component_product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  planned_qty REAL NOT NULL CHECK (planned_qty >= 0),
  reserved_qty REAL NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  consumed_qty REAL NOT NULL DEFAULT 0 CHECK (consumed_qty >= 0),
  UNIQUE (batch_id, component_product_id)
);

CREATE TABLE prod_stage_logs (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES prod_batches(id) ON DELETE CASCADE,
  from_stage TEXT,
  to_stage TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_prod_stage_logs_batch ON prod_stage_logs(batch_id, created_at);
