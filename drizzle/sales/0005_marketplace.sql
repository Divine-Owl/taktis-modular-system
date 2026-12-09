-- addon: SL-11
CREATE TABLE sales_marketplace_orders (
  id TEXT PRIMARY KEY,
  marketplace TEXT NOT NULL,
  marketplace_order_id TEXT NOT NULL,
  order_id TEXT REFERENCES sales_orders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ingested', 'failed')),
  total_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_idr >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (marketplace, marketplace_order_id)
);

CREATE INDEX idx_sales_marketplace_orders_order ON sales_marketplace_orders(order_id);
