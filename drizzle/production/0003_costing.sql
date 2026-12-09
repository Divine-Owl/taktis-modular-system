-- addon: PR-06
ALTER TABLE prod_batches ADD COLUMN cost_idr INTEGER CHECK (cost_idr IS NULL OR cost_idr >= 0);
ALTER TABLE prod_batches ADD COLUMN costed_at TEXT;
