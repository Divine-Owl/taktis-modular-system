ALTER TABLE core_integrations ADD COLUMN pending_credentials TEXT;

ALTER TABLE core_messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'out';
ALTER TABLE core_messages ADD COLUMN body TEXT;
ALTER TABLE core_messages ADD COLUMN idempotency_key TEXT;
ALTER TABLE core_messages ADD COLUMN error TEXT;

CREATE UNIQUE INDEX idx_core_messages_idempotency ON core_messages(channel, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_core_messages_thread ON core_messages(channel, to_address, created_at);
