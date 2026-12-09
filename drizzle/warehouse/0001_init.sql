CREATE TABLE wh_locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE wh_stock_levels (
  location_id TEXT NOT NULL REFERENCES wh_locations(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  on_hand INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  min_stock INTEGER NOT NULL DEFAULT 5 CHECK (min_stock >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (location_id, product_id)
);

CREATE INDEX idx_wh_levels_product ON wh_stock_levels(product_id);

CREATE TABLE wh_stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES wh_locations(id) ON DELETE RESTRICT,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_user_id TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_wh_movements_product ON wh_stock_movements(product_id, created_at, id);
CREATE INDEX idx_wh_movements_location ON wh_stock_movements(location_id, created_at, id);

CREATE TABLE wh_reservations (
  id TEXT PRIMARY KEY,
  ref_type TEXT NOT NULL CHECK (ref_type IN ('sales_order', 'production_batch')),
  ref_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'consumed', 'released')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE wh_reservation_lines (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES wh_reservations(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  location_id TEXT NOT NULL REFERENCES wh_locations(id) ON DELETE RESTRICT,
  qty INTEGER NOT NULL CHECK (qty > 0)
);

CREATE INDEX idx_wh_reservation_lines_reservation ON wh_reservation_lines(reservation_id);

CREATE TABLE wh_counts (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES wh_locations(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  file_sha256 TEXT NOT NULL UNIQUE,
  started_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  posted_at TEXT
);

CREATE TABLE wh_count_lines (
  id TEXT PRIMARY KEY,
  count_id TEXT NOT NULL REFERENCES wh_counts(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  expected_qty INTEGER NOT NULL,
  counted_qty INTEGER NOT NULL CHECK (counted_qty >= 0),
  variance INTEGER NOT NULL,
  reason TEXT
);

CREATE INDEX idx_wh_count_lines_count ON wh_count_lines(count_id);

CREATE TABLE wh_stock_receipts (
  id TEXT PRIMARY KEY,
  supplier_party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL,
  received_by TEXT NOT NULL,
  received_at TEXT NOT NULL,
  note TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
);

CREATE INDEX idx_wh_receipts_supplier ON wh_stock_receipts(supplier_party_id, received_at);

CREATE TABLE wh_stock_receipt_lines (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES wh_stock_receipts(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_cost INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost >= 0)
);

CREATE INDEX idx_wh_receipt_lines_receipt ON wh_stock_receipt_lines(receipt_id);

INSERT INTO wh_locations (id, name, active, created_at, updated_at)
VALUES ('loc-utama', 'Gudang Utama', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO wh_stock_levels (location_id, product_id, on_hand, reserved, min_stock, updated_at)
SELECT 'loc-utama', id, 0, 0, 5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM core_products
WHERE active = 1;
