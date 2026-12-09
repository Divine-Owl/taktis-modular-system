-- addon: SL-09
CREATE TABLE sales_returns (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  refund_idr INTEGER NOT NULL DEFAULT 0 CHECK (refund_idr >= 0),
  stock_returned INTEGER NOT NULL DEFAULT 0 CHECK (stock_returned IN (0, 1)),
  location_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_sales_returns_order ON sales_returns(order_id, created_at);

CREATE TABLE sales_return_items (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
  order_item_id TEXT NOT NULL REFERENCES sales_order_items(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL REFERENCES core_products(id) ON DELETE RESTRICT,
  qty INTEGER NOT NULL CHECK (qty > 0),
  resellable INTEGER NOT NULL DEFAULT 0 CHECK (resellable IN (0, 1)),
  refund_idr INTEGER NOT NULL DEFAULT 0 CHECK (refund_idr >= 0),
  UNIQUE (return_id, order_item_id)
);

CREATE INDEX idx_sales_return_items_return ON sales_return_items(return_id);
CREATE INDEX idx_sales_return_items_order_item ON sales_return_items(order_item_id);
