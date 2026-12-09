CREATE TABLE sales_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('offline', 'marketplace', 'whatsapp', 'other')),
  fee_percent_bp INTEGER NOT NULL DEFAULT 0 CHECK (fee_percent_bp >= 0 AND fee_percent_bp <= 10000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sales_orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE RESTRICT,
  channel_id TEXT REFERENCES sales_channels(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'confirmed', 'paid', 'fulfilled', 'cancelled')),
  subtotal_idr INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_idr >= 0),
  discount_idr INTEGER NOT NULL DEFAULT 0 CHECK (discount_idr >= 0),
  fee_idr INTEGER NOT NULL DEFAULT 0 CHECK (fee_idr >= 0),
  hpp_idr INTEGER NOT NULL DEFAULT 0 CHECK (hpp_idr >= 0),
  total_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_idr >= 0),
  net_profit_idr INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  stock_verified INTEGER NOT NULL DEFAULT 0 CHECK (stock_verified IN (0, 1)),
  location_id TEXT,
  reservation_id TEXT,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT,
  paid_at TEXT,
  fulfilled_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT
);

CREATE INDEX idx_sales_orders_party ON sales_orders(party_id, created_at);
CREATE INDEX idx_sales_orders_status ON sales_orders(status, created_at);
CREATE INDEX idx_sales_orders_channel ON sales_orders(channel_id, created_at);

CREATE TABLE sales_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  sku_snapshot TEXT NOT NULL,
  name_snapshot TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_idr INTEGER NOT NULL CHECK (unit_price_idr >= 0),
  unit_hpp_idr INTEGER NOT NULL CHECK (unit_hpp_idr >= 0),
  discount_idr INTEGER NOT NULL DEFAULT 0 CHECK (discount_idr >= 0),
  line_total_idr INTEGER NOT NULL CHECK (line_total_idr >= 0),
  price_overridden INTEGER NOT NULL DEFAULT 0 CHECK (price_overridden IN (0, 1))
);

CREATE INDEX idx_sales_items_order ON sales_order_items(order_id);
CREATE INDEX idx_sales_items_product ON sales_order_items(product_id);

CREATE TABLE sales_payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('transfer', 'cash', 'gateway')),
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  proof_file_id TEXT REFERENCES core_files(id) ON DELETE RESTRICT,
  gateway_ref TEXT,
  paid_at TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_sales_payments_order ON sales_payments(order_id, paid_at);

CREATE TABLE sales_shipments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES sales_orders(id) ON DELETE CASCADE,
  courier TEXT NOT NULL,
  tracking_number TEXT NOT NULL,
  shipped_at TEXT,
  updated_at TEXT NOT NULL
);
