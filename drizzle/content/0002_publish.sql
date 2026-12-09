-- addon: CT-05
ALTER TABLE cnt_posts ADD COLUMN publish_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TABLE cnt_publish_attempts (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES cnt_posts(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK (attempt > 0),
  status TEXT NOT NULL CHECK (status IN ('success', 'failed')),
  provider_post_id TEXT,
  public_url TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (post_id, attempt)
);

CREATE INDEX idx_cnt_publish_attempts_post ON cnt_publish_attempts(post_id, attempt);
