PRAGMA foreign_keys = ON;

CREATE TABLE crm_profiles (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL UNIQUE REFERENCES core_parties(id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'lead'
    CHECK (stage IN ('lead', 'contacted', 'customer', 'repeat', 'churned')),
  source TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  birthday TEXT,
  last_contact_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_crm_profiles_stage ON crm_profiles(stage, updated_at);

CREATE TABLE crm_stage_moves (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES crm_profiles(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE CASCADE,
  from_stage TEXT NOT NULL,
  to_stage TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_crm_stage_moves_profile ON crm_stage_moves(profile_id, created_at);

CREATE TABLE crm_interactions (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE CASCADE,
  channel TEXT NOT NULL
    CHECK (channel IN ('whatsapp', 'email', 'phone', 'instagram', 'telegram', 'in_person', 'other')),
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  summary TEXT NOT NULL,
  source_module TEXT NOT NULL,
  source_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_module, source_id)
);

CREATE INDEX idx_crm_interactions_party ON crm_interactions(party_id, occurred_at);

CREATE TABLE crm_merge_candidates (
  id TEXT PRIMARY KEY,
  party_a_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE CASCADE,
  party_b_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE CASCADE,
  normalized_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'merged', 'cancelled')),
  requested_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  CHECK (party_a_id <> party_b_id)
);

CREATE INDEX idx_crm_merge_candidates_status ON crm_merge_candidates(status, created_at);

CREATE TABLE crm_tasks (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES core_parties(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_at TEXT NOT NULL,
  assignee_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  source TEXT NOT NULL DEFAULT '',
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_crm_tasks_due ON crm_tasks(status, due_at);
CREATE INDEX idx_crm_tasks_party ON crm_tasks(party_id, created_at);
