-- addon: SL-07
CREATE TABLE sales_gateway_charges (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'local',
  provider_charge_id TEXT NOT NULL UNIQUE,
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
  redirect_url TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payment_id TEXT REFERENCES sales_payments(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT
);

CREATE INDEX idx_sales_gateway_charges_order ON sales_gateway_charges(order_id, created_at);
CREATE INDEX idx_sales_gateway_charges_status ON sales_gateway_charges(status);
