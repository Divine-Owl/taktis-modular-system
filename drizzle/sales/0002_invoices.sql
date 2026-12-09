CREATE TABLE sales_invoices (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES sales_orders(id) ON DELETE RESTRICT,
  number TEXT NOT NULL UNIQUE,
  tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp >= 0 AND tax_rate_bp <= 10000),
  tax_idr INTEGER NOT NULL CHECK (tax_idr >= 0),
  total_idr INTEGER NOT NULL CHECK (total_idr >= 0),
  issued_at TEXT NOT NULL
);

CREATE INDEX idx_sales_invoices_issued ON sales_invoices(issued_at);
