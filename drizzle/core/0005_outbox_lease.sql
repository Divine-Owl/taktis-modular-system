ALTER TABLE core_outbox ADD COLUMN leased_until TEXT;
CREATE INDEX idx_core_outbox_lease ON core_outbox(status, leased_until);
