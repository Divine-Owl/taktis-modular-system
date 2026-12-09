PRAGMA foreign_keys = ON;

CREATE TABLE cnt_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'done', 'cancelled')),
  product_id TEXT REFERENCES core_products(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_cnt_campaigns_status ON cnt_campaigns(status, start_date);

CREATE TABLE cnt_assets (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES core_files(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  tags TEXT NOT NULL DEFAULT '',
  alt_text TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_cnt_assets_kind ON cnt_assets(kind, created_at);

CREATE TABLE cnt_posts (
  id TEXT PRIMARY KEY,
  campaign_id TEXT REFERENCES cnt_campaigns(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'tiktok', 'telegram')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'review', 'approved', 'scheduled', 'published', 'failed', 'cancelled')),
  scheduled_at TEXT,
  asset_id TEXT REFERENCES cnt_assets(id) ON DELETE RESTRICT,
  review_note TEXT,
  provider_post_id TEXT,
  public_url TEXT,
  failure_reason TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT,
  published_at TEXT
);

CREATE INDEX idx_cnt_posts_status ON cnt_posts(status, scheduled_at);
CREATE INDEX idx_cnt_posts_campaign ON cnt_posts(campaign_id, created_at);
CREATE INDEX idx_cnt_posts_due ON cnt_posts(scheduled_at) WHERE status = 'scheduled';

CREATE TABLE cnt_post_hashtags (
  post_id TEXT NOT NULL REFERENCES cnt_posts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (post_id, tag)
);

CREATE INDEX idx_cnt_post_hashtags_tag ON cnt_post_hashtags(tag);
