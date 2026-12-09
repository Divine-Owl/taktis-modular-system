-- addon: CB-09
CREATE TABLE bot_llm_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES bot_conversations(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('answer', 'handoff')),
  confidence REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_bot_llm_runs_conversation ON bot_llm_runs(conversation_id, created_at);
