CREATE TABLE core_supplier_prefixes (
  prefix TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE RESTRICT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_core_supplier_prefixes_party ON core_supplier_prefixes(party_id);

ALTER TABLE core_products ADD COLUMN min_qty INTEGER NOT NULL DEFAULT 0 CHECK (min_qty >= 0);
ALTER TABLE core_products ADD COLUMN pack_label TEXT;
ALTER TABLE core_products ADD COLUMN units_per_pack INTEGER NOT NULL DEFAULT 1 CHECK (units_per_pack >= 1);

CREATE UNIQUE INDEX idx_core_products_sku_nocase ON core_products(sku COLLATE NOCASE);
