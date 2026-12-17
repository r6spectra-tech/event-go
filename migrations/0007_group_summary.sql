-- 群組名稱/人數快取（2026-12-17，ASSETS_VERSION 20261217-50）
-- 群組記錄頁顯示群組名稱、頭像、總人數、已取得 ID 人數；
-- 後端查詢時即時打 LINE summary/members/count API 並快取到 group_chats。
-- 使用者執行版（純 SQL、跑一次）：data/import-group-summary-v1.md
-- ALTER ADD COLUMN 無 IF NOT EXISTS，重跑會報 duplicate column，屬正常，不要重跑。
-- 未跑前程式照常：名稱/人數即時查回顯示，只是不存快取。
ALTER TABLE group_chats ADD COLUMN group_name TEXT;
ALTER TABLE group_chats ADD COLUMN picture_url TEXT;
ALTER TABLE group_chats ADD COLUMN member_count INTEGER;
ALTER TABLE group_chats ADD COLUMN summary_updated_at TEXT;
