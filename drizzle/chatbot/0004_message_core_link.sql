ALTER TABLE bot_messages ADD COLUMN core_message_id TEXT;
CREATE INDEX IF NOT EXISTS idx_bot_messages_core ON bot_messages(core_message_id);
