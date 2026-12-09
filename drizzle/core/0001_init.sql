CREATE TABLE core_businesses (
  id TEXT PRIMARY KEY CHECK (id = 'business'),
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  currency TEXT NOT NULL DEFAULT 'IDR',
  timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  tax_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bp >= 0 AND tax_rate_bp <= 10000),
  receipt_header TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE core_users (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES core_businesses(id) ON DELETE RESTRICT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_core_users_business ON core_users(business_id);

CREATE TABLE core_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES core_users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  user_agent TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_core_sessions_user ON core_sessions(user_id);
CREATE INDEX idx_core_sessions_expiry ON core_sessions(expires_at);

CREATE TABLE core_roles (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  is_owner INTEGER NOT NULL CHECK (is_owner IN (0, 1))
);

CREATE TABLE core_permissions (
  key TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  label TEXT NOT NULL
);

CREATE TABLE core_module_installs (
  module_id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  license_id TEXT,
  core_version TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE core_licenses (
  license_id TEXT PRIMARY KEY,
  module_ids TEXT NOT NULL,
  addon_ids TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  verified_at TEXT NOT NULL
);

CREATE TABLE core_products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'pcs',
  category TEXT,
  hpp_idr INTEGER NOT NULL DEFAULT 0 CHECK (hpp_idr >= 0),
  price_idr INTEGER NOT NULL DEFAULT 0 CHECK (price_idr >= 0),
  barcode TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_core_products_barcode ON core_products(barcode) WHERE barcode IS NOT NULL;

CREATE TABLE core_parties (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('customer', 'supplier', 'both')),
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  do_not_contact INTEGER NOT NULL DEFAULT 0 CHECK (do_not_contact IN (0, 1)),
  merged_into_id TEXT REFERENCES core_parties(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_core_parties_phone ON core_parties(phone);
CREATE INDEX idx_core_parties_merged ON core_parties(merged_into_id);

CREATE TABLE core_party_merges (
  id TEXT PRIMARY KEY,
  from_party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE RESTRICT,
  into_party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL,
  candidates_merged INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE core_audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_hash TEXT,
  after_hash TEXT,
  ip TEXT,
  metadata TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_core_audit_entity ON core_audit_logs(entity_type, entity_id);
CREATE INDEX idx_core_audit_created ON core_audit_logs(created_at);

CREATE TABLE core_outbox (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  target TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'delivered', 'dead')),
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_core_outbox_due ON core_outbox(status, next_attempt_at);

CREATE TABLE core_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  module_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  schedule TEXT,
  run_at TEXT NOT NULL,
  leased_until TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'done', 'failed')),
  last_run_at TEXT,
  last_result TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_core_jobs_idempotency ON core_jobs(module_id, kind, run_at);

CREATE TABLE core_files (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL,
  path TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  checksum TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE core_integrations (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL UNIQUE,
  credentials TEXT,
  status TEXT NOT NULL DEFAULT 'unconfigured' CHECK (status IN ('unconfigured', 'ok', 'degraded', 'disabled')),
  last_check_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE core_messages (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  to_address TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed')),
  cost_idr INTEGER NOT NULL DEFAULT 0 CHECK (cost_idr >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_core_messages_provider ON core_messages(channel, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE TABLE core_webhooks_in (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_event_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE core_webhooks_out (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE core_api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  module_scope TEXT NOT NULL,
  label TEXT NOT NULL,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE core_sequences (
  document_type TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL DEFAULT '',
  next_value INTEGER NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  PRIMARY KEY (document_type, scope)
);

INSERT INTO core_roles (key, label, is_owner) VALUES
  ('owner', 'Owner', 1),
  ('staff', 'Staff', 0);
