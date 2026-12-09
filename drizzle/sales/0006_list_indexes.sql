-- SL order list reads the newest orders first. Without an index on the sort
-- key SQLite sorts the whole table on every page load.
CREATE INDEX IF NOT EXISTS idx_sales_orders_created ON sales_orders(created_at DESC, id DESC);

-- The customer and date filters page the same way.
CREATE INDEX IF NOT EXISTS idx_sales_orders_party_created ON sales_orders(party_id, created_at DESC, id DESC);
