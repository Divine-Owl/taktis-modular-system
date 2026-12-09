PRAGMA foreign_keys = ON;

CREATE TABLE bot_channels (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp')),
  account_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  webhook_secret_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account_ref)
);

CREATE TABLE bot_conversations (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES bot_channels(id) ON DELETE RESTRICT,
  party_id TEXT REFERENCES core_parties(id) ON DELETE SET NULL,
  customer_handle TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'bot' CHECK (status IN ('bot', 'needs_human', 'resolved')),
  assigned_user_id TEXT,
  last_message_at TEXT,
  service_window_ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel_id, customer_handle)
);

CREATE INDEX idx_bot_conversations_party ON bot_conversations(party_id, last_message_at);
CREATE INDEX idx_bot_conversations_status ON bot_conversations(status, last_message_at);

CREATE TABLE bot_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'bot', 'agent', 'system')),
  body TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_bot_messages_provider ON bot_messages(provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX idx_bot_messages_conversation ON bot_messages(conversation_id, created_at);

CREATE TABLE bot_faqs (
  id TEXT PRIMARY KEY,
  question_pattern TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_bot_faqs_active ON bot_faqs(active, updated_at);

CREATE TABLE bot_faq_variants (
  id TEXT PRIMARY KEY,
  faq_id TEXT NOT NULL REFERENCES bot_faqs(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (faq_id, pattern)
);

CREATE TABLE bot_canned_replies (
  id TEXT PRIMARY KEY,
  shortcut TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE bot_unknown_questions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES bot_conversations(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  normalized TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'converted', 'dismissed')),
  faq_id TEXT REFERENCES bot_faqs(id) ON DELETE SET NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_bot_unknown_normalized ON bot_unknown_questions(normalized);
CREATE INDEX idx_bot_unknown_status ON bot_unknown_questions(status, last_seen_at);

CREATE TABLE bot_rate_limits (
  conversation_id TEXT PRIMARY KEY REFERENCES bot_conversations(id) ON DELETE CASCADE,
  tokens REAL NOT NULL,
  blocked_until TEXT,
  updated_at TEXT NOT NULL
);
