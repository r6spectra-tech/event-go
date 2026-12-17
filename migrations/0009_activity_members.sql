-- 管理者分享 token 綁定成員（2026-12-17，ASSETS_VERSION 20261217-55）
-- 管理者/已核准車長分享 Flex 帶 manager_share token（活動結束失效、可撤銷），
-- 點卡者綁入 activity_members（source=token_click）；非管理者分享不帶 token。
-- 成員資格（提建議/發起調查）= bot 查核群組成員 OR 點卡綁定。
-- 使用者執行版（純 SQL）：data/import-activity-members-v1.md
-- ALTER ADD COLUMN 無 IF NOT EXISTS，重跑會報 duplicate column，屬正常，不要重跑；
-- expires_at 未建時後端退回舊欄位發行，分享照常（只是無有效期）。
CREATE TABLE IF NOT EXISTS activity_members (
  activity_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  source TEXT NOT NULL DEFAULT 'token_click',
  share_token TEXT,
  bound_at TEXT NOT NULL,
  PRIMARY KEY (activity_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_activity_members_activity ON activity_members(activity_id, bound_at);
ALTER TABLE share_tokens ADD COLUMN expires_at TEXT;
