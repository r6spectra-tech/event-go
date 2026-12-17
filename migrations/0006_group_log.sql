-- 群組 bot 路線（2026-12-17，ASSETS_VERSION 20261217-48）
-- LIFF getContext 已停供 groupId，改：分享 token 記錄點擊、webhook 記錄 bot 進群/
-- 發言者 userId、活動綁定已記錄群組、+1/報名以 LINE API 查核群組成員。
-- 使用者執行版（純 SQL、跑一次）：data/import-group-log-v1.md
-- ALTER ADD COLUMN 無 IF NOT EXISTS，重跑會報 duplicate column，屬正常，不要重跑。
CREATE TABLE IF NOT EXISTS share_tokens (
  token TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  poll_id INTEGER,
  purpose TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_by_name TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_share_tokens_activity ON share_tokens(activity_id, created_at);
CREATE TABLE IF NOT EXISTS share_token_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  poll_id INTEGER,
  purpose TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  context_type TEXT,
  clicked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_token_clicks_token ON share_token_clicks(token, clicked_at);
CREATE INDEX IF NOT EXISTS idx_share_token_clicks_activity ON share_token_clicks(activity_id, clicked_at);
CREATE TABLE IF NOT EXISTS group_chats (
  group_id TEXT PRIMARY KEY,
  bot_present INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  joined_at TEXT,
  left_at TEXT,
  last_event_type TEXT
);
CREATE TABLE IF NOT EXISTS group_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_events_group ON group_events(group_id, created_at);
CREATE TABLE IF NOT EXISTS group_members_seen (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  source TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  left_at TEXT,
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE IF NOT EXISTS activity_group_bindings (
  activity_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  bound_by TEXT NOT NULL,
  bound_at TEXT NOT NULL
);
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
ALTER TABLE poll_entries ADD COLUMN group_check TEXT;
ALTER TABLE registrations ADD COLUMN group_check TEXT;
