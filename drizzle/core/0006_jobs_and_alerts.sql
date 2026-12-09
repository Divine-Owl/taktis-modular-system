CREATE TABLE core_job_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES core_jobs(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'ok', 'failed')),
  error TEXT
);

CREATE INDEX idx_core_job_runs_job ON core_job_runs(job_id, started_at);

CREATE TABLE core_alert_state (
  condition_key TEXT PRIMARY KEY,
  last_sent_at TEXT NOT NULL
);

CREATE TABLE core_worker_heartbeat (
  id TEXT PRIMARY KEY CHECK (id = 'worker'),
  last_seen_at TEXT NOT NULL
);
