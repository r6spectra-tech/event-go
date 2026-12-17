-- 群組成員自動查核記錄（2026-12-17，ASSETS_VERSION 20261217-63）
-- 群友查看活動詳情（點查看報名情形）或開當日行程頁時，後端查核綁定群組
-- 成員資格並記錄於此表：member/nonmember 快取 24 小時、unknown 1 小時，
-- 到期重查；離群 webhook 即時清除。成員另寫 activity_members source='group'。
-- 使用者執行版（純 SQL）：data/import-member-checks-v1.md（可重跑）
CREATE TABLE IF NOT EXISTS activity_member_checks (
  activity_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  group_check TEXT NOT NULL,
  display_name TEXT,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (activity_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_activity_member_checks_group ON activity_member_checks(group_id, user_id);
