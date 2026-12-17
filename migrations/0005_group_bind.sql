-- 群組綁定與成員標記（2026-12-17，ASSETS_VERSION 20261217-47）
-- 使用者執行版（純 SQL、跑一次）：data/import-group-bind-v1.md
-- ALTER ADD COLUMN 無 IF NOT EXISTS，重跑會報 duplicate column，屬正常，不要重跑。
ALTER TABLE activities ADD COLUMN bound_group_id TEXT;
ALTER TABLE poll_entries ADD COLUMN in_group INTEGER NOT NULL DEFAULT 0;
ALTER TABLE registrations ADD COLUMN in_group INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS leader_applications (
  activity_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  PRIMARY KEY (activity_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_leader_applications_activity ON leader_applications(activity_id, status, created_at);
